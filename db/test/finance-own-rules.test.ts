// 1639: the owner's own rules ("warn me above X DH"): strictly above, the four kinds, never twice, off when empty, owner only,
// one company never sees or feeds another. Test values only.
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { Role } from '../src/seed.js';
import { createTestDb, type TestDb, type UserCtx } from '../src/testing.js';
import { seedInvoicing, type InvoicingCo } from './fixtures/invoicing.js';

interface Alert { id: string; rule: string; severity: string; amountCentimes: number | null; metrics: Record<string, unknown>; supplierName: string | null }

let t: TestDb;
let A: InvoicingCo;
let B: InvoicingCo;
let tillA: string;

const val = async <T>(c: UserCtx, sql: string, params: unknown[] = []): Promise<T> => (await t.asUser(c, (q) => q<{ v: T }>(sql, params)))[0]!.v;
const save = (c: UserCtx, rule: string, limit: number | null) => val(c, `SELECT app.finance_own_rule_save($1, $2::bigint, 'test')::text AS v`, [rule, limit]);
const rules = (c: UserCtx) => val<{ rule: string; limitCentimes: number | null }[]>(c, `SELECT app.finance_own_rules('test') AS v`);
const night = (c: InvoicingCo, plus = 0) =>
  t.asAdmin(async (q) => {
    const [d] = await q<{ v: string }>(`SELECT (app._casablanca_day(now()) + $1::int)::text AS v`, [plus]);
    await q('SET LOCAL ROLE app_auth');
    return (await q<{ v: { status: string } }>(`SELECT finance.run_alerts($1, $2::date) AS v`, [c.co.companyId, d!.v]))[0]!.v;
  });
const alerts = async (c: UserCtx, rule: string) =>
  (await val<{ rows: Alert[] }>(c, `SELECT app.finance_alerts_list('test', $1, NULL, 50, 0) AS v`, [rule])).rows;

async function company(name: string): Promise<[InvoicingCo, string]> {
  const c = await seedInvoicing(t, name);
  await t.asAdmin(async (q) => {
    await q(`INSERT INTO app.test_companies (company_id, origin) VALUES ($1, 'seed')`, [c.co.companyId]);
    await q(`SELECT app.admin_set_finance_rollout($1, true, false, 'own rules test')`, [c.co.companyId]);
  });
  await val(c.as('owner'), `SELECT app.set_company_finance_agent(true, '2026-11-27', 'test', false)::text AS v`);
  await t.asAdmin((q) => q(`UPDATE finance_agent_settings SET enabled_at = now() - interval '2 days' WHERE company_id = $1`, [c.co.companyId]));
  const till = await val<string>(c.as('owner'), `SELECT app.create_cash_register_once($1, 'Caisse Atelier')::text AS v`, [randomUUID()]);
  await val(c.as('owner'), `SELECT app.post_cash_movement_once($1, $2, 'opening', 2000000, app.today(), NULL, NULL)::text AS v`, [randomUUID(), till]);
  return [c, till];
}
async function expense(c: InvoicingCo, total: number): Promise<void> {
  const id = await val<string>(c.as('owner'), `SELECT app.propose_expense($1, 'test/t.jpg', NULL, jsonb_build_object('total_centimes', $2::int, 'vat_centimes', 0, 'expense_date', app.today()::text))::text AS v`, [randomUUID(), total]);
  await val(c.as('owner'), `SELECT app.confirm_expense($1, '{"paid_from":"bank"}'::jsonb)::text AS v`, [id]);
}
async function bill(c: InvoicingCo, total: number, ref: string): Promise<void> {
  const id = await val<string>(c.as('owner'), `SELECT app.propose_supplier_invoice($1, 'scan/f.jpg', NULL, $2::jsonb, $3::jsonb, 'invoice')::text AS v`, [
    randomUUID(),
    JSON.stringify({ supplier_id: c.p.supplier, supplier_ref: ref, invoice_date: '2026-10-05', total_centimes: total, vat_centimes: 0 }),
    JSON.stringify([{ description: `Bois ${ref}`, line_total_centimes: total, vat_centimes: 0, vat_rate_bp: 0 }]),
  ]);
  await val(c.as('owner'), 'SELECT app.confirm_supplier_invoice($1)::text AS v', [id]);
}
const pay = (c: InvoicingCo, amount: number) =>
  val<string>(c.as('owner'), `SELECT app.record_supplier_payment_once($1, $2, 'transfer', $3, app.today(), '{}'::jsonb, NULL, '[]'::jsonb)::text AS v`, [randomUUID(), c.p.supplier, amount]);

beforeAll(async () => {
  t = await createTestDb();
  [A, tillA] = await company('Atelier REG-A');
  [B] = await company('Atelier REG-B');
}, 120_000);
afterAll(async () => {
  await t.db.close();
});

