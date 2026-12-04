// Voice slice 4 (0110) through the API, beside the whole-registry checks in setup-ops.test.ts:
//   - company.set_voice: owner only, no PIN; everyone sees the new voice in voice.status
//   - voice.status: every role and the shop phone; spend + cap for the owner only
//   - voice.set_language: every role for itself; the shop phone is refused by the API
//   - the spend counts only this Casablanca month, and only kinds tts + stt
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { VOICE_MONTHLY_CAP_MICRO_USD } from '@erp/contract';
import { ROLES, seedCompany, type Role, type SeededCompany } from '../../db/src/seed.js';
import { createTestDb, type TestDb } from '../../db/src/testing.js';
import type { DbPool } from '../src/db.js';
import type { Session, SessionResolver } from '../src/executor.js';
import { buildServer } from '../src/server.js';
import { bearer, poolFor, testConfig, mirrorSessions } from './helpers.js';

let t: TestDb;
let A: SeededCompany;
let B: SeededCompany;
let pool: DbPool;
let app: ReturnType<typeof buildServer>;
const SHOP = 'shop-token';

// 'stale' tokens had their PIN checked 10 minutes ago: no voice op asks a PIN.
const contexts = new Map<string, Session>();
const sessions: SessionResolver = async (_c, token) => contexts.get(token) ?? null;
const tok = (c: SeededCompany, role: Role): string => {
  const k = `${c.companyId}.${role}`;
  contexts.set(k, { userId: c.userIds[role], companyId: c.companyId, deviceId: c.deviceId, isShop: false, pinVerifiedAt: new Date(Date.now() - 61 * 60_000) });
  return k;
};
async function op(name: string, token: string, payload: object = {}) {
  const res = await app.inject({ method: 'POST', url: `/v1/op/${name}`, headers: bearer(token), payload });
  return { status: res.statusCode, body: res.json() as { data?: Record<string, unknown>; code?: string } };
}
const addCall = (co: SeededCompany, kind: string, cost: number, at = 'now()') =>
  t.asAdmin((q) =>
    q(
      `INSERT INTO ai_calls (company_id, at, provider, kind, model, units, unit, cost_micro_usd, outcome)
       VALUES ($1, ${at}, 'elevenlabs', $2, 'm', 1, 'seconds', $3, 'ok')`,
      [co.companyId, kind, cost],
    ),
  );

beforeAll(async () => {
  t = await createTestDb();
  A = await seedCompany(t, 'Voix A');
  B = await seedCompany(t, 'Voix B');
  let shopUser = '';
  await t.asAdmin(async (q) => {
    const u = await q<{ id: string }>(`INSERT INTO users (display_name, is_shop_account) VALUES ('shop A', true) RETURNING id::text AS id`);
    shopUser = u[0]!.id;
    await q('INSERT INTO memberships (company_id, user_id, role_id) VALUES ($1, $2, $3)', [A.companyId, shopUser, A.roleIds.worker]);
  });
  contexts.set(SHOP, { userId: shopUser, companyId: A.companyId, deviceId: A.deviceId, isShop: true, pinVerifiedAt: null });
  pool = poolFor(t, 4);
  app = buildServer({ db: pool, config: testConfig(), sessions: mirrorSessions(sessions) });
  await app.ready();
});

afterAll(async () => {
  await app.close();
  await pool.end();
  await t.db.close();
});

