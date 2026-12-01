// W4-9: Owner transfer + single-owner membership rule through Fastify HTTP + real DB + step-up PIN window.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { seedCompany, type Role, type SeededCompany } from '../../db/src/seed.js';
import { createTestDb, type TestDb } from '../../db/src/testing.js';
import type { DbPool } from '../src/db.js';
import type { Session, SessionResolver } from '../src/executor.js';
import { buildServer } from '../src/server.js';
import { bearer, poolFor, testConfig } from './helpers.js';

let t: TestDb;
let A: SeededCompany;
let pool: DbPool;
let app: ReturnType<typeof buildServer>;

const contexts = new Map<string, { ctx: Omit<Session, 'pinVerifiedAt'>; ageMinutes: number }>();
const sessions: SessionResolver = async (_c, token) => {
  const c = contexts.get(token);
  if (!c) return null;
  return { ...c.ctx, pinVerifiedAt: new Date(Date.now() - c.ageMinutes * 60_000) };
};

const tok = (role: Role, ageMinutes = 0): string => {
  const k = `${A.companyId}.${role}.${ageMinutes}`;
  contexts.set(k, { ctx: { userId: A.userIds[role], companyId: A.companyId, deviceId: A.deviceId, isShop: false }, ageMinutes });
  return k;
};

async function call(name: string, token: string, payload: object = {}) {
  const res = await app.inject({ method: 'POST', url: `/v1/op/${name}`, headers: bearer(token), payload });
  return { status: res.statusCode, body: res.json() as { data?: unknown; code?: string } };
}

beforeAll(async () => {
  t = await createTestDb();
  A = await seedCompany(t, 'API Owner Transfer Co');
  pool = poolFor(t, 2);
  app = buildServer({ db: pool, config: testConfig(), sessions });
  await app.ready();
}, 120_000);

afterAll(async () => {
  await app?.close();
  await pool?.end();
  await t?.db.close();
});

