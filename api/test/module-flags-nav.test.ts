// The staff's per-company module switches (migration 1494) reach the customer app through me.permissions:
// the web shows only the codes me.permissions returns, so an OFF module's menus and tiles disappear. Default: no
// row, every module ON, nothing changes. Only this company is affected. Data stays (off hides, never deletes).
// Server-side enforcement of the ops of an OFF module is NOT part of this slice (see the PR notes).
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { Role } from '../../db/src/seed.js';
import { createTestDb, type TestDb } from '../../db/src/testing.js';
import { seedInvoicing, type InvoicingCo } from '../../db/test/fixtures/invoicing.js';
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

  it('on again: everything comes back exactly as it was; UBL and Multi-dépôts hide no menu (stored only)', async () => {
    const full = await perms(tok(Z, 'owner'));
    for (const m of ['btp', 'marches', 'paie']) await setModule(C.co.companyId, m, true);
    await setModule(C.co.companyId, 'ubl', false);
    expect(await perms(tok(C, 'owner'))).toEqual(full);
  });
});
