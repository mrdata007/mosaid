// 0650: VAT 2026 — from 2026-01-01 only 20 %, 10 % and 0 % on sales documents. 7 % (700 bp) and
// 14 % (1400 bp) are refused with 'vat_rate_retired' on quotes, sales orders and invoices dated
// from 2026; documents dated 2024-2025 keep them; a credit note of a pre-2026 invoice may carry the
// original rate; opening items are history. Rates are test values on a test company.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createTestDb, type TestDb, type UserCtx } from '../src/testing.js';
import { approveInvoiceText, createInvoice, postInvoice, seedInvoicing, serviceLine, type InvoicingCo } from './fixtures/invoicing.js';

let t: TestDb;
let n = 0;

beforeAll(async () => {
  t = await createTestDb();
});

afterAll(async () => {
  await t.db.close();
});

// a company made before 0653: 7 % / 14 % still active in its list (the 2026 rule is what refuses them)
const fresh = async (): Promise<InvoicingCo> => seedInvoicing(t, `TVA 2026 ${++n}`, { oldRates: true });

async function val<T>(c: UserCtx, sql: string, params: unknown[] = []): Promise<T> {
  const rows = await t.asUser(c, (q) => q<{ v: T }>(sql, params));
  return rows[0]!.v;
}

/** Admin writes with triggers off: stands for a draft saved before 0650 (never done by the app). */
async function rawAdmin(sql: string, params: unknown[]): Promise<void> {
  await t.asAdmin(async (q) => {
    await q("SET LOCAL session_replication_role = 'replica'");
    await q(sql, params);
  });
}

const rate = (bp: number, desc = 'Pose'): object => serviceLine(10000, desc, { vat_rate_bp: bp });

describe('app.vat_rate_retired', () => {
  it('700 and 1400 are retired from 2026-01-01 only; 0, 1000 and 2000 never', async () => {
    const r = await t.asAdmin((q) =>
      q<{ a: boolean; b: boolean; c: boolean; d: boolean; e: boolean; f: boolean }>(
        `SELECT app.vat_rate_retired(700, '2025-12-31') AS a, app.vat_rate_retired(1400, '2026-01-01') AS b,
                app.vat_rate_retired(700, '2026-06-01') AS c, app.vat_rate_retired(1000, '2026-06-01') AS d,
                app.vat_rate_retired(2000, '2027-01-01') AS e, app.vat_rate_retired(0, '2026-01-01') AS f`,
      ),
    );
    expect(r[0]).toEqual({ a: false, b: true, c: true, d: false, e: false, f: false });
  });
});

describe('invoices', () => {
  it('a 2026 invoice with a 14 % or 7 % line is refused; 10 %, 20 % and 0 % pass', async () => {
    const c = await fresh();
    await expect(createInvoice(t, c.as('office'), c.p.customer, [rate(1400)], '2026-01-01')).rejects.toThrow('vat_rate_retired');
    await expect(createInvoice(t, c.as('office'), c.p.customer, [rate(2000), rate(700, 'B')], '2026-03-15')).rejects.toThrow('vat_rate_retired');
    // a draft without a date takes today (2026 or later)
    await expect(createInvoice(t, c.as('office'), c.p.customer, [rate(700)])).rejects.toThrow('vat_rate_retired');
    const ok = await createInvoice(t, c.as('office'), c.p.customer, [rate(2000), rate(1000, 'B')], '2026-01-02');
    expect(ok).toMatch(/^[0-9a-f-]{36}$/);
  });

  it('an invoice dated 2025 keeps 7 % and 14 % and posts', async () => {
    const c = await fresh();
    const inv = await createInvoice(t, c.as('office'), c.p.customer, [rate(1400), rate(700, 'B')], '2025-12-31');
    await approveInvoiceText(t, c, inv);
    await postInvoice(t, c.as('office'), inv);
    const rows = await t.asAdmin((q) => q<{ status: string }>('SELECT status::text FROM invoices WHERE id = $1', [inv]));
    expect(rows[0]!.status).toBe('posted');
  });

  it('a draft saved with 14 % and dated 2026 is not rewritten but is refused at posting', async () => {
    const c = await fresh();
    const inv = await createInvoice(t, c.as('office'), c.p.customer, [rate(2000)], '2026-02-01');
    // 10000 with VAT inside at 14 %: vat round(10000 x 1400 / 11400) = 1228, ht 8772
    await rawAdmin('UPDATE invoice_lines SET vat_rate_bp = 1400, vat_centimes = 1228, ht_centimes = 8772 WHERE invoice_id = $1', [inv]);
    await rawAdmin('UPDATE invoices SET vat_centimes = 1228, ht_centimes = 8772 WHERE id = $1', [inv]);
    await approveInvoiceText(t, c, inv);
    await expect(postInvoice(t, c.as('office'), inv)).rejects.toThrow('vat_rate_retired');
    const rows = await t.asAdmin((q) =>
      q<{ status: string; r: number }>(
        'SELECT i.status::text, l.vat_rate_bp AS r FROM invoices i JOIN invoice_lines l ON l.invoice_id = i.id WHERE i.id = $1', [inv],
      ),
    );
    expect(rows).toEqual([{ status: 'draft', r: 1400 }]);
  });

  it('a 2025 draft at 7 % moved to a 2026 date is refused at posting', async () => {
    const c = await fresh();
    const inv = await createInvoice(t, c.as('office'), c.p.customer, [rate(700)], '2025-11-30');
    await rawAdmin("UPDATE invoices SET invoice_date = '2026-01-05' WHERE id = $1", [inv]);
    await approveInvoiceText(t, c, inv);
    await expect(postInvoice(t, c.as('office'), inv)).rejects.toThrow('vat_rate_retired');
  });

  it('a credit note dated 2026 of a 2025 invoice at 14 % keeps the original rate and posts', async () => {
    const c = await fresh();
    const inv = await createInvoice(t, c.as('office'), c.p.customer, [rate(1400)], '2025-10-01');
    await approveInvoiceText(t, c, inv);
    await postInvoice(t, c.as('office'), inv);
    const line = (await t.asAdmin((q) => q<{ id: string }>('SELECT id::text FROM invoice_lines WHERE invoice_id = $1', [inv])))[0]!.id;
    const cn = await val<string>(c.as('office'), "SELECT app.create_credit_note($1, $2::jsonb, '2026-02-10')::text AS v", [
      inv,
      JSON.stringify([{ invoice_line_id: line, qty: 1 }]),
    ]);
    await val<number>(c.as('office'), 'SELECT app.post_credit_note_once(gen_random_uuid(), $1) AS v', [cn]);
    const rows = await t.asAdmin((q) =>
      q<{ status: string; r: number }>(
        'SELECT i.status::text, l.vat_rate_bp AS r FROM invoices i JOIN invoice_lines l ON l.invoice_id = i.id WHERE i.id = $1', [cn],
      ),
    );
    expect(rows).toEqual([{ status: 'posted', r: 1400 }]);
  });

  it('an opening (imported) invoice row is never checked', async () => {
    const c = await fresh();
    const ok = await t.asAdmin((q) =>
      q<{ v: boolean }>("SELECT app._vat_rate_history_allowed($1, 'opening', NULL, 1400) AS v", [c.co.companyId]),
    );
    expect(ok[0]!.v).toBe(true);
  });
});

