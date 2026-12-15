// 0651-0654 (trade swarm 2026-11-26, BTP-002 / EPI-007 / EPI-002): from 2026-01-01 only 0 %, 10 % and 20 %
// on every operation we issue: sales (any other rate, e.g. 13 %, not only 7 % / 14 %), purchase orders, tender
// bordereaux, marchés, avenants and décomptes; the Taxes screen refuses creating or activating another rate
// and no longer renames a rate on "Nouveau"; new companies get 7 % / 14 % inactive, test companies have every
// other rate inactive; a Particulier customer's invoice needs no raison sociale / ICE. Rates are test values on
// test companies. The retired rates are switched on by the admin where a test needs a company that still has
// them active (an existing company: the rate check of each function passes and the 2026 rule is what refuses).
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createTestDb, type TestDb, type UserCtx } from '../src/testing.js';
import { approveTerms, createContract, M001_LINES, seedContractsCo, type ContractsCo } from './fixtures/contracts.js';
import {
  approveAndPostWithExemptions,
  approveInvoiceText,
  createInvoice,
  postInvoice,
  seedInvoicing,
  serviceLine,
  type InvoicingCo,
} from './fixtures/invoicing.js';

let t: TestDb;
let n = 0;

beforeAll(async () => {
  t = await createTestDb();
});

afterAll(async () => {
  await t.db.close();
});

const ALLOWED = [0, 1000, 2000] as const;

/** An existing company: 7 %, 14 % and a hand-made 13 % active in its list. */
async function withOldRates(companyId: string): Promise<void> {
  await t.asAdmin(async (q) => {
    for (const [bp, label] of [[700, 'TVA 7 %'], [1400, 'TVA 14 %'], [1300, 'TVA 13 %']] as const) {
      await q(
        `INSERT INTO vat_rates (company_id, rate_bp, label, active) VALUES ($1, $2, $3, true)
         ON CONFLICT (company_id, rate_bp) DO UPDATE SET active = true`,
        [companyId, bp, label],
      );
    }
  });
}

const fresh = async (): Promise<InvoicingCo> => {
  const c = await seedInvoicing(t, `TVA liste ${++n}`);
  await withOldRates(c.co.companyId);
  return c;
};

async function val<T>(c: UserCtx, sql: string, params: unknown[] = []): Promise<T> {
  const rows = await t.asUser(c, (q) => q<{ v: T }>(sql, params));
  return rows[0]!.v;
}

/** Admin write with triggers off: stands for a row saved before 0651 / 0652 (never done by the app). */
async function rawAdmin(sql: string, params: unknown[]): Promise<void> {
  await t.asAdmin(async (q) => {
    await q("SET LOCAL session_replication_role = 'replica'");
    await q(sql, params);
  });
}

const rate = (bp: number, desc = 'Pose'): object => serviceLine(10000, desc, { vat_rate_bp: bp });

describe('app.vat_rate_retired: an allow list', () => {
  it('from 2026-01-01 anything but 0, 1000 and 2000 is retired; before, nothing is', async () => {
    const r = await t.asAdmin((q) =>
      q<Record<string, boolean>>(
        `SELECT app.vat_rate_retired(1300, '2026-01-01') AS a, app.vat_rate_retired(550, '2026-06-01') AS b,
                app.vat_rate_retired(1300, '2025-12-31') AS c, app.vat_rate_retired(700, '2026-03-01') AS d,
                app.vat_rate_retired(0, '2026-03-01') AS e, app.vat_rate_retired(1000, '2026-03-01') AS f,
                app.vat_rate_retired(2000, '2026-03-01') AS g, app.vat_rate_retired(NULL, '2026-03-01') AS h,
                app.vat_rate_retired(1300, NULL) AS i, app.vat_2026_rate_ok(1000) AS j, app.vat_2026_rate_ok(1400) AS k`,
      ),
    );
    expect(r[0]).toEqual({ a: true, b: true, c: false, d: true, e: false, f: false, g: false, h: false, i: true, j: true, k: false });
  });
});