describe('voice.status', () => {
  it('defaults for every role and the shop phone; spend and cap for the owner only', async () => {
    // available: false, this server has no ElevenLabs key (slice 6; voice-name.test.ts covers true)
    const base = { voice: 'badr', language: 'ary', packVersion: 'v1', names: true, listening: false, consented: false, available: false };
    expect(await op('voice.status', tok(A, 'owner'))).toEqual({ status: 200, body: { data: { ...base, spentMicroUsd: 0, capMicroUsd: VOICE_MONTHLY_CAP_MICRO_USD } } });
    for (const r of ROLES.filter((x) => x !== 'owner')) expect(await op('voice.status', tok(A, r)), r).toEqual({ status: 200, body: { data: base } });
    expect(await op('voice.status', SHOP)).toEqual({ status: 200, body: { data: base } });
  });

  it('spend: this Casablanca month only, kinds tts + stt only, own company only', async () => {
    const start = `(date_trunc('month', now() AT TIME ZONE 'Africa/Casablanca') AT TIME ZONE 'Africa/Casablanca')`;
    await addCall(A, 'tts', 1000);
    await addCall(A, 'stt', 330);
    await addCall(A, 'vision', 50_000);
    await addCall(A, 'chat', 70_000);
    await addCall(A, 'tts', 7, `${start} + interval '1 minute'`);
    await addCall(A, 'tts', 900_000, `${start} - interval '1 minute'`);
    await addCall(A, 'stt', 800_000, `${start} + interval '1 month'`);
    await addCall(B, 'tts', 4000);
    expect((await op('voice.status', tok(A, 'owner'))).body.data).toMatchObject({ spentMicroUsd: 1337, capMicroUsd: 2_000_000 });
    expect((await op('voice.status', tok(B, 'owner'))).body.data).toMatchObject({ spentMicroUsd: 4000 });
    expect((await op('voice.status', tok(A, 'admin'))).body.data).not.toHaveProperty('spentMicroUsd');
  });
});

describe('company.set_voice', () => {
  it('owner only, no PIN; the only voice is badr; B untouched', async () => {
    for (const r of ROLES.filter((x) => x !== 'owner')) {
      expect(await op('company.set_voice', tok(A, r), { voice: 'badr' }), r).toEqual({ status: 403, body: { code: 'forbidden_role' } });
    }
    expect(await op('company.set_voice', SHOP, { voice: 'badr' })).toEqual({ status: 403, body: { code: 'forbidden_role' } });
    expect(await op('company.set_voice', tok(A, 'owner'), { voice: 'badr' })).toEqual({ status: 200, body: { data: { ok: true } } });
    expect(await op('company.set_voice', tok(A, 'owner'), { voice: 'ghalia' })).toMatchObject({ status: 400 });
    expect((await op('voice.status', tok(A, 'worker'))).body.data).toMatchObject({ voice: 'badr' });
    expect((await op('voice.status', SHOP)).body.data).toMatchObject({ voice: 'badr' });
    expect((await op('voice.status', tok(B, 'worker'))).body.data).toMatchObject({ voice: 'badr' });
    expect(await op('company.set_voice', tok(A, 'owner'), { voice: 'other' })).toEqual({ status: 400, body: { code: 'invalid_input' } });
    expect((await op('company.set_voice', tok(A, 'owner'), { voice: 'badr' })).status).toBe(200);
  });
});

describe('voice.set_language', () => {
  it('every role sets its own language (no PIN); nobody else changes', async () => {
    for (const r of ROLES) {
      expect(await op('voice.set_language', tok(A, r), { language: 'fr' }), r).toEqual({ status: 200, body: { data: { ok: true } } });
      expect((await op('voice.status', tok(A, r))).body.data, r).toMatchObject({ language: 'fr' });
    }
    expect((await op('voice.status', tok(B, 'worker'))).body.data).toMatchObject({ language: 'ary' });
    expect((await op('voice.status', SHOP)).body.data).toMatchObject({ language: 'ary' });
    expect((await op('voice.set_language', tok(A, 'ventes'), { language: 'ary' })).status).toBe(200);
    expect((await op('voice.status', tok(A, 'ventes'))).body.data).toMatchObject({ language: 'ary' });
    expect((await op('voice.status', tok(A, 'rh'))).body.data).toMatchObject({ language: 'fr' });
  });

  it('the shop phone -> 403 forbidden_role; a bad language -> 400 invalid_input', async () => {
    expect(await op('voice.set_language', SHOP, { language: 'fr' })).toEqual({ status: 403, body: { code: 'forbidden_role' } });
    expect(await op('voice.set_language', tok(A, 'worker'), { language: 'en' })).toEqual({ status: 400, body: { code: 'invalid_input' } });
  });
});
