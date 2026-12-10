// The staff's per-company module switches (migration 1494) reach the customer app through me.permissions:
// the web shows only the codes me.permissions returns, so an OFF module's menus and tiles disappear. Default: no
// row, every module ON, nothing changes. Only this company is affected. Data stays (off hides, never deletes).
// Server-side enforcement of the ops of an OFF module is NOT part of this slice (see the PR notes).
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { Role } from '../../db/src/seed.js';
import { createTestDb, type TestDb } from '../../db/src/testing.js';
import { approveInvoiceText, createInvoice, seedInvoicing, serviceLine, type InvoicingCo } from '../../db/test/fixtures/invoicing.js';
import type { DbPool } from '../src/db.js';
import type { Session, SessionResolver } from '../src/executor.js';
import { buildServer } from '../src/server.js';
import { bearer, poolFor, testConfig } from './helpers.js';

let t: TestDb;
let C: InvoicingCo;
let Z: InvoicingCo;
let pool: DbPool;
let app: ReturnType<typeof buildServer>;

const contexts = new Map<string, Omit<Session, 'pinVerifiedAt'>>();
const sessions: SessionResolver = async (_c, token) => {
  const s = contexts.get(token);
  return s ? { ...s, pinVerifiedAt: new Date() } : null;
};
const tok = (c: InvoicingCo, role: Role) => {
  const k = `${c.co.companyId}.${role}`;
  contexts.set(k, { userId: c.co.userIds[role], companyId: c.co.companyId, deviceId: c.co.deviceId, isShop: false });
  return k;
};
async function perms(token: string): Promise<string[]> {
  const res = await app.inject({ method: 'POST', url: '/v1/op/me.permissions', headers: bearer(token), payload: {} });
  expect(res.statusCode).toBe(200);
  return (res.json() as { data: string[] }).data;
}
async function company(token: string): Promise<{ ublEnabled?: boolean }> {
  const res = await app.inject({ method: 'POST', url: '/v1/op/me.company', headers: bearer(token), payload: {} });
  expect(res.statusCode).toBe(200);
  return (res.json() as { data: { ublEnabled?: boolean } }).data;
}
async function postInvoice(c: InvoicingCo): Promise<string> {
  const id = await createInvoice(t, c.as('owner'), c.p.customer, [serviceLine(10000)]);
  await approveInvoiceText(t, c, id);
  await t.asUser(c.as('owner'), (q) => q('SELECT app.post_invoice($1)', [id]));
  return id;
}
const setModule = (company: string, module: string, enabled: boolean) =>
  t.db.query('INSERT INTO public.company_modules (company_id, module, enabled) VALUES ($1, $2, $3) ON CONFLICT (company_id, module) DO UPDATE SET enabled = EXCLUDED.enabled', [company, module, enabled]);

beforeAll(async () => {
  t = await createTestDb();
  C = await seedInvoicing(t, 'Atelier Modules Web');
  Z = await seedInvoicing(t, 'Autre Atelier Web');
  pool = poolFor(t, 4);
  app = buildServer({ db: pool, config: testConfig(), sessions });
  await app.ready();
});
afterAll(async () => {
  await app.close();
  await pool.end();
  await t.db.close();
});

describe('me.permissions and the module switches', () => {
  it('default: no row, nothing hidden', async () => {
    const owner = await perms(tok(C, 'owner'));
    expect(owner).toEqual(expect.arrayContaining(['sites.view', 'tenders.view', 'payroll.view']));
  });

  it('BTP off hides the chantiers codes; Marchés off hides tenders and contracts; Paie off hides payroll; this company only', async () => {
    const before = await perms(tok(C, 'owner'));
    const other = await perms(tok(Z, 'owner'));
    await setModule(C.co.companyId, 'btp', false);
    const afterBtp = await perms(tok(C, 'owner'));
    expect(afterBtp).toEqual(before.filter((c) => !['sites.view', 'sites.view_all', 'sites.manage', 'site_requests.draft', 'attendance.draft', 'attendance.approve'].includes(c)));
    expect(afterBtp).toContain('tenders.view');
    await setModule(C.co.companyId, 'marches', false);
    await setModule(C.co.companyId, 'paie', false);
    const afterAll = await perms(tok(C, 'owner'));
    expect(afterAll.filter((c) => /^(tenders|contracts|payroll)\./.test(c) || /^(sites|attendance)\./.test(c))).toEqual([]);
    expect(afterAll).toContain('sales.view');
    expect(await perms(tok(Z, 'owner'))).toEqual(other);
  });

  it('on again: everything comes back exactly as it was; UBL keeps sales.view in me.permissions but gates me.company.ublEnabled and GET /v1/invoices/:id/ubl', async () => {
    const full = await perms(tok(Z, 'owner'));
    for (const m of ['btp', 'marches', 'paie']) await setModule(C.co.companyId, m, true);
    const invC = await postInvoice(C);
    const invZ = await postInvoice(Z);

    // Default (no row): ublEnabled is true and GET /v1/invoices/:id/ubl returns 200 application/xml
    expect((await company(tok(C, 'owner'))).ublEnabled).toBe(true);
    const okBefore = await app.inject({ method: 'GET', url: `/v1/invoices/${invC}/ubl`, headers: bearer(tok(C, 'owner')) });
    expect(okBefore.statusCode, okBefore.body).toBe(200);
    expect(okBefore.headers['content-type']).toMatch(/^application\/xml/);

    // Disable ubl for C: me.permissions still keeps sales.view, me.company says ublEnabled: false,
    // and GET /v1/invoices/:id/ubl returns 403 { code: 'module_disabled' } (Z stays untouched)
    await setModule(C.co.companyId, 'ubl', false);
    expect(await perms(tok(C, 'owner'))).toEqual(full);
    expect((await company(tok(C, 'owner'))).ublEnabled).toBe(false);
    expect((await company(tok(Z, 'owner'))).ublEnabled).toBe(true);

    const blockedC = await app.inject({ method: 'GET', url: `/v1/invoices/${invC}/ubl`, headers: bearer(tok(C, 'owner')) });
    expect(blockedC.statusCode).toBe(403);
    expect(blockedC.json()).toEqual({ code: 'module_disabled' });

    const okZ = await app.inject({ method: 'GET', url: `/v1/invoices/${invZ}/ubl`, headers: bearer(tok(Z, 'owner')) });
    expect(okZ.statusCode, okZ.body).toBe(200);
    expect(okZ.headers['content-type']).toMatch(/^application\/xml/);

    // Re-enable ubl for C: me.company says ublEnabled: true and UBL export returns 200 application/xml again
    await setModule(C.co.companyId, 'ubl', true);
    expect((await company(tok(C, 'owner'))).ublEnabled).toBe(true);
    const okAfter = await app.inject({ method: 'GET', url: `/v1/invoices/${invC}/ubl`, headers: bearer(tok(C, 'owner')) });
    expect(okAfter.statusCode, okAfter.body).toBe(200);
    expect(okAfter.headers['content-type']).toMatch(/^application\/xml/);
  });
});
