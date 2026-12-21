// Ledger speed fix B (0241): the VAT figures are computed once per call, set-based. Same figures to the centime as the old loops.
//  1. random companies: the new _ledger_vat_sales / _ledger_vat_ded_rows return the same rows as the old per-document loops
//     (test-only copy in fixtures/ledger-vat-reference.sql, functions app._ref_vat_*), at every month end;
//  2. the read of a period through the "undeclared periods in between" path equals the read of the same period after the
//     earlier ones are declared (frozen path);
//  3. the declaration still refuses when a blocking check is red AFTER the settlement is written (the second, narrower gate).
import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createTestDb, type TestDb, type UserCtx } from '../src/testing.js';
import { approveAndPostWithExemptions, approveInvoiceText, createInvoice, postInvoice, seedInvoicing, serviceLine, type InvoicingCo } from './fixtures/invoicing.js';
import { ledgerOn } from '../src/testing.js';
import { approveTerms, createContract, priceLines, runDecompte, seedContractsCo } from './fixtures/contracts.js';
import { mapFixtureExpenseCategory } from './fixtures/ledger-expense.js';
import { useSeedCostBasis } from '../src/seed.js';

// S4: new companies are 'ht' (0727). This suite models an outside-VAT company, stock valued TTC: its pinned
// numbers include the VAT, so it seeds 'ttc' explicitly (the HT behaviour is in cost-basis-default.test.ts).
useSeedCostBasis('ttc');

let t: TestDb;

async function rows<T extends object>(sql: string, params: unknown[] = []): Promise<T[]> {
  return t.asAdmin((q) => q<T>(sql, params));
}
async function val<T>(c: UserCtx, sql: string, params: unknown[] = []): Promise<T> {
  const r = await t.asUser(c, (q) => q<{ v: T }>(sql, params));
  return r[0]!.v;
}

interface Co extends InvoicingCo {
  register: string;
  category: string;
}
let n = 0;
async function fresh(settings: object = {}, booksStart = '2025-01-01'): Promise<Co> {
  n += 1;
  const c = await seedInvoicing(t, `Atelier S${n}`);
  await rows('UPDATE companies SET prices_include_vat = false WHERE id = $1', [c.co.companyId]);
  await t.asUser(c.as('owner'), (q) => q(`SELECT app.set_company_cost_basis('ht')`));
  await rows(`UPDATE suppliers SET tax_id = '12345678' WHERE id = $1`, [c.p.supplier]);
  const register = await val<string>(c.as('admin'), `SELECT app.create_cash_register('Caisse')::text AS v`);
  const category = (
    await rows<{ id: string }>(`INSERT INTO expense_categories (company_id, name, icon) VALUES ($1, 'Téléphone', 'icons/phone.svg') RETURNING id::text AS id`, [c.co.companyId])
  )[0]!.id;
  await mapFixtureExpenseCategory(t, c.as('owner'), category);
  await ledgerOn(t, c.co.companyId, booksStart);
  await t.asUser(c.as('admin'), (q) => q(`SELECT app.post_cash_movement($1, 'opening', 1000000000, $2::date)`, [register, booksStart]));
  if (Object.keys(settings).length) await saveSettings(c, settings);
  return { ...c, register, category };
}
const saveSettings = (c: InvoicingCo, fields: object): Promise<unknown> =>
  t.asUser(c.as('owner'), (q) => q('SELECT app.save_ledger_settings($1::jsonb)', [JSON.stringify(fields)]));

// ---- a seeded random company ---------------------------------------------------------------------------------------------
function prng(seed: number): () => number {
  let s = seed;
  return () => {
    s = (s * 1103515245 + 12345) & 0x7fffffff;
    return s / 0x7fffffff;
  };
}
const day = (m: number, d: number): string => `2025-${String(m).padStart(2, '0')}-${String(d).padStart(2, '0')}`;
const instrument = (): string => JSON.stringify({ number: `N-${randomUUID().slice(0, 6)}`, bank_name: 'Banque Test' });
let refNo = 0;

interface World {
  C: Co;
  invs: { id: string; rem: number }[];
  bills: { id: string; rem: number }[];
}