describe('sales: 13 % no longer leaks', () => {
  it('a 2026 quote, sales order and invoice refuse 13 %', async () => {
    const c = await fresh();
    await expect(
      val<string>(c.as('office'), 'SELECT app.create_quote($1, $2::jsonb)::text AS v', [c.p.customer, JSON.stringify([rate(1300)])]),
    ).rejects.toThrow('vat_rate_retired');
    await expect(
      val<string>(c.as('office'), 'SELECT app.create_sales_order($1, $2::jsonb)::text AS v', [c.p.customer, JSON.stringify([rate(1300)])]),
    ).rejects.toThrow('vat_rate_retired');
    await expect(createInvoice(t, c.as('office'), c.p.customer, [rate(2000), rate(1300, 'B')], '2026-02-01')).rejects.toThrow('vat_rate_retired');
  });

  it.each(ALLOWED)('%i bp passes on a 2026 quote (sent), sales order and invoice', async (bp) => {
    const c = await fresh();
    const q = await val<string>(c.as('office'), 'SELECT app.create_quote($1, $2::jsonb)::text AS v', [c.p.customer, JSON.stringify([rate(bp)])]);
    await t.asUser(c.as('office'), (x) => x('SELECT app.send_quote($1)', [q]));
    const o = await val<string>(c.as('office'), 'SELECT app.create_sales_order($1, $2::jsonb)::text AS v', [c.p.customer, JSON.stringify([rate(bp)])]);
    expect(o).toMatch(/^[0-9a-f-]{36}$/);
    const inv = await createInvoice(t, c.as('office'), c.p.customer, [rate(bp)], '2026-02-01');
    if (bp === 0) await approveAndPostWithExemptions(t, c, inv, null, '91');
    else {
      await approveInvoiceText(t, c, inv);
      await postInvoice(t, c.as('office'), inv);
    }
    const rows = await t.asAdmin((x) => x<{ status: string }>('SELECT status::text FROM invoices WHERE id = $1', [inv]));
    expect(rows[0]!.status).toBe('posted');
  });

  it('a 2025 invoice keeps its 13 % and posts (history)', async () => {
    const c = await fresh();
    const inv = await createInvoice(t, c.as('office'), c.p.customer, [rate(1300)], '2025-11-30');
    await approveInvoiceText(t, c, inv);
    await postInvoice(t, c.as('office'), inv);
    const rows = await t.asAdmin((x) => x<{ status: string }>('SELECT status::text FROM invoices WHERE id = $1', [inv]));
    expect(rows[0]!.status).toBe('posted');
  });

  it('a draft quote saved at 13 % is refused when sent and stays a draft', async () => {
    const c = await fresh();
    const q = await val<string>(c.as('office'), 'SELECT app.create_quote($1, $2::jsonb)::text AS v', [c.p.customer, JSON.stringify([rate(2000)])]);
    await rawAdmin('UPDATE quote_lines SET vat_rate_bp = 1300 WHERE quote_id = $1', [q]);
    await expect(t.asUser(c.as('office'), (x) => x('SELECT app.send_quote($1)', [q]))).rejects.toThrow('vat_rate_retired');
    const rows = await t.asAdmin((x) => x<{ status: string }>('SELECT status::text FROM quotes WHERE id = $1', [q]));
    expect(rows[0]!.status).toBe('draft');
  });
});

