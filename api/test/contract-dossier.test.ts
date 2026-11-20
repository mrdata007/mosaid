// 0185 contracts.dossier through the API: the strict output schema holds for an owner (costs filled) and
// for ventes (costs null: no costs.view); a role without contracts.view -> 403 forbidden_role; another
// company's contract -> 404 not_found. The figures to the centime are db/test/contract-dossier.test.ts.
// Made-up test values only.
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { seedCompany, type Role, type SeededCompany } from '../../db/src/seed.js';
import { createTestDb, type TestDb } from '../../db/src/testing.js';
import { createContract, seedContractsCo, type ContractsCo } from '../../db/test/fixtures/contracts.js';
import type { DbPool } from '../src/db.js';
import type { Session, SessionResolver } from '../src/executor.js';
import { buildServer } from '../src/server.js';
import { bearer, poolFor, testConfig } from './helpers.js';

let t: TestDb;
let c: ContractsCo;
let A: SeededCompany;
let B: SeededCompany;
let pool: DbPool;
let app: ReturnType<typeof buildServer>;
let K = '';

const contexts = new Map<string, Omit<Session, 'pinVerifiedAt'>>();
const sessions: SessionResolver = async (_c, token) => {
  const x = contexts.get(token);
  return x ? { ...x, pinVerifiedAt: new Date() } : null;
};
const tok = (co: SeededCompany, role: Role) => {
  const k = `${co.companyId}.${role}`;
  contexts.set(k, { userId: co.userIds[role], companyId: co.companyId, deviceId: co.deviceId, isShop: false });
  return k;
};
type Body = { data?: Record<string, unknown> & { costs: Record<string, unknown> | null }; code?: string };
async function dossier(token: string, contractId = K): Promise<{ status: number; body: Body }> {
  const res = await app.inject({ method: 'POST', url: '/v1/op/contracts.dossier', headers: bearer(token), payload: { contractId } });
  return { status: res.statusCode, body: res.json() as Body };
}

beforeAll(async () => {
  t = await createTestDb();
  c = await seedContractsCo(t, 'Dossier API A');
  A = c.co;
  B = await seedCompany(t, 'Dossier API B');
  K = await createContract(t, c, { number: 'M-API-1' });
  pool = poolFor(t, 4);
  app = buildServer({ db: pool, config: testConfig(), sessions });
  await app.ready();
});

afterAll(async () => {
  await app.close();
  await pool.end();
  await t.db.close();
});

describe('contracts.dossier', () => {
  it('owner: amounts from the server, costs filled (0 so far), no event before the works start', async () => {
    const r = await dossier(tok(A, 'owner'));
    expect(r.status).toBe(200);
    const d = r.body.data!;
    expect(d.contract).toMatchObject({ id: K, number: 'M-API-1', clientKind: 'public', plannedEndOn: null, daysLate: 0 });
    expect(d.amount).toMatchObject({ initialTtcCentimes: 34_800_000, avenantsTtcCentimes: 0, currentTtcCentimes: 34_800_000 });
    expect(d.billing).toEqual({
      billedHtCentimes: 0,
      billedTtcCentimes: 0,
      billedBp: 0,
      draftTtcCentimes: 0,
      paidCentimes: 0,
      outstandingCentimes: 0,
      invoiceCount: 0,
      attachementCount: 0,
      workDoneHtCentimes: null,
      workDoneRevisionHtCentimes: null,
      workNotBilledHtCentimes: null,
      billedAheadHtCentimes: null,
    });
    expect(d.costs).toMatchObject({ totalCentimes: 0, marginBase: 'billed', marginBaseHtCentimes: 0, marginTodayCentimes: 0, marginTodayBp: null, contractHtCentimes: 29_000_000, plannedCostCentimes: null, expectedMarginCentimes: null });
  });

  it('ventes (no costs.view): costs null, the rest the same', async () => {
    const r = await dossier(tok(A, 'ventes'));
    expect(r.status).toBe(200);
    expect(r.body.data!.costs).toBeNull();
    expect(r.body.data!.amount).toMatchObject({ currentTtcCentimes: 34_800_000 });
  });

  it('no contracts.view -> 403 forbidden_role; another company -> 404 not_found; unknown id -> 404', async () => {
    expect(await dossier(tok(A, 'worker'))).toEqual({ status: 403, body: { code: 'forbidden_role' } });
    expect(await dossier(tok(B, 'owner'))).toEqual({ status: 404, body: { code: 'not_found' } });
    expect(await dossier(tok(A, 'owner'), randomUUID())).toEqual({ status: 404, body: { code: 'not_found' } });
  });
});