/** One month of random events (documents dated in the month, in date order). */
async function month(w: World, r: () => number, m: number): Promise<void> {
  const { C } = w;
  const pick = <T,>(a: T[]): T => a[Math.floor(r() * a.length)]!;
  const ri = (a: number, b: number): number => a + Math.floor(r() * (b - a + 1));
  const days = Array.from({ length: 9 }, () => ri(1, 27)).sort((a, b) => a - b);
  for (const d of days) {
    const on = day(m, d);
    const k = r();
    if (k < 0.3) {
      const lines: object[] = [serviceLine(ri(5, 90) * 1000, 'Pose', { vat_rate_bp: pick([2000, 2000, 1000, 0]) })];
      if (r() < 0.5) lines.push(serviceLine(ri(2, 40) * 1000, 'Deplacement', { vat_rate_bp: pick([2000, 1000, 0]) }));
      const inv = await createInvoice(t, C.as('office'), C.p.customer, lines, on);
      await approveAndPostWithExemptions(t, C, inv, C.cat.warehouse, '92');
      const ttc = Number((await rows<{ n: string }>('SELECT ttc_centimes::text AS n FROM invoices WHERE id = $1', [inv]))[0]!.n);
      w.invs.push({ id: inv, rem: ttc });
    } else if (k < 0.55) {
      // A customer payment: partial allocation to an open invoice or an advance, any method; cheques cleared or bounced later.
      const open = w.invs.filter((i) => i.rem >= 200);
      const inv = open.length && r() < 0.8 ? pick(open) : undefined;
      const amount = inv ? Math.max(100, Math.min(inv.rem, Math.floor((inv.rem * ri(30, 100)) / 100))) : ri(5, 60) * 1000;
      const x = r();
      const method = x < 0.4 ? 'transfer' : x < 0.65 ? 'cash' : 'cheque';
      if (inv) inv.rem -= amount;
      const pid = await val<string>(
        C.as('office'),
        `SELECT app.record_customer_payment($1, $2::app.payment_method, $3, $4::date, $5::jsonb, $6, $7::jsonb, NULL, NULL)::text AS v`,
        [C.p.customer, method, amount, on, method === 'cheque' ? instrument() : '{}', method === 'cash' ? C.register : null,
         JSON.stringify(inv ? [{ document_id: inv.id, amount_centimes: amount }] : [])],
      );
      if (method === 'cheque') {
        const z = r();
        const later = day(m, Math.min(28, d + ri(0, 3)));
        if (z < 0.7) await t.asUser(C.as('office'), (q) => q(`SELECT app.set_payment_status($1, 'cleared'::app.payment_status, $2::date)`, [pid, later]));
        else if (z < 0.8) {
          await t.asUser(C.as('office'), (q) => q(`SELECT app.set_payment_status($1, 'cleared'::app.payment_status, $2::date)`, [pid, later]));
          await t.asUser(C.as('office'), (q) => q(`SELECT app.set_payment_status($1, 'bounced'::app.payment_status, $2::date)`, [pid, day(m, 28)]));
        }
      }
    } else if (k < 0.75) {
      const total = ri(20, 900) * 1000;
      const rate = pick([2000, 2000, 1000]);
      const vat = Math.round((total * rate) / (10000 + rate));
      const id = await val<string>(
        C.as('achats'),
        `SELECT app.propose_supplier_invoice($1, 'test/f.jpg', NULL, $2::jsonb, $3::jsonb, 'invoice'::app.payable_kind)::text AS v`,
        [
          randomUUID(),
          JSON.stringify({ supplier_id: C.p.supplier, supplier_ref: `R-${(refNo += 1)}`, invoice_date: on, total_centimes: total, vat_centimes: vat }),
          JSON.stringify([{ description: 'Sous-traitance', line_total_centimes: total, vat_centimes: vat, vat_rate_bp: rate }]),
        ],
      );
      await val<number>(C.as('achats'), 'SELECT app.confirm_supplier_invoice($1) AS v', [id]);
      w.bills.push({ id, rem: total });
    } else if (k < 0.92) {
      const open = w.bills.filter((b) => b.rem >= 200);
      if (!open.length) continue;
      const bill = pick(open);
      const amount = Math.max(100, Math.min(bill.rem, Math.floor((bill.rem * ri(25, 100)) / 100)));
      bill.rem -= amount;
      const x = r();
      const method = x < 0.4 ? 'transfer' : x < 0.75 ? 'cash' : 'cheque';
      const pid = await val<string>(
        C.as('admin'),
        `SELECT app.record_supplier_payment_once(gen_random_uuid(), $1, $2::app.payment_method, $3, $4::date, $5::jsonb, $6, $7::jsonb)::text AS v`,
        [C.p.supplier, method, amount, on, method === 'cheque' ? instrument() : '{}', method === 'cash' ? C.register : null,
         JSON.stringify([{ document_id: bill.id, amount_centimes: amount }])],
      );
      if (method === 'cheque' && r() < 0.8) {
        await t.asUser(C.as('admin'), (q) => q(`SELECT app.set_payment_status($1, 'cleared'::app.payment_status, $2::date)`, [pid, day(m, Math.min(28, d + ri(0, 3)))]));
      }
    } else {
      const id = await val<string>(C.as('driver'), 'SELECT app.propose_expense($1, $2, NULL, $3::jsonb)::text AS v', [randomUUID(), 'test/ticket.jpg', '{}']);
      const total = ri(5, 700) * 1000;
      const cash = r() < 0.6;
      await t.asUser(C.as('admin'), (q) =>
        q('SELECT app.confirm_expense($1, $2::jsonb)', [
          id,
          JSON.stringify({
            total_centimes: total,
            vat_centimes: Math.round(total / 6),
            vat_rate_bp: 2000,
            expense_date: on,
            paid_from: cash ? 'cash' : 'bank',
            ...(cash ? { cash_register_id: C.register } : {}),
            category_id: C.category,
            supplier_id: r() < 0.9 ? C.p.supplier : null,
          }),
        ]),
      );
    }
  }
}

const monthEnd = (m: number): string => ['', '2025-01-31', '2025-02-28', '2025-03-31', '2025-04-30', '2025-05-31', '2025-06-30'][m]!;

interface Fig {
  side: string;
  line: string;
  rate: number;
  base: string;
  vat: string;
  flag: string | null;
}
const figs = (c: InvoicingCo, p: number): Promise<Fig[]> =>
  t.asUser(c.as('owner'), (q) =>
    q<Fig>(`SELECT side, line, vat_rate_bp AS rate, base_centimes::text AS base, vat_centimes::text AS vat, flag FROM app.ledger_vat_return(2025, $1) ORDER BY side, line, vat_rate_bp`, [p]),
  );
const releve = (c: InvoicingCo, p: number): Promise<object[]> =>
  t.asUser(c.as('owner'), (q) =>
    q<object>(
      `SELECT order_no, status, missing, kind, invoice_no, ht_centimes::text AS ht, vat_centimes::text AS vat, lost_centimes::text AS lost, vat_rate_bp AS rate,
              payment_mode AS mode, payment_date::text AS paid, flag
         FROM app.ledger_vat_deductions(2025, $1) ORDER BY order_no, vat_rate_bp, payment_date`,
      [p],
    ),
  );
const declare = (c: InvoicingCo, p: number, ev = randomUUID()): Promise<string> =>
  val<string>(c.as('owner'), 'SELECT app.declare_vat_return_once($1, 2025, $2)::text AS v', [ev, p]);

beforeAll(async () => {
  t = await createTestDb();
  const sql = readFileSync(new URL('./fixtures/ledger-vat-reference.sql', import.meta.url), 'utf8');
  await t.db.exec(sql);
});
afterAll(async () => {
  await t.db.close();
});

