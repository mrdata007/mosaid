// 0049: the relaxed quotes check (a cancelled quote may have no number; draft <-> no number still
// holds for every other status) and app.confirm_quote / app.cancel_quote at the database level.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { seedInvoicing, type InvoicingCo } from './fixtures/invoicing.js';
import { createTestDb, type TestDb } from '../src/testing.js';

let t: TestDb;
let L: InvoicingCo;
const LINES = JSON.stringify([{ description: 'Pose', qty: 2, unit_price_centimes: 10000, vat_rate_bp: 2000 }]);

beforeAll(async () => {
  t = await createTestDb();
  L = await seedInvoicing(t, 'Atelier Q');
});
afterAll(async () => {
  await t.db.close();
});

const draft = async () =>
  (await t.asUser(L.as('owner'), (q) => q<{ id: string }>('SELECT app.create_quote($1, $2::jsonb)::text AS id', [L.p.customer, LINES])))[0]!.id;
const fails = async (sql: string, params: unknown[]): Promise<string> => {
  try {
    await t.asAdmin((q) => q(sql, params));
    return 'ok';
  } catch (e) {
    return (e as { message: string }).message;
  }
};

describe('0049 quotes check', () => {
  it('cancelled without a number is allowed; a draft with a number or a sent quote without one still is not', async () => {
    const q = await draft();
    await t.asUser(L.as('owner'), (x) => x('SELECT app.cancel_quote($1)', [q]));
    const row = await t.asAdmin((x) => x<{ s: string; n: number | null }>('SELECT status::text AS s, number AS n FROM quotes WHERE id = $1', [q]));
    expect(row[0]).toEqual({ s: 'cancelled', n: null });
    const d = await draft();
    expect(await fails(`UPDATE quotes SET status = 'sent' WHERE id = $1`, [d])).toMatch(/quotes_status_number_check/);
    expect(await fails(`UPDATE quotes SET number = 999, year = 2026, quote_date = '2026-01-01' WHERE id = $1`, [d])).toMatch(/quotes_status_number_check/);
  });

  it('confirm_quote on a draft gives an order whose totals equal the quote; cancel_quote needs sales.manage', async () => {
    const q = await draft();
    const order = (await t.asUser(L.as('ventes'), (x) => x<{ id: string }>('SELECT app.confirm_quote($1)::text AS id', [q])))[0]!.id;
    const both = await t.asAdmin((x) =>
      x<{ a: string; b: string }>(
        'SELECT (SELECT ttc_centimes::text FROM quotes WHERE id = $1) AS a, (SELECT ttc_centimes::text FROM sales_orders WHERE id = $2) AS b',
        [q, order],
      ),
    );
    expect(both[0]!.a).toBe(both[0]!.b);
    const d = await draft();
    await expect(t.asUser(L.as('worker'), (x) => x('SELECT app.cancel_quote($1)', [d]))).rejects.toThrow(/forbidden_role/);
  });
});

describe('0051 quote transitions (any role, direct UPDATE included)', () => {
  const as = (id: string, from: string) => t.asUser(L.as('owner'), (x) => x(from, [id]));
  it('accepted or refused -> cancelled or sent: invalid_transition even as the admin connection; back to draft stays refused (immutable_row, 0028)', async () => {
    const acc = await draft();
    await as(acc, 'SELECT app.confirm_quote($1)');
    const ref = await draft();
    await as(ref, 'SELECT app.send_quote($1)');
    await as(ref, 'SELECT app.refuse_quote($1)');
    for (const id of [acc, ref]) {
      expect(await fails(`UPDATE quotes SET status = 'cancelled', cancelled_at = now(), cancelled_by = $2 WHERE id = $1`, [id, L.co.userIds.owner])).toMatch(/invalid_transition/);
      expect(await fails(`UPDATE quotes SET status = 'sent' WHERE id = $1`, [id])).toMatch(/invalid_transition/);
    }
    const snt = await draft();
    await as(snt, 'SELECT app.send_quote($1)');
    expect(await fails(`UPDATE quotes SET status = 'draft' WHERE id = $1`, [snt])).toMatch(/immutable_row|invalid_transition/);
    const cnl = await draft();
    await as(cnl, 'SELECT app.cancel_quote($1)');
    expect(await fails(`UPDATE quotes SET status = 'draft' WHERE id = $1`, [cnl])).toMatch(/immutable_row|invalid_transition/);
    const role = await t.asAdmin((x) => x<{ r: string }>('SELECT current_user AS r'));
    expect(role[0]!.r).not.toBe('app_user');
  });
});