describe('purchase orders (Achats, Chantiers -> Commander)', () => {
  const priced = (c: InvoicingCo, bp: number) => ({ item_id: c.cat.wood, unit_id: c.cat.piece, qty: 2, unit_price_centimes: 10000, vat_rate_bp: bp });
  const createPo = (c: InvoicingCo, lines: object[]) =>
    val<string>(c.as('achats'), 'SELECT app.create_purchase_order_once($1, $2, $3::jsonb, NULL, NULL)::text AS v', [
      randomUUID(),
      c.p.supplier,
      JSON.stringify(lines),
    ]);
  const send = (c: InvoicingCo, po: string) => val<number>(c.as('achats'), 'SELECT app.send_purchase_order($1) AS v', [po]);

  it('a new order refuses 7 %, 14 % and 13 % lines', async () => {
    const c = await fresh();
    for (const bp of [700, 1400, 1300]) await expect(createPo(c, [priced(c, bp)])).rejects.toThrow('vat_rate_retired');
    await expect(createPo(c, [priced(c, 2000), priced(c, 700)])).rejects.toThrow('vat_rate_retired');
  });

  it.each(ALLOWED)('%i bp passes and the order is confirmed', async (bp) => {
    const c = await fresh();
    const po = await createPo(c, [priced(c, bp)]);
    await send(c, po);
    const rows = await t.asAdmin((x) => x<{ status: string }>('SELECT status::text FROM purchase_orders WHERE id = $1', [po]));
    expect(rows[0]!.status).toBe('sent');
  });

  it('an order line typed as a total (no rate) is not checked', async () => {
    const c = await fresh();
    const po = await createPo(c, [{ item_id: c.cat.wood, unit_id: c.cat.piece, qty: 1, line_total_centimes: 10700, vat_centimes: 700 }]);
    await send(c, po);
  });

  it('a draft order saved at 7 % is refused at "Confirmer la commande" and stays a draft', async () => {
    const c = await fresh();
    const po = await createPo(c, [priced(c, 2000)]);
    await rawAdmin('UPDATE purchase_order_lines SET vat_rate_bp = 700 WHERE purchase_order_id = $1', [po]);
    await expect(send(c, po)).rejects.toThrow('vat_rate_retired');
    const rows = await t.asAdmin((x) => x<{ status: string }>('SELECT status::text FROM purchase_orders WHERE id = $1', [po]));
    expect(rows[0]!.status).toBe('draft');
  });

  it('an order line written by any path (here the admin, as Chantiers -> Commander does) is checked', async () => {
    const c = await fresh();
    const po = await createPo(c, [priced(c, 2000)]);
    await expect(
      t.asAdmin((q) =>
        q(
          `INSERT INTO purchase_order_lines (company_id, purchase_order_id, position, item_id, unit_id, qty, qty_base, unit_price_centimes, vat_rate_bp, price_source)
           VALUES ($1, $2, 2, $3, $4, 1, 1, 1000, 1400, 'unit_price')`,
          [c.co.companyId, po, c.cat.wood, c.cat.piece],
        ),
      ),
    ).rejects.toThrow('vat_rate_retired');
  });
});

