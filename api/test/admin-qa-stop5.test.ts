// REVIEW STOP 5 proof tests (independent reviewer): slice A8 onboarding. Invented data only.
// A test named "FINDING ..." asserts the SAFE behaviour and FAILS today: it proves a bug.
import { randomBytes, randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createTestDb, type TestDb } from '../../db/src/testing.js';
import { credentialOnboarding } from '../src/admin/onboarding-credential.js';
import { mapStaffError } from '../src/admin/tx.js';
import { buildAdminServer } from '../src/admin/server.js';
import type { PasswordHasher } from '../src/auth/password.js';
import type { DbPool } from '../src/db.js';
import { adminTestConfig, call, login, newStaff, testHasher } from './admin-helpers.js';
import { poolFor } from './helpers.js';

let t: TestDb;
let pool: DbPool;

/** A hasher that only counts (the real one costs 19 MiB per call); the format is what auth._pw_hash_ok accepts. */
function countingPw(): PasswordHasher & { n: number } {
  const h = {
    n: 0,
    async hash() {
      h.n++;
      return `argon2id$19456$2$1$${randomBytes(16).toString('hex')}$${randomBytes(32).toString('hex')}`;
    },
    async verify() {
      return false;
    },
    async dummy() {},
  };
  return h;
}

async function server(pw: PasswordHasher, over: Parameters<typeof adminTestConfig>[0] = {}) {
  const app = buildAdminServer({ db: pool, config: adminTestConfig(over), hasher: testHasher(), onboarding: credentialOnboarding(pw) });
  await app.ready();
  return app;
}

const body = () => ({
  clientEventId: randomUUID(),
  reason: 'bon de commande signé, numéro vérifié',
  companyName: 'Atelier Proof Cinq',
  owner: { name: 'Karim Propriétaire', phone: '+212661000001' },
  admin: { name: 'Sara Installatrice', phone: '+212661000002' },
});

beforeAll(async () => {
  t = await createTestDb();
  pool = poolFor(t, 4);
}, 120_000);
afterAll(async () => {
  await pool.end();
  await t.db.close();
});

describe('CPU: argon2 before the session / role check', () => {
  it('FINDING: a garbage cookie costs one argon2 hash before the 401 (the session is checked after hashing)', async () => {
    const pw = countingPw();
    const app = await server(pw);
    const fake = `__Host-mo_adm=${randomBytes(32).toString('base64url')}`;
    const r = await call(app, 'POST', '/admin/v1/companies', { cookie: fake, body: body() });
    expect(r.status).toBe(401);
    expect(pw.n, 'argon2 hashes done for a request with no valid session').toBe(0);
    await app.close();
  });

  it('FINDING: a lecture session (wrong role) costs one argon2 hash before the 403', async () => {
    const pw = countingPw();
    const app = await server(pw);
    const s = await newStaff(t, 'q5_lect', 'lecture', { temporary: false });
    const cookie = await login(app, t, s);
    const r = await call(app, 'POST', '/admin/v1/companies', { cookie, body: body() });
    expect(r.status).toBe(403);
    expect(pw.n, 'argon2 hashes done for a role that is refused').toBe(0);
    await app.close();
  });

  // FLIPPED after the S5-1 fix: a garbage cookie now costs no hash at all (was 3 before the 429).
  it('bounded today by the per-IP limit: the 4th call in a minute is 429 and costs no hash', async () => {
    const pw = countingPw();
    const app = await server(pw, { loginIpMax: 3 });
    const fake = `__Host-mo_adm=${randomBytes(32).toString('base64url')}`;
    const statuses: number[] = [];
    for (let i = 0; i < 6; i++) statuses.push((await call(app, 'POST', '/admin/v1/companies', { cookie: fake, body: body() })).status);
    expect(statuses.filter((s) => s === 429).length).toBeGreaterThanOrEqual(3);
    expect(pw.n).toBe(0);
    await app.close();
  });
});

describe('error mapping', () => {
  it('FINDING: other_company (a person who belongs to two companies) is a 500, not a clean refusal', () => {
    // app._refuse_other_company raises exactly this text (0041); staff.issue_sheet_once lets it through
    expect(mapStaffError({ code: 'P0001', message: 'other_company' })).not.toBeNull();
  });
});

describe('no clear password anywhere on a failed or refused write', () => {
  it('phone_taken answer, and the replay of a refused request, carry no password', async () => {
    const pw = countingPw();
    const app = await server(pw);
    const s = await newStaff(t, 'q5_adm', 'admin', { temporary: false });
    const cookie = await login(app, t, s);
    const b = body();
    const first = await call(app, 'POST', '/admin/v1/companies', { cookie, body: b });
    expect(first.status, first.raw).toBe(200);
    // same phones again, a new event: refused
    const again = await call(app, 'POST', '/admin/v1/companies', { cookie, body: { ...b, clientEventId: randomUUID() } });
    expect(again.status).toBe(409);
    expect(again.raw).not.toMatch(/temporaryPassword|argon2id/);
    // the replay of the first: no sheet
    const rep = await call(app, 'POST', '/admin/v1/companies', { cookie, body: b });
    expect(rep.status).toBe(200);
    expect((rep.body.data as { sheet: unknown }).sheet).toBeNull();
    expect(rep.raw).not.toMatch(/argon2id|login/);
    await app.close();
  });
});