describe('speed fix B: same figures as the old per-document loops', () => {
  const settings: object[] = [
    { cash_deduction_mode: 'excess', vat_prorata_bp: 10000 },
    { cash_deduction_mode: 'all', vat_prorata_bp: 8000, penalty_vat_due: false },
    { cash_deduction_mode: 'off', vat_prorata_bp: 9000, vat_regime: 'debit' },
  ];
  const later: object[] = [
    { cash_deduction_mode: 'all', vat_prorata_bp: 7500 },
    { cash_deduction_mode: 'excess', vat_prorata_bp: 10000, vat_regime: 'debit' },
    { cash_deduction_mode: 'excess', vat_prorata_bp: 10000, vat_regime: 'encaissement', default_exemption_kind: 'out_of_scope' },
  ];
  settings.forEach((s0, idx) => {
    it(`random company ${idx + 1}: sales and deductible rows are the same at every month end; a read through the gap path equals the frozen path`, async () => {
      const r = prng(1000 + idx * 77);
      const C = await fresh(s0);
      const w: World = { C, invs: [], bills: [] };
      await month(w, r, 1);
      await month(w, r, 2);
      await declare(C, 1);
      await declare(C, 2);
      await saveSettings(C, later[idx]!); // a history row: the settings by period
      for (const m of [3, 4, 5, 6]) await month(w, r, m);

      let salesRows = 0;
      let dedRows = 0;
      for (let m = 1; m <= 6; m += 1) {
        const d = monthEnd(m);
        const s = (
          await rows<{ a: number; b: number; n: number }>(
            `SELECT (SELECT count(*) FROM (SELECT * FROM app._ledger_vat_sales($1, $2::date) EXCEPT ALL SELECT * FROM app._ref_vat_sales($1, $2::date)) x)::int AS a,
                    (SELECT count(*) FROM (SELECT * FROM app._ref_vat_sales($1, $2::date) EXCEPT ALL SELECT * FROM app._ledger_vat_sales($1, $2::date)) y)::int AS b,
                    (SELECT count(*) FROM app._ref_vat_sales($1, $2::date))::int AS n`,
            [C.co.companyId, d],
          )
        )[0]!;
        expect({ onlyNew: s.a, onlyOld: s.b }).toEqual({ onlyNew: 0, onlyOld: 0 });
        salesRows += s.n;
        const x = (
          await rows<{ a: number; b: number; n: number }>(
            `SELECT (SELECT count(*) FROM (SELECT * FROM app._ledger_vat_ded_rows($1, $2::date) EXCEPT ALL SELECT * FROM app._ref_vat_ded_rows($1, $2::date, NULL)) x)::int AS a,
                    (SELECT count(*) FROM (SELECT * FROM app._ref_vat_ded_rows($1, $2::date, NULL) EXCEPT ALL SELECT * FROM app._ledger_vat_ded_rows($1, $2::date)) y)::int AS b,
                    (SELECT count(*) FROM app._ref_vat_ded_rows($1, $2::date, NULL))::int AS n`,
            [C.co.companyId, d],
          )
        )[0]!;
        expect({ onlyNew: x.a, onlyOld: x.b }).toEqual({ onlyNew: 0, onlyOld: 0 });
        dedRows += x.n;
      }
      expect(salesRows).toBeGreaterThan(10);
      expect(dedRows).toBeGreaterThan(5);

      // Month 4 read while March is undeclared (cumulative of the day before) = the same read once March is declared (frozen lines).
      const gapFig = await figs(C, 4);
      const gapRel = await releve(C, 4);
      const gap3 = await figs(C, 3);
      await declare(C, 3);
      expect(await figs(C, 3)).toEqual(gap3);
      expect(await figs(C, 4)).toEqual(gapFig);
      expect(await releve(C, 4)).toEqual(gapRel);
    });
  });
});

describe('speed fix B: the declaration still refuses a red check', () => {
  it('a check that turns red only after the settlement is written (vat_returns_entry) refuses the declaration and writes nothing', async () => {
    const R = await fresh({}, '2025-03-01');
    const inv = await createInvoice(t, R.as('office'), R.p.customer, [serviceLine(100000, 'Pose')], '2025-03-05');
    await approveInvoiceText(t, R, inv);
    await postInvoice(t, R.as('office'), inv, R.cat.warehouse);
    await val<string>(
      R.as('office'),
      `SELECT app.record_customer_payment($1, 'transfer'::app.payment_method, 120000, '2025-03-10'::date, '{}'::jsonb, NULL, $2::jsonb, NULL, NULL)::text AS v`,
      [R.p.customer, JSON.stringify([{ document_id: inv, amount_centimes: 120000 }])],
    );
    // Test-only trigger: the return is stored without its entry (a red vat_returns_entry), which only the after-insert gate can see.
    await t.db.exec(`CREATE FUNCTION public.test_drop_entry() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN NEW.entry_id := NULL; RETURN NEW; END $$`);
    await t.db.exec(`CREATE TRIGGER test_drop_entry BEFORE INSERT ON public.vat_returns FOR EACH ROW EXECUTE FUNCTION public.test_drop_entry()`);
    try {
      const err = await declare(R, 3).then(() => null, (e: unknown) => e as { message: string; detail?: string });
      expect(err?.message).toContain('ledger_mismatch');
      expect(JSON.stringify(err)).toContain('vat_returns_entry');
    } finally {
      await t.db.exec(`DROP TRIGGER test_drop_entry ON public.vat_returns`);
      await t.db.exec(`DROP FUNCTION public.test_drop_entry()`);
    }
    expect((await rows<{ n: string }>('SELECT count(*)::text AS n FROM vat_returns WHERE company_id = $1', [R.co.companyId]))[0]!.n).toBe('0');
    expect((await rows<{ n: string }>(`SELECT count(*)::text AS n FROM ledger_entries WHERE company_id = $1 AND source_type = 'vat_return'`, [R.co.companyId]))[0]!.n).toBe('0');
    await declare(R, 3); // the gates are green again: the declaration goes through
  });

  it('the narrow gate reads nothing when the ledger is clean and sees a red vat_returns_entry', async () => {
    const R = await fresh({}, '2025-03-01');
    const gate = async (): Promise<string | null> =>
      t.asAdmin(async (q) => {
        await q(`SELECT set_config('app.user_id', $1, true)`, [R.co.userIds.owner]);
        await q(`SELECT set_config('app.company_id', $1, true)`, [R.co.companyId]);
        return (await q<{ v: string | null }>(`SELECT app._ledger_mismatch_detail_vat('2025-03-31'::date) AS v`))[0]!.v;
      });
    expect(await gate()).toBeNull();
    await rows(
      `INSERT INTO vat_returns (company_id, year, period_no, period_kind, period_start, period_end, regime, lines, collected_centimes, deductible_centimes,
                                withheld_centimes, credit_used_centimes, due_centimes, credit_centimes, entry_id, declared_by)
       VALUES ($1, 2025, 3, 'monthly', '2025-03-01', '2025-03-31', 'encaissement', '[]'::jsonb, 5000, 0, 0, 0, 5000, 0, NULL, $2)`,
      [R.co.companyId, R.co.userIds.owner],
    );
    const v = await gate();
    expect(v).toContain('vat_returns_entry');
    expect(v).toContain('(attendu ');
  });
});