describe('Marchés: bordereau, marché, avenant, décompte', () => {
  let A: ContractsCo;
  beforeAll(async () => {
    A = await seedContractsCo(t, 'TVA marchés');
    await withOldRates(A.co.companyId);
  });

  const tender = (deadline: string | null) =>
    A.val<string>(A.as('ventes'), 'SELECT app.tender_create_once($1, $2::jsonb)::text AS v', [
      randomUUID(),
      JSON.stringify({ reference: `AO-${randomUUID().slice(0, 6)}`, buyer_name: 'Commune', object: 'Voirie', nature: 'travaux', ...(deadline ? { submission_deadline: deadline } : {}) }),
    ]);
  // a deadline must lie in the future when typed (invalid_date otherwise): a fixed 2026 date expired on 2026-12-15.
  // Any deadline from 2026-01-01 on takes the same branch of the rule, so take one a year ahead.
  const FUTURE_DEADLINE = `${new Date().getUTCFullYear() + 1}-06-15T10:00`;
  const tenderLine = (T: string, bp: number) =>
    A.val<string>(A.as('ventes'), 'SELECT app.tender_line_save($1, NULL, $2::jsonb)::text AS v', [
      T,
      JSON.stringify({ designation: 'Béton', unit: 'm3', quantity: 2, unit_price_centimes: 50000, vat_rate_bp: bp }),
    ]);
  const lines14 = M001_LINES.map((l) => ('vat_rate_bp' in l ? { ...l, vat_rate_bp: 1400 } : l));

  it('bordereau: a tender due in 2026 (or without a deadline) refuses 14 % and 13 %; 0, 10 and 20 % pass', async () => {
    const T = await tender(FUTURE_DEADLINE);
    await expect(tenderLine(T, 1400)).rejects.toThrow('vat_rate_retired');
    await expect(tenderLine(T, 1300)).rejects.toThrow('vat_rate_retired');
    for (const bp of ALLOWED) expect(await tenderLine(T, bp)).toMatch(/^[0-9a-f-]{36}$/);
    const T2 = await tender(null);
    await expect(tenderLine(T2, 700)).rejects.toThrow('vat_rate_retired');
  });

  it('bordereau: a tender due in 2025 keeps its 14 % (history)', async () => {
    // a deadline in the past cannot be typed any more (invalid_date): a tender made in 2025, still open
    const T = await tender(FUTURE_DEADLINE);
    await rawAdmin("UPDATE tenders SET submission_deadline = '2025-10-01T10:00:00+01' WHERE id = $1", [T]);
    expect(await tenderLine(T, 1400)).toMatch(/^[0-9a-f-]{36}$/);
  });

  it('marché notified in 2026 refuses 14 % lines; notified in 2025 keeps them; 0, 10, 20 % pass', async () => {
    await expect(createContract(t, A, { lines: lines14 })).rejects.toThrow('vat_rate_retired');
    expect(await createContract(t, A, { lines: lines14, approval_notified_on: '2025-06-01' })).toMatch(/^[0-9a-f-]{36}$/);
    for (const bp of ALLOWED) {
      const lines = M001_LINES.map((l) => ('vat_rate_bp' in l ? { ...l, vat_rate_bp: bp } : l));
      expect(await createContract(t, A, { lines })).toMatch(/^[0-9a-f-]{36}$/);
    }
  });

  it('the revision VAT rate and an avenant follow the same rule', async () => {
    const K = await createContract(t, A);
    await expect(t.asAdmin((q) => q('UPDATE contracts SET revision_vat_rate_bp = 1400 WHERE id = $1', [K]))).rejects.toThrow('vat_rate_retired');
    await t.asAdmin((q) => q('UPDATE contracts SET revision_vat_rate_bp = 1000 WHERE id = $1', [K]));
    const K25 = await createContract(t, A, { approval_notified_on: '2025-06-01' });
    await t.asAdmin((q) => q('UPDATE contracts SET revision_vat_rate_bp = 1400 WHERE id = $1', [K25]));
    // an avenant takes the marché's revision rate: 14 % on an avenant made now is refused
    await expect(
      A.val<string>(A.as('ventes'), 'SELECT app.amendment_save($1, NULL, $2::jsonb)::text AS v', [
        K25,
        JSON.stringify({ reason: 'Travaux en plus', amount_change_ht_centimes: 100000 }),
      ]),
    ).rejects.toThrow('vat_rate_retired');
    // an avenant of days only carries no VAT: allowed; on the 2026 marché at 10 % an amount passes
    expect(
      await A.val<string>(A.as('ventes'), 'SELECT app.amendment_save($1, NULL, $2::jsonb)::text AS v', [K25, JSON.stringify({ reason: 'Délai', days_change: 10 })]),
    ).toMatch(/^[0-9a-f-]{36}$/);
    expect(
      await A.val<string>(A.as('ventes'), 'SELECT app.amendment_save($1, NULL, $2::jsonb)::text AS v', [
        K,
        JSON.stringify({ reason: 'Travaux en plus', amount_change_ht_centimes: 100000 }),
      ]),
    ).toMatch(/^[0-9a-f-]{36}$/);
  });

  // Review of PR #61 (S1): a décompte is invoiced the day it is made, so its rates are judged on
  // greatest(period_to, today): a 2025 period typed now would otherwise die at its invoice (0650).
  const createDecompte = (K: string, periodTo: string) =>
    A.val<string>(A.as('ventes'), 'SELECT app.decompte_create_once($1, $2, $3::jsonb)::text AS v', [
      randomUUID(),
      K,
      JSON.stringify({ period_to: periodTo, penalty_days_ours: 0 }),
    ]);

  it('décompte: a 2025 marché at 14 % cannot make a décompte now, for a 2026 period nor for a 2025 one', async () => {
    const K = await createContract(t, A, { lines: lines14, approval_notified_on: '2025-06-01' });
    await approveTerms(t, A, K);
    await expect(createDecompte(K, '2026-01-31')).rejects.toThrow('vat_rate_retired');
    await expect(createDecompte(K, '2025-12-31')).rejects.toThrow('vat_rate_retired');
    expect(await t.asAdmin((q) => q('SELECT id FROM decomptes WHERE contract_id = $1', [K]))).toEqual([]);
  });

  it('décompte: one saved before the rule (a 14 % line under it) is refused at Proposer, even for a 2025 period, and stays a draft', async () => {
    const K = await createContract(t, A, { approval_notified_on: '2025-06-01' });
    await approveTerms(t, A, K);
    const D = await createDecompte(K, '2025-12-31');
    await rawAdmin("UPDATE contract_price_lines SET vat_rate_bp = 1400 WHERE contract_id = $1 AND kind = 'prix'", [K]);
    await expect(A.call(A.as('ventes'), 'SELECT app.decompte_propose($1)', [D])).rejects.toThrow('vat_rate_retired');
    const s = await t.asAdmin((q) => q<{ status: string }>('SELECT status FROM decomptes WHERE id = $1', [D]));
    expect(s[0]!.status).toBe('brouillon');
  });

  it('décompte: a revisable marché with a 14 % revision rate is refused until the rate is changed (Conditions), then works', async () => {
    const K = await createContract(t, A, { approval_notified_on: '2025-06-01' });
    await approveTerms(t, A, K);
    await rawAdmin('UPDATE contracts SET revisable = true, revision_vat_rate_bp = 1400 WHERE id = $1', [K]);
    await expect(createDecompte(K, '2025-12-31')).rejects.toThrow('vat_rate_retired');
    await t.asAdmin((q) => q('UPDATE contracts SET revision_vat_rate_bp = 2000 WHERE id = $1', [K]));
    const D = await createDecompte(K, '2025-12-31');
    await A.call(A.as('ventes'), 'SELECT app.decompte_propose($1)', [D]);
  });

  it('décompte: a 2026 marché at 20 % is created and proposed', async () => {
    const K = await createContract(t, A);
    await approveTerms(t, A, K);
    const D = await A.val<string>(A.as('ventes'), 'SELECT app.decompte_create_once($1, $2, $3::jsonb)::text AS v', [
      randomUUID(),
      K,
      JSON.stringify({ period_to: '2026-02-28', penalty_days_ours: 0 }),
    ]);
    await A.call(A.as('ventes'), 'SELECT app.decompte_propose($1)', [D]);
  });
});