describe('API owner transfer + single-owner rule', () => {
  it('blocks assigning owner role via people.set_role and enforces 5-min step-up PIN on transfer ops', async () => {
    const r = await call('people.set_role', tok('owner', 0), { userId: A.userIds.office, roleId: A.roleIds.owner });
    expect(r.status).toBe(409);
    expect(r.body.code).toBe('owner_role_not_assignable');

    // 6-minute-old PIN fails ACCOUNT_STEP_UP_OPS (5-min window)
    const staleReq = await call('company.owner_transfer_request', tok('owner', 6), {
      toUserId: A.userIds.office,
      demoteRoleId: A.roleIds.office,
    });
    expect(staleReq.status).toBe(401);
    expect(staleReq.body.code).toBe('pin_required');

    // Non-owner cannot request even with fresh PIN
    const nonOwnerReq = await call('company.owner_transfer_request', tok('admin', 0), {
      toUserId: A.userIds.office,
      demoteRoleId: A.roleIds.admin,
    });
    expect(nonOwnerReq.status).toBe(403);
    expect(nonOwnerReq.body.code).toBe('forbidden_role');
  });

  it('concurrent transfer requests allow only one pending, protects nominee, confirms with PIN, reverses only by new owner', async () => {
    // Concurrent API requests from owner
    const [r1, r2] = await Promise.all([
      call('company.owner_transfer_request', tok('owner', 0), { toUserId: A.userIds.office, demoteRoleId: A.roleIds.office }),
      call('company.owner_transfer_request', tok('owner', 0), { toUserId: A.userIds.admin, demoteRoleId: A.roleIds.office }),
    ]);
    const okReq = [r1, r2].find((x) => x.status === 200);
    const conflictReq = [r1, r2].find((x) => x.status !== 200);
    expect(okReq).toBeDefined();
    expect(conflictReq?.status).toBe(409);
    expect(conflictReq?.body.code).toBe('owner_transfer_pending');

    const transferId = (okReq!.body.data as { id: string }).id;
    const nomineeId = r1.status === 200 ? A.userIds.office : A.userIds.admin;
    const nomineeRole: Role = r1.status === 200 ? 'office' : 'admin';
    const otherRole: Role = r1.status === 200 ? 'admin' : 'office';

    // Admin with users.manage cannot tamper with pending nominee
    const resetRes = await call('people.reset_pin', tok('admin', 0), { userId: nomineeId, deviceId: A.deviceId });
    expect(resetRes.status).toBe(403);
    expect(resetRes.body.code).toBe('forbidden_role');

    const roleRes = await call('people.set_role', tok('admin', 0), { userId: nomineeId, roleId: A.roleIds.worker });
    expect(roleRes.status).toBe(403);
    expect(roleRes.body.code).toBe('forbidden_role');

    // Wrong member cannot confirm
    const wrongConfirm = await call('company.owner_transfer_confirm', tok(otherRole, 0), { transferId });
    expect(wrongConfirm.status).toBe(403);
    expect(wrongConfirm.body.code).toBe('forbidden_role');

    // Nominee with stale PIN gets 401 pin_required
    const staleConfirm = await call('company.owner_transfer_confirm', tok(nomineeRole, 6), { transferId });
    expect(staleConfirm.status).toBe(401);
    expect(staleConfirm.body.code).toBe('pin_required');

    // Nominee confirms with fresh PIN
    const confirm = await call('company.owner_transfer_confirm', tok(nomineeRole, 0), { transferId });
    expect(confirm.status).toBe(200);

    const oldOwnerMe = await call('me.company', tok('owner', 0));
    const newOwnerMe = await call('me.company', tok(nomineeRole, 0));
    expect((oldOwnerMe.body.data as { isOwner: boolean }).isOwner).toBe(false);
    expect((newOwnerMe.body.data as { isOwner: boolean }).isOwner).toBe(true);

    // Old owner cannot initiate a reversal (reversible only by new owner)
    const oldReverse = await call('company.owner_transfer_request', tok('owner', 0), {
      toUserId: A.userIds.owner,
      demoteRoleId: A.roleIds.office,
    });
    expect(oldReverse.status).toBe(403);
    expect(oldReverse.body.code).toBe('forbidden_role');

    // Notices recorded for the other admins / demoted previous owner
    const notices = await call('notices.mine', tok('owner', 0));
    expect((notices.body.data as Array<{ kind: string }>).some((n) => n.kind === 'owner_transferred')).toBe(true);

    // New owner reverses ownership back to original owner
    const revReq = await call('company.owner_transfer_request', tok(nomineeRole, 0), {
      toUserId: A.userIds.owner,
      demoteRoleId: A.roleIds[nomineeRole],
    });
    expect(revReq.status).toBe(200);
    const revId = (revReq.body.data as { id: string }).id;
    const revConfirm = await call('company.owner_transfer_confirm', tok('owner', 0), { transferId: revId });
    expect(revConfirm.status).toBe(200);
    expect(((await call('me.company', tok('owner', 0))).body.data as { isOwner: boolean }).isOwner).toBe(true);
  });

  it('owner can cancel pending transfer with fresh PIN (stale PIN refused)', async () => {
    const reqRes = await call('company.owner_transfer_request', tok('owner', 0), {
      toUserId: A.userIds.office,
      demoteRoleId: A.roleIds.office,
    });
    expect(reqRes.status).toBe(200);
    const transferId = (reqRes.body.data as { id: string }).id;

    const staleCancel = await call('company.owner_transfer_cancel', tok('owner', 6), { transferId });
    expect(staleCancel.status).toBe(401);
    expect(staleCancel.body.code).toBe('pin_required');

    const okCancel = await call('company.owner_transfer_cancel', tok('owner', 0), { transferId });
    expect(okCancel.status).toBe(200);
    const afterGet = await call('company.owner_transfer_get', tok('office', 0));
    expect(afterGet.status).toBe(200);
    expect(afterGet.body.data).toBeNull();
  });
});