describe('the owner sets the limits', () => {
  it('starts with none; saves, changes, repeats and clears one; keeps a trace', async () => {
    const o = A.as('owner');
    expect(await rules(o)).toEqual(['B1_bill', 'B2_expense', 'B3_payment', 'B4_till'].map((rule) => ({ rule, limitCentimes: null })));
    await save(o, 'B2_expense', 100_000);
    await save(o, 'B2_expense', 50_000);
    await save(o, 'B2_expense', 50_000);
    expect((await rules(o)).find((r) => r.rule === 'B2_expense')).toEqual({ rule: 'B2_expense', limitCentimes: 50_000 });
    await save(o, 'B2_expense', null);
    await save(o, 'B2_expense', null);
    expect((await rules(o)).every((r) => r.limitCentimes === null)).toBe(true);
    const log = await t.asAdmin((q) => q<{ action: string; limit: string | null }>(
      `SELECT action, coalesce(new_row, old_row) ->> 'limit_centimes' AS limit FROM audit_log WHERE company_id = $1 AND table_name = 'finance_own_rules' ORDER BY id`, [A.co.companyId]));
    expect(log).toEqual([{ action: 'insert', limit: '100000' }, { action: 'update', limit: '50000' }, { action: 'delete', limit: '50000' }]);
  });

  it('refuses a wrong rule or amount, anybody but the owner, a server without the warnings, and the table itself', async () => {
    const o = A.as('owner');
    for (const [rule, limit] of [['A2_bill', 5000], ['x', 5000], ['B1_bill', 99], ['B1_bill', 0], ['B1_bill', -5000], ['B1_bill', 1_000_000_000_001]] as const)
      await expect(save(o, rule, limit), `${rule} ${limit}`).rejects.toThrow('invalid_input');
    for (const who of ['admin', 'ventes', 'achats', 'worker'] as Role[]) {
      await expect(rules(A.as(who)), who).rejects.toThrow();
      await expect(save(A.as(who), 'B1_bill', 5000), who).rejects.toThrow();
    }
    await expect(val(o, `SELECT app.finance_own_rules('off') AS v`)).rejects.toThrow('finance_agent_off');
    await expect(val(o, `SELECT app.finance_own_rule_save('B1_bill', 5000, 'off')::text AS v`)).rejects.toThrow('finance_agent_off');
    await expect(val(o, 'SELECT count(*)::int AS v FROM finance_own_rules')).rejects.toThrow('permission denied');
  });
});

describe('the night warns', () => {
  it('says nothing without a limit', async () => {
    await expense(B, 900_000);
    await bill(B, 900_000, 'B-1');
    await pay(B, 900_000);
    expect(await night(B)).toMatchObject({ status: 'ok' });
    for (const r of ['B1_bill', 'B2_expense', 'B3_payment', 'B4_till']) expect(await alerts(B.as('owner'), r), r).toEqual([]);
  });

  it('finds the bill, expense, payment and cash box strictly above, once, and only in its own company', async () => {
    const o = A.as('owner');
    await save(o, 'B1_bill', 1_000_000);
    await save(o, 'B2_expense', 50_000);
    await save(o, 'B3_payment', 300_000);
    await save(o, 'B4_till', 1_999_999);
    await bill(A, 1_000_000, 'A-1');
    await bill(A, 1_000_001, 'A-2');
    await expense(A, 50_000);
    await expense(A, 50_001);
    await pay(A, 300_000);
    await pay(A, 300_001);
    expect(await night(A)).toMatchObject({ status: 'ok' });

    const one = async (rule: string) => {
      const rows = await alerts(o, rule);
      expect(rows, rule).toHaveLength(1);
      return rows[0]!;
    };
    expect(await one('B1_bill')).toMatchObject({ amountCentimes: 1_000_001, metrics: { limitCentimes: 1_000_000, docRef: 'A-2' }, severity: 'warning' });
    expect((await one('B1_bill')).supplierName).toBeTruthy();
    expect(await one('B2_expense')).toMatchObject({ amountCentimes: 50_001, metrics: { limitCentimes: 50_000 } });
    expect(await one('B3_payment')).toMatchObject({ amountCentimes: 300_001, metrics: { limitCentimes: 300_000 } });
    expect(await one('B4_till')).toMatchObject({ amountCentimes: 2_000_000, metrics: { limitCentimes: 1_999_999, registerName: 'Caisse Atelier' } });

    // the same night again adds nothing; the next one does not repeat the cash box within the month, even with more in it
    await night(A);
    await val(o, 'SELECT app.count_cash($1, 2005000)::text AS v', [tillA]);
    const sameMonth = await t.asAdmin((q) => q<{ v: boolean }>(`SELECT to_char(app._casablanca_day(now()) + 1, 'MM') = to_char(app._casablanca_day(now()), 'MM') AS v`));
    await night(A, 1);
    for (const r of ['B1_bill', 'B2_expense', 'B3_payment']) await one(r);
    expect(await alerts(o, 'B4_till')).toHaveLength(sameMonth[0]!.v ? 1 : 2);
    for (const r of ['B1_bill', 'B2_expense', 'B3_payment', 'B4_till']) expect(await alerts(B.as('owner'), r), r).toEqual([]);
  });

  it('each person sees only what their rights already show', async () => {
    expect(await alerts(A.as('achats'), 'B1_bill').catch(() => [])).toHaveLength(
      Number((await t.asAdmin((q) => q<{ v: number }>(`SELECT count(*)::int AS v FROM role_permissions WHERE company_id = $1 AND role_id = $2 AND permission_code = 'purchases.view'`, [A.co.companyId, A.co.roleIds.achats])))[0]!.v),
    );
    for (const r of ['B1_bill', 'B2_expense', 'B3_payment', 'B4_till']) expect(await alerts(A.as('worker'), r).catch(() => []), r).toEqual([]);
  });

  it('a cleared rule stops, the past warnings stay', async () => {
    const o = A.as('owner');
    await save(o, 'B2_expense', null);
    await expense(A, 800_000);
    await night(A);
    expect(await alerts(o, 'B2_expense')).toHaveLength(1);
  });
});