describe('advance VAT (TVA sur avance)', () => {
  const pay = (c: InvoicingCo, date: string) =>
    val<string>(c.as('office'), `SELECT app.record_customer_payment($1, 'transfer'::app.payment_method, 100000, $2::date, '{}'::jsonb, NULL, '[]'::jsonb, NULL, NULL)::text AS v`, [c.p.customer, date]);
  const setRate = (c: InvoicingCo, payment: string, bp: number) =>
    val<string>(c.as('office'), `SELECT app.set_ledger_document_option_once($1, 'payment', $2, 'advance_vat_rate_bp', $3)::text AS v`, [randomUUID(), payment, String(bp)]);

  it('a 2026 payment refuses 7 %, 14 % and 13 % as its advance rate; 0, 10 and 20 % pass', async () => {
    const c = await fresh();
    const p = await pay(c, '2026-02-02');
    for (const bp of [700, 1400, 1300]) await expect(setRate(c, p, bp)).rejects.toThrow('vat_rate_retired');
    for (const bp of ALLOWED) await setRate(c, p, bp);
    const rows = await t.asAdmin((q) => q<{ r: number }>("SELECT advance_vat_rate_bp AS r FROM ledger_document_options WHERE target_type = 'payment' AND target_id = $1", [p]));
    expect(rows).toEqual([{ r: 2000 }]);
  });

  it('a 2025 payment keeps 14 % (history)', async () => {
    const c = await fresh();
    const p = await pay(c, '2025-06-02');
    await setRate(c, p, 1400);
    const rows = await t.asAdmin((q) => q<{ r: number }>("SELECT advance_vat_rate_bp AS r FROM ledger_document_options WHERE target_type = 'payment' AND target_id = $1", [p]));
    expect(rows).toEqual([{ r: 1400 }]);
  });

  it('the company default advance rate: 14 % refused, 10 % saved, an unchanged rate is never judged again', async () => {
    const c = await fresh();
    const id = c.co.companyId;
    await expect(t.asAdmin((q) => q('UPDATE ledger_settings SET advance_vat_rate_bp = 1400 WHERE company_id = $1', [id]))).rejects.toThrow('vat_rate_retired');
    await t.asAdmin((q) => q('UPDATE ledger_settings SET advance_vat_rate_bp = 1000 WHERE company_id = $1', [id]));
    // a row saved before the rule with 14 %: another settings save that leaves it as it is still works
    await rawAdmin('UPDATE ledger_settings SET advance_vat_rate_bp = 1400 WHERE company_id = $1', [id]);
    await t.asAdmin((q) => q('UPDATE ledger_settings SET advance_vat_rate_bp = advance_vat_rate_bp, updated_at = now() WHERE company_id = $1', [id]));
    const rows = await t.asAdmin((q) => q<{ r: number }>('SELECT advance_vat_rate_bp AS r FROM ledger_settings WHERE company_id = $1', [id]));
    expect(rows).toEqual([{ r: 1400 }]);
  });
});

