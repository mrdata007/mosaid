// W4-9: Owner transfer + single-owner membership rule through Fastify HTTP + real DB + step-up PIN window.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { seedCompany, type Role, type SeededCompany } from '../../db/src/seed.js';
import { createTestDb, type TestDb } from '../../db/src/testing.js';
import type { DbPool } from '../src/db.js';
import type { Session, SessionResolver } from '../src/executor.js';
import { buildServer } from '../src/server.js';
import { bearer, poolFor, testConfig, mirrorSessions } from './helpers.js';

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
  await t.asAdmin(async (q) => {
    for (const [idx, uid] of [A.userIds.owner, A.userIds.office, A.userIds.admin].entries()) {
      await q(
        `INSERT INTO auth.credentials (user_id, phone_e164, pin_hash, pin_salt, pin_set_at, email, email_verified_at)
         VALUES ($1, $2, 'scrypt$h', 's', now(), 'n-' || md5(random()::text) || '@example.test', now())
         ON CONFLICT (user_id) DO UPDATE SET email = coalesce(auth.credentials.email, EXCLUDED.email), email_verified_at = now(), pin_hash = 'scrypt$h', pin_salt = 's', pin_set_at = now()`,
        [uid, `+21269300000${idx + 1}`],
      );
    }
  });
  pool = poolFor(t, 2);
  app = buildServer({ db: pool, config: testConfig(), sessions: mirrorSessions(sessions) });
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

    // Notices recorded for the owner (tamper alarm on request) and previous owner (on transfer)
    const notices = await call('notices.mine', tok('owner', 0));
    const noticeKinds = (notices.body.data as Array<{ kind: string }>).map((n) => n.kind);
    expect(noticeKinds).toContain('owner_transfer_initiated');
    expect(noticeKinds).toContain('owner_transferred');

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

  it('refuses nominee without PIN (409 nominee_no_pin), recently reset PIN (409 nominee_pin_reset), and cross-company confirm (404)', async () => {
    // A.userIds.ventes has no credentials seeded
    const noPin = await call('company.owner_transfer_request', tok('owner', 0), {
      toUserId: A.userIds.ventes,
      demoteRoleId: A.roleIds.office,
    });
    expect(noPin.status).toBe(409);
    expect(noPin.body.code).toBe('nominee_no_pin');

    // Recently reset PIN by someone else -> 409 nominee_pin_reset (use dedicated company G since auth.events is append-only)
    const G = await seedCompany(t, 'API Pin Reset Co');
    await t.asAdmin((q) =>
      q(
        `INSERT INTO auth.credentials (user_id, phone_e164, pin_hash, pin_salt, pin_set_at, email, email_verified_at)
         VALUES ($1, '+212693000099', 'scrypt$h', 's', now(), 'n-' || md5(random()::text) || '@example.test', now())
         ON CONFLICT (user_id) DO UPDATE SET email = coalesce(auth.credentials.email, EXCLUDED.email), email_verified_at = now(), pin_hash = 'scrypt$h', pin_salt = 's', pin_set_at = now()`,
        [G.userIds.office],
      ),
    );
    await t.asAdmin((q) =>
      q(
        `INSERT INTO auth.events (company_id, user_id, kind, by_user_id, at)
         VALUES ($1, $2, 'pin_reset', $3, now())`,
        [G.companyId, G.userIds.office, G.userIds.owner],
      ),
    );
    const tokenGOwner = `${G.companyId}.owner.0`;
    contexts.set(tokenGOwner, { ctx: { userId: G.userIds.owner, companyId: G.companyId, deviceId: G.deviceId, isShop: false }, ageMinutes: 0 });
    const pinReset = await call('company.owner_transfer_request', tokenGOwner, {
      toUserId: G.userIds.office,
      demoteRoleId: G.roleIds.office,
    });
    expect(pinReset.status).toBe(409);
    expect(pinReset.body.code).toBe('nominee_pin_reset');

    // Cross-company confirm returns 404 not_found
    const B = await seedCompany(t, 'API Cross Company');
    const reqA = await call('company.owner_transfer_request', tok('owner', 0), {
      toUserId: A.userIds.office,
      demoteRoleId: A.roleIds.office,
    });
    expect(reqA.status).toBe(200);
    const tid = (reqA.body.data as { id: string }).id;

    const tokenB = `${B.companyId}.office.0`;
    contexts.set(tokenB, { ctx: { userId: B.userIds.office, companyId: B.companyId, deviceId: B.deviceId, isShop: false }, ageMinutes: 0 });
    const crossConfirm = await call('company.owner_transfer_confirm', tokenB, { transferId: tid });
    expect(crossConfirm.status).toBe(404);
    expect(crossConfirm.body.code).toBe('not_found');

    // Concurrent API confirm vs people.set_role / people.set_active / people.create keep 1 owner
    const [cRes, rRes] = await Promise.all([
      call('company.owner_transfer_confirm', tok('office', 0), { transferId: tid }),
      call('people.set_role', tok('owner', 0), { userId: A.userIds.office, roleId: A.roleIds.worker }),
    ]);
    expect([cRes.status, rRes.status]).toContain(200);
    expect([cRes.status, rRes.status].some((s) => s === 403 || s === 409)).toBe(true);

    // Restore original owner if confirm succeeded
    const offMe = await call('me.company', tok('office', 0));
    if ((offMe.body.data as { isOwner: boolean }).isOwner) {
      const rev = await call('company.owner_transfer_request', tok('office', 0), {
        toUserId: A.userIds.owner,
        demoteRoleId: A.roleIds.office,
      });
      expect(rev.status).toBe(200);
      expect((await call('company.owner_transfer_confirm', tok('owner', 0), { transferId: (rev.body.data as { id: string }).id })).status).toBe(200);
    } else {
      await call('company.owner_transfer_cancel', tok('owner', 0), { transferId: tid });
    }

    const req2 = await call('company.owner_transfer_request', tok('owner', 0), {
      toUserId: A.userIds.admin,
      demoteRoleId: A.roleIds.office,
    });
    expect(req2.status).toBe(200);
    const tid2 = (req2.body.data as { id: string }).id;
    const [c2, createOwner] = await Promise.all([
      call('company.owner_transfer_confirm', tok('admin', 0), { transferId: tid2 }),
      call('people.create', tok('owner', 0), { displayName: 'Race API', phone: '+212699887766', roleId: A.roleIds.owner }),
    ]);
    expect(c2.status).toBe(200);
    expect([403, 409]).toContain(createOwner.status);
    expect(['forbidden_role', 'owner_role_not_assignable']).toContain(createOwner.body.code);

    const [cnt] = await t.asAdmin((q) =>
      q<{ c: number }>('SELECT count(*)::int AS c FROM public.memberships m JOIN public.company_roles r ON r.id = m.role_id WHERE m.company_id = $1 AND m.active AND r.is_owner', [A.companyId]),
    );
    expect(cnt?.c).toBe(1);
  });
});