describe('quotes and sales orders', () => {
  it('a new quote (dated today, 2026 or later) refuses 7 % / 14 %; 10 % passes and sends', async () => {
    const c = await fresh();
    await expect(
      val<string>(c.as('office'), 'SELECT app.create_quote($1, $2::jsonb)::text AS v', [c.p.customer, JSON.stringify([rate(1400)])]),
    ).rejects.toThrow('vat_rate_retired');
    const q = await val<string>(c.as('office'), 'SELECT app.create_quote($1, $2::jsonb)::text AS v', [c.p.customer, JSON.stringify([rate(1000)])]);
    await t.asUser(c.as('office'), (x) => x('SELECT app.send_quote($1)', [q]));
  });

  it('a draft quote saved with 7 % is refused when sent, and stays a draft', async () => {
    const c = await fresh();
    const q = await val<string>(c.as('office'), 'SELECT app.create_quote($1, $2::jsonb)::text AS v', [c.p.customer, JSON.stringify([rate(2000)])]);
    await rawAdmin('UPDATE quote_lines SET vat_rate_bp = 700 WHERE quote_id = $1', [q]);
    await expect(t.asUser(c.as('office'), (x) => x('SELECT app.send_quote($1)', [q]))).rejects.toThrow('vat_rate_retired');
    const rows = await t.asAdmin((x) => x<{ status: string }>('SELECT status::text FROM quotes WHERE id = $1', [q]));
    expect(rows[0]!.status).toBe('draft');
  });

  it('a sales order (dated today) refuses 14 %; 20 % passes', async () => {
    const c = await fresh();
    await expect(
      val<string>(c.as('office'), 'SELECT app.create_sales_order($1, $2::jsonb)::text AS v', [c.p.customer, JSON.stringify([rate(1400)])]),
    ).rejects.toThrow('vat_rate_retired');
    const o = await val<string>(c.as('office'), 'SELECT app.create_sales_order($1, $2::jsonb)::text AS v', [c.p.customer, JSON.stringify([rate(2000)])]);
    expect(o).toMatch(/^[0-9a-f-]{36}$/);
  });

  it('the rate list itself is kept (history needs the 7 % and 14 % rows)', async () => {
    const c = await fresh();
    const rows = await t.asAdmin((q) =>
      q<{ rate_bp: number }>('SELECT rate_bp FROM vat_rates WHERE company_id = $1 ORDER BY rate_bp', [c.co.companyId]),
    );
    expect(rows.map((r) => r.rate_bp)).toEqual([0, 700, 1000, 1400, 2000]);
  });
});