describe('Taxes: create / edit', () => {
  const ratesOf = (companyId: string) =>
    t.asAdmin((q) =>
      q<{ rate_bp: number; label: string | null; active: boolean }>('SELECT rate_bp, label, active FROM vat_rates WHERE company_id = $1 ORDER BY rate_bp', [companyId]),
    );

  it('a new company has 20 %, 10 %, 0 % active and 14 % / 7 % inactive', async () => {
    const c = await seedInvoicing(t, `TVA seed ${++n}`);
    expect(await ratesOf(c.co.companyId)).toEqual([
      { rate_bp: 0, label: 'Exonéré (0 %)', active: true },
      { rate_bp: 700, label: 'TVA 7 %', active: false },
      { rate_bp: 1000, label: 'TVA 10 %', active: true },
      { rate_bp: 1400, label: 'TVA 14 %', active: false },
      { rate_bp: 2000, label: 'TVA 20 %', active: true },
    ]);
  });

  it('Nouveau refuses 7 %, 14 %, 13 % and 5,5 % in 2026', async () => {
    const c = await seedInvoicing(t, `TVA new ${++n}`);
    for (const bp of [700, 1400, 1300, 550]) {
      await expect(val(c.as('owner'), 'SELECT app.create_vat_rate($1, $2)::text AS v', [bp, 'X'])).rejects.toThrow('vat_rate_retired');
    }
    expect((await ratesOf(c.co.companyId)).map((r) => r.rate_bp)).toEqual([0, 700, 1000, 1400, 2000]);
  });

  it('Nouveau on a rate already in the list is refused and renames nothing', async () => {
    const c = await seedInvoicing(t, `TVA dup ${++n}`);
    await expect(val(c.as('owner'), 'SELECT app.create_vat_rate($1, $2)::text AS v', [2000, 'Autre nom'])).rejects.toThrow('vat_rate_exists');
    expect((await ratesOf(c.co.companyId)).find((r) => r.rate_bp === 2000)?.label).toBe('TVA 20 %');
  });

  it.each(ALLOWED)('Nouveau adds %i bp when it is not in the list yet', async (bp) => {
    const c = await seedInvoicing(t, `TVA add ${++n}`);
    await t.asAdmin((q) => q('DELETE FROM vat_rates WHERE company_id = $1 AND rate_bp = $2', [c.co.companyId, bp]));
    const id = await val<string>(c.as('owner'), 'SELECT app.create_vat_rate($1, $2)::text AS v', [bp, ' Taux ']);
    expect(id).toMatch(/^[0-9a-f-]{36}$/);
    expect((await ratesOf(c.co.companyId)).find((r) => r.rate_bp === bp)).toEqual({ rate_bp: bp, label: 'Taux', active: true });
  });

  it('app.save_vat_rate (the one call of vat.save_rate) dispatches: create -> create_vat_rate, else set_vat_rate; create NULL -> invalid_event', async () => {
    const c = await seedInvoicing(t, `TVA save ${++n}`);
    await expect(val(c.as('owner'), 'SELECT app.save_vat_rate(2000, $1, true, true)::text AS v', ['Autre'])).rejects.toThrow('vat_rate_exists');
    await expect(val(c.as('owner'), 'SELECT app.save_vat_rate(1300, $1, true, true)::text AS v', ['X'])).rejects.toThrow('vat_rate_retired');
    await val(c.as('owner'), 'SELECT app.save_vat_rate(2000, $1, true, false)::text AS v', ['Normal']);
    expect((await ratesOf(c.co.companyId)).find((r) => r.rate_bp === 2000)).toEqual({ rate_bp: 2000, label: 'Normal', active: true });
    await expect(val(c.as('owner'), 'SELECT app.save_vat_rate(1400, $1, true, false)::text AS v', ['X'])).rejects.toThrow('vat_rate_retired');
    await expect(val(c.as('owner'), 'SELECT app.save_vat_rate(1000, $1, true, NULL)::text AS v', ['X'])).rejects.toThrow('invalid_event');
    await expect(val(c.as('office'), 'SELECT app.save_vat_rate(1000, $1, true, false)::text AS v', ['X'])).rejects.toThrow('forbidden_role');
  });

  it('Nouveau keeps the label checks and company.edit', async () => {
    const c = await seedInvoicing(t, `TVA checks ${++n}`);
    await expect(val(c.as('owner'), 'SELECT app.create_vat_rate($1, $2)::text AS v', [1300, 'x'.repeat(61)])).rejects.toThrow('invalid_event');
    await expect(val(c.as('owner'), 'SELECT app.create_vat_rate($1, $2)::text AS v', [-1, 'x'])).rejects.toThrow('invalid_amount');
    await expect(val(c.as('office'), 'SELECT app.create_vat_rate($1, $2)::text AS v', [1000, 'x'])).rejects.toThrow('forbidden_role');
  });

  it('Modifier: a retired rate cannot be made active; it can be renamed while off, or turned off', async () => {
    const c = await fresh(); // 7 %, 14 %, 13 % active (an existing company)
    await expect(val(c.as('owner'), 'SELECT app.set_vat_rate(1400, $1, true)::text AS v', ['TVA 14 %'])).rejects.toThrow('vat_rate_retired');
    await val(c.as('owner'), 'SELECT app.set_vat_rate(1400, $1, false)::text AS v', ['TVA 14 % (avant 2026)']);
    await val(c.as('owner'), 'SELECT app.set_vat_rate(1300, $1, false)::text AS v', ['TVA 13 %']);
    const rows = await ratesOf(c.co.companyId);
    expect(rows.find((r) => r.rate_bp === 1400)).toEqual({ rate_bp: 1400, label: 'TVA 14 % (avant 2026)', active: false });
    expect(rows.find((r) => r.rate_bp === 1300)?.active).toBe(false);
    for (const bp of ALLOWED) await val(c.as('owner'), 'SELECT app.set_vat_rate($1, $2, true)::text AS v', [bp, `Taux ${bp}`]);
    expect((await ratesOf(c.co.companyId)).filter((r) => r.active).map((r) => r.rate_bp)).toEqual([0, 700, 1000, 2000]);
  });

  it('a company registered as a test company has every rate outside 0 / 10 / 20 % switched off', async () => {
    const c = await fresh();
    await t.asAdmin((q) => q('INSERT INTO app.test_companies (company_id) VALUES ($1)', [c.co.companyId]));
    expect((await ratesOf(c.co.companyId)).filter((r) => r.active).map((r) => r.rate_bp)).toEqual([0, 1000, 2000]);
    // and the copy helper (clone-company) does the same after its copy
    await t.asAdmin((q) => q('UPDATE vat_rates SET active = true WHERE company_id = $1 AND rate_bp = 1300', [c.co.companyId]));
    await t.asAdmin((q) => q('SELECT app._vat_2026_test_company_rates($1)', [c.co.companyId]));
    expect((await ratesOf(c.co.companyId)).filter((r) => r.active).map((r) => r.rate_bp)).toEqual([0, 1000, 2000]);
  });

  it('the helper leaves an ordinary company alone', async () => {
    const c = await fresh();
    await t.asAdmin((q) => q('SELECT app._vat_2026_test_company_rates($1)', [c.co.companyId]));
    expect((await ratesOf(c.co.companyId)).filter((r) => r.active).map((r) => r.rate_bp)).toEqual([0, 700, 1000, 1300, 1400, 2000]);
  });
});