describe('speed fix B: one company with everything, old loops vs new', () => {
  it('credit notes, withholdings (one cancelled), penalty and retenue holdbacks, opening items, advances with rate options, bounced cheques, LCN, cash ceiling, prorata, settings history, excluded docs, cancelled expenses, an assets line, the withholding flag, quarterly: 0 differences at nine dates', async () => {
  const rows = (sql: string, p: unknown[] = []): Promise<any[]> => t.asAdmin((q: any) => q(sql, p)) as Promise<any[]>;
  const val = async (c: any, sql: string, p: unknown[] = []): Promise<any> => ((await t.asUser(c, (q: any) => q(sql, p))) as any[])[0].v;
  const step = async (_name: string, f: () => Promise<unknown>): Promise<void> => { try { await f(); } catch (e: any) { throw new Error(`step ${_name}: ${e.message} ${e.detail ?? ""}`); } };
const D: any = await seedContractsCo(t, 'Probe All');
const co = D.co.companyId;
await rows('UPDATE companies SET prices_include_vat = false WHERE id = $1', [co]);
await t.asUser(D.as('owner'), (q: any) => q(`SELECT app.set_company_cost_basis('ht')`));
await rows(`UPDATE suppliers SET tax_id = '12345678' WHERE id = $1`, [D.p.supplier]);
const register = await val(D.as('admin'), `SELECT app.create_cash_register('Caisse')::text AS v`);
const category = (await rows(`INSERT INTO expense_categories (company_id, name, icon) VALUES ($1, 'Tel', 'icons/phone.svg') RETURNING id::text AS id`, [co]))[0].id;
let supplier2: string | null = null;
await step('supplier2 w/o ICE', async () => {
  supplier2 = (await rows(`INSERT INTO suppliers (company_id, name, photo_path, legal_name, city, legal_rev, created_by) VALUES ($1, 'Sans ICE', 'test/p.jpg', 'Sans ICE SARL', 'Casablanca', 1, $2) RETURNING id::text AS id`, [co, D.co.userIds.owner]))[0].id;
  await rows(`INSERT INTO text_checks (company_id, subject_type, subject_id, subject_rev, snapshot, status, requested_by, decided_by, decided_at) VALUES ($1,'supplier',$2,1,'{}'::jsonb,'approved',$3,$4,now())`, [co, supplier2, D.co.userIds.owner, D.co.userIds.checker]);
});

// opening items before the ledger is on
let oldInv = '', oldInv2 = '';
const OPEN = false; // opening items typed before the start leave the checks red (no carry-in): they have their own test below
if (OPEN) await step('opening customer items', async () => {
  oldInv = await val(D.as('office'), `SELECT app.add_customer_open_item_once(gen_random_uuid(), $1, 'OLD-1', 60001, '2024-12-20'::date, '2025-01-20'::date)::text AS v`, [D.p.customer]);
  oldInv2 = await val(D.as('office'), `SELECT app.add_customer_open_item_once(gen_random_uuid(), $1, 'OLD-2', 33333, '2024-12-21'::date, '2025-01-20'::date)::text AS v`, [D.p.customer]);
});
await mapFixtureExpenseCategory(t, D.as('owner'), category);
await ledgerOn(t, co, '2025-01-01');
await t.asUser(D.as('admin'), (q: any) => q(`SELECT app.post_cash_movement($1, 'opening', 1000000000, '2025-01-01'::date)`, [register]));
const save = (f: object) => t.asUser(D.as('owner'), (q: any) => q('SELECT app.save_ledger_settings($1::jsonb)', [JSON.stringify(f)]));
await save({ cash_deduction_mode: 'excess', cash_deduction_day_limit_centimes: 200000, cash_deduction_month_limit_centimes: 500000, vat_prorata_bp: 9000, penalty_vat_due: true });
if (OPEN) await step('opening vat typed', async () => {
  await val(D.as('owner'), 'SELECT app.set_opening_vat_once($1, $2, $3, 10001, 2000)::text AS v', [randomUUID(), 'invoice', oldInv]);
});
let oldBill = '';
if (OPEN) await step('opening supplier bill + vat', async () => {
  oldBill = await val(D.as('admin'), `SELECT app.set_supplier_opening_balance($1, 45001, '2025-01-20')::text AS v`, [D.p.supplier]);
  await val(D.as('owner'), 'SELECT app.set_opening_vat_once($1, $2, $3, 7501, 2000)::text AS v', [randomUUID(), 'supplier_invoice', oldBill]);
});

const instr = () => JSON.stringify({ number: 'N-' + randomUUID().slice(0, 6), bank_name: 'B', due_date: '2025-12-01' });
const cust = (m: string, amt: number, on: string, allocs: object[] = [], box: string | null = null) =>
  val(D.as('office'), `SELECT app.record_customer_payment($1, $2::app.payment_method, $3, $4::date, $5::jsonb, $6, $7::jsonb, NULL, NULL)::text AS v`,
    [D.p.customer, m, amt, on, m === 'cheque' || m === 'lcn' ? instr() : '{}', box, JSON.stringify(allocs)]);
const supp = (sid: string, m: string, amt: number, on: string, allocs: object[] = [], box: string | null = null) =>
  val(D.as('admin'), `SELECT app.record_supplier_payment_once(gen_random_uuid(), $1, $2::app.payment_method, $3, $4::date, $5::jsonb, $6, $7::jsonb)::text AS v`,
    [sid, m, amt, on, m === 'cheque' || m === 'lcn' ? instr() : '{}', box, JSON.stringify(allocs)]);
const status = (who: string, pid: string, s: string, on: string) =>
  t.asUser(D.as(who), (q: any) => q(`SELECT app.set_payment_status($1, $2::app.payment_status, $3::date)`, [pid, s, on]));
const postInv = async (lines: object[], date: string, article: '91' | '92' = '92') => {
  const inv = await createInvoice(t, D.as('office'), D.p.customer, lines, date);
  await approveAndPostWithExemptions(t, D, inv, D.cat.warehouse, article);
  return inv;
};
const propose = (header: object, lines: object[], kind = 'invoice') =>
  val(D.as('achats'), `SELECT app.propose_supplier_invoice($1, 'test/f.jpg', NULL, $2::jsonb, $3::jsonb, $4::app.payable_kind)::text AS v`, [randomUUID(), JSON.stringify(header), JSON.stringify(lines), kind]);
let ref = 0;
const bill = async (sid: string, lines: { total: number; vat: number; rate: number }[], date: string) => {
  const total = lines.reduce((a, l) => a + l.total, 0), vat = lines.reduce((a, l) => a + l.vat, 0);
  const id = await propose({ supplier_id: sid, supplier_ref: `F-${(ref += 1)}`, invoice_date: date, total_centimes: total, vat_centimes: vat },
    lines.map((l) => ({ description: 'Sous-traitance', line_total_centimes: l.total, vat_centimes: l.vat, vat_rate_bp: l.rate })));
  await val(D.as('achats'), 'SELECT app.confirm_supplier_invoice($1) AS v', [id]);
  return id;
};
const expense = async (f: object) => {
  const id = await val(D.as('driver'), 'SELECT app.propose_expense($1, $2, NULL, $3::jsonb)::text AS v', [randomUUID(), 'test/t.jpg', '{}']);
  await t.asUser(D.as('admin'), (q: any) => q('SELECT app.confirm_expense($1, $2::jsonb)', [id, JSON.stringify({ total_centimes: 240001, vat_centimes: 40000, vat_rate_bp: 2000, expense_date: '2025-01-12', paid_from: 'cash', cash_register_id: register, category_id: category, supplier_id: D.p.supplier, ...f })]));
  return id;
};

// ---------- January
let inv1 = '', inv2 = '', alloc = '';
await step('inv1 3 rates', async () => {
  inv1 = await postInv([serviceLine(33337, 'A', { vat_rate_bp: 2000 }), serviceLine(21111, 'B', { vat_rate_bp: 1000 }), serviceLine(9999, 'C', { vat_rate_bp: 0 })], '2025-01-05', '91');
});
await step('inv2', async () => { inv2 = await postInv([serviceLine(77777, 'D', { vat_rate_bp: 1000 })], '2025-01-08'); });
const ttc = async (id: string) => Number((await rows('SELECT ttc_centimes::text n FROM invoices WHERE id=$1', [id]))[0].n);
await step('cust transfers x3 odd', async () => {
  for (const [a, d] of [[10001, '2025-01-10'], [7777, '2025-01-12'], [12345, '2025-01-20']] as const) await cust('transfer', a, d, [{ document_id: inv1, amount_centimes: a }]);
});
await step('cheque cleared then bounced', async () => {
  const p = await cust('cheque', 5003, '2025-01-22', [{ document_id: inv1, amount_centimes: 5003 }]);
  await status('office', p, 'cleared', '2025-01-25'); await status('office', p, 'bounced', '2025-02-03');
});
await step('lcn cleared in Feb', async () => {
  const p = await cust('cheque', 9001, '2025-01-23', [{ document_id: inv1, amount_centimes: 9001 }]); await status('office', p, 'cleared', '2025-02-10');
});
await step('cash cust', async () => { await cust('cash', 3001, '2025-01-24', [{ document_id: inv2, amount_centimes: 3001 }], register); });
await step('advance with option + advance unconfirmed', async () => {
  const p = await cust('transfer', 50000, '2025-01-15');
  await t.asUser(D.as('office'), (q: any) => q(`SELECT app.set_ledger_document_option_once($1,'payment',$2,'advance_vat_rate_bp','1000')`, [randomUUID(), p]));
  await cust('transfer', 20001, '2025-01-16');
});
await step('released allocation', async () => {
  const p = await cust('transfer', 4001, '2025-01-18', [{ document_id: inv2, amount_centimes: 4001 }]);
  alloc = (await rows(`SELECT id::text FROM payment_allocations WHERE payment_id=$1`, [p]))[0].id;
});
if (OPEN) await step('opening items paid', async () => {
  await cust('transfer', 30000, '2025-01-26', [{ document_id: oldInv, amount_centimes: 30000 }]);
  await cust('transfer', 33333, '2025-01-27', [{ document_id: oldInv2, amount_centimes: 33333 }]);
  await supp(D.p.supplier, 'transfer', 20000, '2025-01-28', [{ document_id: oldBill, amount_centimes: 20000 }]);
});
let b1 = '', b2 = '', b3 = '', bx = '';
await step('bills', async () => {
  b1 = await bill(D.p.supplier, [{ total: 60000, vat: 10000, rate: 2000 }, { total: 30003, vat: 2728, rate: 1000 }], '2025-01-06');
  b2 = await bill(D.p.supplier, [{ total: 777777, vat: 129630, rate: 2000 }], '2025-01-07');
  b3 = await bill(D.p.supplier, [{ total: 600007, vat: 100001, rate: 2000 }], '2025-01-09');
  if (supplier2) bx = await bill(supplier2, [{ total: 50000, vat: 8333, rate: 2000 }], '2025-01-09');
});
await step('supplier pays: cash over day+month ceiling, mix', async () => {
  await supp(D.p.supplier, 'cash', 150001, '2025-01-13', [{ document_id: b3, amount_centimes: 150001 }], register);
  await supp(D.p.supplier, 'cash', 150003, '2025-01-13', [{ document_id: b3, amount_centimes: 150003 }], register);
  await supp(D.p.supplier, 'cash', 123457, '2025-01-14', [{ document_id: b2, amount_centimes: 123457 }], register);
  await supp(D.p.supplier, 'transfer', 90001, '2025-01-15', [{ document_id: b1, amount_centimes: 90001 }]);
  const p = await supp(D.p.supplier, 'cheque', 100003, '2025-01-16', [{ document_id: b2, amount_centimes: 100003 }]); await status('admin', p, 'cleared', '2025-01-30');
  const q = await supp(D.p.supplier, 'cheque', 70001, '2025-01-17', [{ document_id: b2, amount_centimes: 70001 }]); await status('admin', q, 'cleared', '2025-01-20'); await status('admin', q, 'bounced', '2025-02-12');
  if (supplier2) await supp(supplier2, 'transfer', 20000, '2025-01-18', [{ document_id: bx, amount_centimes: 20000 }]);
});
await step('supplier credit note on b1', async () => {
  const id = await propose({ supplier_id: D.p.supplier, supplier_ref: 'AV-1', invoice_date: '2025-01-29', total_centimes: 12000, vat_centimes: 2000, corrects_id: b1 },
    [{ description: 'Avoir', line_total_centimes: 12000, vat_centimes: 2000, vat_rate_bp: 2000 }], 'credit_note');
  await val(D.as('achats'), 'SELECT app.confirm_supplier_invoice($1) AS v', [id]);
});
let exCancel = '';
await step('expenses', async () => {
  await expense({}); await expense({ paid_from: 'bank', cash_register_id: undefined, total_centimes: 120000, vat_centimes: 20000 });
  await expense({ supplier_id: null, expense_date: '2025-01-20' }); await expense({ total_centimes: 90001, vat_centimes: 15000, expense_date: '2025-01-21' });
  exCancel = await expense({ expense_date: '2025-01-22', total_centimes: 60000, vat_centimes: 10000 });
  await t.asUser(D.as('admin'), (q: any) => q(`SELECT app.cancel_expense($1, 'erreur')`, [exCancel]));
});
// ---------- February
await step('customer credit note inv1', async () => {
  const l = (await rows(`SELECT id::text FROM invoice_lines WHERE invoice_id=$1 AND vat_rate_bp=2000`, [inv1]))[0].id;
  const cn = await val(D.as('office'), 'SELECT app.create_credit_note($1, $2::jsonb, $3::date)::text AS v', [inv1, JSON.stringify([{ invoice_line_id: l, qty: 1 }]), '2025-02-05']);
  await val(D.as('office'), 'SELECT app.post_credit_note_once(gen_random_uuid(), $1) AS v', [cn]);
});
await step('release alloc Feb', async () => { await t.asUser(D.as('office'), (q: any) => q('SELECT app.release_allocation($1)', [alloc])); });
let dInv = '';
let kk = '';
let dd = '';
await step('decompte invoice, holdbacks, withholding, release', async () => {
  const k = await createContract(t, D, { number: 'D-PROBE' }); await approveTerms(t, D, k);
  const pl = await priceLines(t, k);
  kk = k;
  const dec = (await runDecompte(t, D, k, { [pl.l1]: 400, [pl.l2]: 50 }, { invoice: false })).id;
  dd = dec;
  dInv = await createInvoice(t, D.as('office'), D.p.customer, [serviceLine(1000000, 'Situation')], '2025-02-15');
  await rows(`INSERT INTO invoice_holdbacks (company_id, invoice_id, contract_id, decompte_id, kind, amount_centimes)
     SELECT $1, $2, $3, $4, x.kind, x.amount FROM (VALUES ('retenue_garantie', 70000), ('penalite', 10001), ('avance_remboursement', 100000), ('retenue_source', 150000)) AS x (kind, amount)`, [co, dInv, k, dec]);
  await approveInvoiceText(t, D, dInv); await postInvoice(t, D.as('office'), dInv, D.cat.warehouse);
  await cust('transfer', 300001, '2025-02-20', [{ document_id: dInv, amount_centimes: 300001 }]);
  await cust('transfer', 570001, '2025-03-10', [{ document_id: dInv, amount_centimes: 570001 }]);
  await val(D.as('office'), 'SELECT app.record_vat_withholding_once($1, $2, $3, $4::date, $5)::text AS v', [randomUUID(), dInv, 100000, '2025-03-10', 'ATT-1']);
  await val(D.as('office'), 'SELECT app.record_vat_withholding_once($1, $2, $3, $4::date, $5)::text AS v', [randomUUID(), dInv, 50000, '2025-03-12', 'ATT-2']);
});
await step('declare Jan, Feb', async () => {
  await val(D.as('owner'), 'SELECT app.declare_vat_return_once($1, 2025, 1)::text AS v', [randomUUID()]);
  await val(D.as('owner'), 'SELECT app.declare_vat_return_once($1, 2025, 2)::text AS v', [randomUUID()]);
});
await step('settings change (history)', async () => { await save({ cash_deduction_mode: 'all', vat_prorata_bp: 7500, penalty_vat_due: false, instrument_vat_date: 'recorded' }); });
// ---------- March+: late events
await step('March late payments + new docs', async () => {
  await cust('cheque', 8001, '2025-03-03', [{ document_id: inv2, amount_centimes: 8001 }]);
  await cust('transfer', 15001, '2025-03-04', [{ document_id: inv2, amount_centimes: 15001 }]);
  await supp(D.p.supplier, 'cash', 120001, '2025-03-05', [{ document_id: b3, amount_centimes: 120001 }], register);
  await supp(D.p.supplier, 'cheque', 99999, '2025-03-06', [{ document_id: b3, amount_centimes: 99999 }]);
  await bill(D.p.supplier, [{ total: 123457, vat: 20576, rate: 2000 }, { total: 45678, vat: 4152, rate: 1000 }], '2025-03-07');
  await expense({ expense_date: '2025-03-09' });
});

await step('extras: LCN, class-2 bill, withholding_not_recorded', async () => {
  const p = await cust('lcn', 6001, '2025-03-18', [{ document_id: inv2, amount_centimes: 6001 }]);
  await status('office', p, 'cleared', '2025-03-25');
  const id = await propose({ supplier_id: D.p.supplier, supplier_ref: `F-${(ref += 1)}`, invoice_date: '2025-03-19', total_centimes: 240000, vat_centimes: 40000 },
    [{ description: 'Materiel', line_total_centimes: 240000, vat_centimes: 40000, vat_rate_bp: 2000 }]);
  const [line] = await rows('SELECT id::text FROM supplier_invoice_lines WHERE supplier_invoice_id = $1 ORDER BY position', [id]);
  const acc = (await rows(`SELECT id::text FROM ledger_accounts WHERE company_id = $1 AND code = '2332'`, [co]))[0].id;
  await val(D.as('achats'), 'SELECT app.set_bill_line_account_once($1, $2, $3, true)::text AS v', [randomUUID(), line.id, acc]);
  await val(D.as('achats'), 'SELECT app.confirm_supplier_invoice($1) AS v', [id]);
  await supp(D.p.supplier, 'transfer', 240000, '2025-03-26', [{ document_id: id, amount_centimes: 240000 }]);
  // a second décompte invoice with a withholding holdback, paid in full, no withholding recorded -> the red flag row
  const inv = await createInvoice(t, D.as('office'), D.p.customer, [serviceLine(100000, 'Situation 2')], '2025-03-20');
  await rows(`INSERT INTO invoice_holdbacks (company_id, invoice_id, contract_id, decompte_id, kind, amount_centimes) VALUES ($1, $2, $3, $4, 'retenue_source', 15000)`, [co, inv, kk, dd]);
  await approveInvoiceText(t, D, inv); await postInvoice(t, D.as('office'), inv, D.cat.warehouse);
  const net = Number((await rows('SELECT ttc_centimes::text n FROM invoices WHERE id=$1', [inv]))[0].n);
  await cust('transfer', net - 15000, '2025-03-28', [{ document_id: inv, amount_centimes: net - 15000 }]);
});

await step('cancel withholding ATT-2 (today)', async () => {
  const w = (await rows(`SELECT id::text FROM ledger_vat_withholdings WHERE company_id=$1 AND amount_centimes=50000`, [co]))[0].id;
  await val(D.as('office'), 'SELECT app.cancel_vat_withholding_once($1, $2, $3)::text AS v', [randomUUID(), w, 'erreur']);
});


  // Quarterly: declare March, switch to quarters, declare April-June; the cumulative rows still match the old loops afterwards.
  await val(D.as('owner'), 'SELECT app.declare_vat_return_once($1, 2025, 3)::text AS v', [randomUUID()]);
  await t.asUser(D.as('owner'), (q: any) => q('SELECT app.save_ledger_settings($1::jsonb)', [JSON.stringify({ vat_period: 'quarterly' })]));
  await val(D.as('owner'), 'SELECT app.declare_vat_return_once($1, 2025, 2)::text AS v', [randomUUID()]);
  const q3 = (await t.asUser(D.as('owner'), (q: any) => q(`SELECT count(*)::int n FROM app.ledger_vat_return(2025, 3)`))) as any[];
  expect(q3[0].n).toBeGreaterThanOrEqual(0);
  expect(((await rows(`SELECT count(*)::int n FROM app._ledger_vat_sales($1, '2025-06-30'::date) EXCEPT ALL SELECT count(*)::int FROM app._ref_vat_sales($1, '2025-06-30'::date)`, [co])).length)).toBe(0);
  expect((await rows(`SELECT 1 FROM app._ref_vat_sales($1, '2025-03-31'::date) WHERE r_flag = 'withholding_not_recorded'`, [co])).length).toBeGreaterThan(0);
  const ends = ['2025-01-15', '2025-01-31', '2025-02-10', '2025-02-28', '2025-03-15', '2025-03-31', '2025-04-30', '2025-06-30', '2026-11-30'];
  let nSales = 0;
  let nDed = 0;
  let lostRows = 0;
  let exclRows = 0;
  const lines = new Set<string>();
  for (const d of ends) {
    const s = (await rows(`SELECT (SELECT count(*) FROM (SELECT * FROM app._ledger_vat_sales($1,$2::date) EXCEPT ALL SELECT * FROM app._ref_vat_sales($1,$2::date)) x)::int a,
       (SELECT count(*) FROM (SELECT * FROM app._ref_vat_sales($1,$2::date) EXCEPT ALL SELECT * FROM app._ledger_vat_sales($1,$2::date)) y)::int b,
       (SELECT count(*) FROM app._ref_vat_sales($1,$2::date))::int n`, [co, d]))[0];
    const x = (await rows(`SELECT (SELECT count(*) FROM (SELECT * FROM app._ledger_vat_ded_rows($1,$2::date) EXCEPT ALL SELECT * FROM app._ref_vat_ded_rows($1,$2::date,NULL)) x)::int a,
       (SELECT count(*) FROM (SELECT * FROM app._ref_vat_ded_rows($1,$2::date,NULL) EXCEPT ALL SELECT * FROM app._ledger_vat_ded_rows($1,$2::date)) y)::int b,
       (SELECT count(*) FROM app._ref_vat_ded_rows($1,$2::date,NULL))::int n,
       (SELECT count(*) FROM app._ref_vat_ded_rows($1,$2::date,NULL) WHERE r_lost <> 0)::int lost,
       (SELECT count(*) FROM app._ref_vat_ded_rows($1,$2::date,NULL) WHERE r_excluded IS NOT NULL)::int excl`, [co, d]))[0];
    expect({ d, salesNewOnly: s.a, salesOldOnly: s.b, dedNewOnly: x.a, dedOldOnly: x.b }).toEqual({ d, salesNewOnly: 0, salesOldOnly: 0, dedNewOnly: 0, dedOldOnly: 0 });
    nSales += s.n; nDed += x.n; lostRows += x.lost; exclRows += x.excl;
    for (const r of await rows(`SELECT DISTINCT r_line l FROM app._ref_vat_sales($1,$2::date)`, [co, d])) lines.add(r.l);
  }
  // The comparison is only worth something when the company really holds every case.
  expect(nSales).toBeGreaterThan(40);
  expect(nDed).toBeGreaterThan(40);
  expect(lostRows).toBeGreaterThan(0);
  expect(exclRows).toBeGreaterThan(0);
  for (const l of ['sales', 'advance', 'withheld', 'withheld_collected']) expect(lines.has(l)).toBe(true);
  expect([...lines].some((l) => l.startsWith('exempt:'))).toBe(true);
  }, 900000);
});

