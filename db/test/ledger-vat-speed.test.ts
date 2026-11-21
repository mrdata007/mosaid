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
import { approveInvoiceText, createInvoice, postInvoice, seedInvoicing, serviceLine, type InvoicingCo } from './fixtures/invoicing.js';
import { ledgerOn } from '../src/testing.js';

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
      await approveInvoiceText(t, C, inv);
      await postInvoice(t, C.as('office'), inv, C.cat.warehouse);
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
        `SELECT app.record_supplier_payment($1, $2::app.payment_method, $3, $4::date, $5::jsonb, $6, $7::jsonb, NULL, NULL)::text AS v`,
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
