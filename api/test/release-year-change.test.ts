import { randomUUID } from 'node:crypto';
import { expect, it } from 'vitest';
import { createTestDb } from '../../db/src/testing.js';
import { seedInvoicing } from '../../db/test/fixtures/invoicing.js';
import { authApp, ownerPhone } from './auth-helpers.js';
import { bearer, poolFor } from './helpers.js';

it('a December company issues both sides of New Year, reports each VAT month and flags a missing January payroll rate', async () => {
  const t = await createTestDb();
  const pool = poolFor(t);
  const { app } = await authApp(pool);
  // The business date and the default for a newly inserted company follow the fixture calendar.
  // Authentication and its PIN/session expiry keep their own unshifted clock.
  const setDay = (day: '2026-12-31' | '2027-01-01') => t.db.exec(
    `CREATE OR REPLACE FUNCTION app.today() RETURNS date LANGUAGE sql STABLE AS $$ SELECT DATE '${day}' $$`);
  try {
    await setDay('2026-12-31');
    await t.db.exec("ALTER TABLE companies ALTER COLUMN created_at SET DEFAULT (app.today()::timestamp AT TIME ZONE 'Africa/Casablanca')");
    const c = await seedInvoicing(t, 'R4 Décembre');
    expect(await t.db.query("SELECT app._casablanca_day(created_at)::text AS day FROM companies WHERE id=$1", [c.co.companyId]))
      .toEqual([{ day: '2026-12-31' }]);
    const signIn = async (role: 'owner' | 'checker' | 'rh') => (await ownerPhone(t, app, c.co.companyId, c.co.userIds[role], '482913')).token!;
    const owner = await signIn('owner'), checker = await signIn('checker'), rh = await signIn('rh');
    const request = (name: string, token: string, payload: object) =>
      app.inject({ method: 'POST', url: '/v1/op/' + name, headers: bearer(token), payload });
    async function op<T>(name: string, token: string, payload: object): Promise<T> {
      const res = await request(name, token, payload);
      expect(res.statusCode, name + ': ' + res.body).toBe(200);
      return res.json().data as T;
    }
    async function issue(price: number, year: number, number: number) {
      // No invoice date supplied. The real default must follow the new business day.
      const { id } = await op<{ id: string }>('invoices.create', owner, { clientEventId: randomUUID(), customerId: c.p.customer,
        lines: [{ description: 'Pose R4', qty: 1, unitPriceCentimes: price, vatRateBp: 2000 }] });
      const { checkId } = await op<{ checkId: string }>('invoices.request_check', owner, { invoiceId: id });
      await op('checks.decide', checker, { checkId, approve: true });
      expect(await op('invoices.post', owner, { invoiceId: id })).toEqual({ number });
      expect(await op('invoices.get', owner, { invoiceId: id })).toMatchObject({ year, number,
        invoiceDate: year === 2026 ? '2026-12-31' : '2027-01-01', status: 'posted' });
    }
    await issue(12000, 2026, 1);
    await issue(24000, 2026, 2);
    await setDay('2027-01-01');
    await issue(36000, 2027, 1);
    await issue(48000, 2027, 2);
    for (const [year, month, ht, vat] of [[2026, 12, 30000, 6000], [2027, 1, 70000, 14000]]) {
      const report = await op<{ lines: object[] }>('vat.summary', owner, { year, month });
      expect(report.lines).toEqual([{ side: 'collected', source: 'invoice', vatRateBp: 2000, baseHtCentimes: ht, vatCentimes: vat }]);
    }
    // Keep the missing-rate case reproducible even after the real 2027 schedule is published.
    // The legal tables are append-only in service. Build this omission solely in this new test DB.
    await t.asAdmin(async q => {
      await q("SET LOCAL session_replication_role = replica");
      await q("DELETE FROM legal_parameter_signoffs WHERE code = 'payroll.smig' AND valid_from >= DATE '2027-01-01'");
      await q("DELETE FROM legal_parameters WHERE code = 'payroll.smig' AND valid_from >= DATE '2027-01-01'");
    });
    await op('company.set_payroll_enabled', owner, { on: true });
    const run = await op<{ id: string }>('payroll.run_open', rh, { clientEventId: randomUUID(), year: 2027, month: 1 });
    const refused = await request('payroll.run_compute', rh, { runId: run.id });
    expect([refused.statusCode, refused.json().code]).toEqual([409, 'parameter_missing']);
  } finally {
    await app.close();
    await pool.end();
    await t.db.close();
  }
}, 180_000);