describe('speed fix B: opening items (old invoice and old bill with typed VAT, one without)', () => {
  it('old loops vs new: 0 differences', async () => {
    n += 1;
    const c = await seedInvoicing(t, `Atelier O${n}`);
    const co = c.co.companyId;
    await rows('UPDATE companies SET prices_include_vat = false WHERE id = $1', [co]);
    await t.asUser(c.as('owner'), (q) => q(`SELECT app.set_company_cost_basis('ht')`));
    await rows(`UPDATE suppliers SET tax_id = '12345678' WHERE id = $1`, [c.p.supplier]);
    const open1 = await val<string>(c.as('office'), `SELECT app.add_customer_open_item_once(gen_random_uuid(), $1, 'OLD-1', 60001, '2024-12-20'::date, '2025-01-20'::date)::text AS v`, [c.p.customer]);
    const open2 = await val<string>(c.as('office'), `SELECT app.add_customer_open_item_once(gen_random_uuid(), $1, 'OLD-2', 33333, '2024-12-21'::date, '2025-01-20'::date)::text AS v`, [c.p.customer]);
    await ledgerOn(t, co, '2025-01-01');
    const bill0 = await val<string>(c.as('admin'), `SELECT app.set_supplier_opening_balance($1, 45001, '2025-01-20')::text AS v`, [c.p.supplier]);
    await val(c.as('owner'), 'SELECT app.set_opening_vat_once($1, $2, $3, 10001, 2000)::text AS v', [randomUUID(), 'invoice', open1]);
    await val(c.as('owner'), 'SELECT app.set_opening_vat_once($1, $2, $3, 7501, 2000)::text AS v', [randomUUID(), 'supplier_invoice', bill0]);
    for (const [doc, amt, on] of [[open1, 30000, '2025-01-26'], [open2, 33333, '2025-01-27']] as const) {
      await val(c.as('office'), `SELECT app.record_customer_payment($1, 'transfer'::app.payment_method, $2, $3::date, '{}'::jsonb, NULL, $4::jsonb, NULL, NULL)::text AS v`,
        [c.p.customer, amt, on, JSON.stringify([{ document_id: doc, amount_centimes: amt }])]);
    }
    await val(c.as('admin'), `SELECT app.record_supplier_payment_once(gen_random_uuid(), $1, 'transfer'::app.payment_method, 20000, '2025-01-28'::date, '{}'::jsonb, NULL, $2::jsonb)::text AS v`,
      [c.p.supplier, JSON.stringify([{ document_id: bill0, amount_centimes: 20000 }])]);
    let rowsSeen = 0;
    for (const d of ['2025-01-31', '2025-03-31']) {
      const r = (
        await rows<{ a: number; b: number; c: number; e: number; n: number; m: number }>(
          `SELECT (SELECT count(*) FROM (SELECT * FROM app._ledger_vat_sales($1,$2::date) EXCEPT ALL SELECT * FROM app._ref_vat_sales($1,$2::date)) x)::int a,
                  (SELECT count(*) FROM (SELECT * FROM app._ref_vat_sales($1,$2::date) EXCEPT ALL SELECT * FROM app._ledger_vat_sales($1,$2::date)) y)::int b,
                  (SELECT count(*) FROM (SELECT * FROM app._ledger_vat_ded_rows($1,$2::date) EXCEPT ALL SELECT * FROM app._ref_vat_ded_rows($1,$2::date,NULL)) x)::int c,
                  (SELECT count(*) FROM (SELECT * FROM app._ref_vat_ded_rows($1,$2::date,NULL) EXCEPT ALL SELECT * FROM app._ledger_vat_ded_rows($1,$2::date)) y)::int e,
                  (SELECT count(*) FROM app._ref_vat_sales($1,$2::date) WHERE r_line = 'old_invoice')::int n,
                  (SELECT count(*) FROM app._ref_vat_ded_rows($1,$2::date,NULL) WHERE r_kind = 'old_bill')::int m`,
          [co, d],
        )
      )[0]!;
      expect([r.a, r.b, r.c, r.e]).toEqual([0, 0, 0, 0]);
      rowsSeen += r.n + r.m;
    }
    expect(rowsSeen).toBeGreaterThan(2);
  }, 300000);
});