describe('Particulier invoices (0654)', () => {
  async function person(c: InvoicingCo, fields: { name?: string; address?: string | null; isCompany?: boolean } = {}): Promise<string> {
    return t.asAdmin(async (q) => {
      const rows = await q<{ id: string }>(
        `INSERT INTO customers (company_id, name, photo_path, address, city, is_company, legal_rev, created_by, payment_terms_days)
         VALUES ($1, $2, 'test/p.jpg', $3, 'Agadir', $4, 1, $5, 0) RETURNING id::text AS id`,
        [c.co.companyId, fields.name ?? `Client comptoir ${++n}`, fields.address === undefined ? '3 rue du Souk' : fields.address, fields.isCompany ?? false, c.co.userIds.owner],
      );
      const id = rows[0]!.id;
      await q(
        `INSERT INTO text_checks (company_id, subject_type, subject_id, subject_rev, snapshot, status, requested_by, decided_by, decided_at)
         VALUES ($1, 'customer', $2, 1, '{}'::jsonb, 'approved', $3, $4, now())`,
        [c.co.companyId, id, c.co.userIds.owner, c.co.userIds.checker],
      );
      return id;
    });
  }
  const missing = (c: InvoicingCo, inv: string) => val<string[]>(c.as('office'), 'SELECT app.invoice_missing_mentions($1) AS v', [inv]);

  it('a private person with a name and an address: no raison sociale, ICE or IF needed; the invoice posts', async () => {
    const c = await seedInvoicing(t, `Particulier ${++n}`);
    const p = await person(c);
    const inv = await createInvoice(t, c.as('office'), p, [rate(2000)], null);
    expect(await missing(c, inv)).toEqual([]);
    await approveInvoiceText(t, c, inv);
    await postInvoice(t, c.as('office'), inv);
    const rows = await t.asAdmin((q) => q<{ status: string; name: string | null }>(
      "SELECT status::text, buyer_legal ->> 'name' AS name FROM invoices WHERE id = $1", [inv]));
    expect(rows[0]!.status).toBe('posted');
    expect(rows[0]!.name).toMatch(/^Client comptoir/);
    expect(await missing(c, inv)).toEqual([]);
  });

  it('a private person without an address: the missing field is the customer\'s address', async () => {
    const c = await seedInvoicing(t, `Particulier ${++n}`);
    const p = await person(c, { address: null });
    const inv = await createInvoice(t, c.as('office'), p, [rate(2000)], null);
    expect(await missing(c, inv)).toEqual(['buyer.address']);
    await approveInvoiceText(t, c, inv);
    await expect(postInvoice(t, c.as('office'), inv)).rejects.toThrow('missing_mentions');
  });

  it('a business customer still needs its ICE; a blank raison sociale falls back to its name (0782, D5)', async () => {
    const c = await seedInvoicing(t, `Particulier ${++n}`);
    const p = await person(c, { isCompany: true });
    const inv = await createInvoice(t, c.as('office'), p, [rate(2000)], null);
    expect(await missing(c, inv)).toEqual(['buyer.ice']);
  });

  it('the seller\'s own missing fields are reported as seller fields', async () => {
    const c = await seedInvoicing(t, `Particulier ${++n}`);
    const p = await person(c);
    await t.asAdmin((q) => q('UPDATE company_legal_details SET tax_id = NULL WHERE company_id = $1', [c.co.companyId]));
    const inv = await createInvoice(t, c.as('office'), p, [rate(2000)], null);
    expect(await missing(c, inv)).toEqual(['seller.tax_id']);
  });
});
