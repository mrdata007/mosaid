// 0225 "Parler à Said" ops through the API (the database rules are in db/test/voice-chat.test.ts):
//   - company.enable_voice_chat: owner only, needs a FRESH PIN (pin_required otherwise);
//     company.disable_voice_chat: owner only, no PIN
//   - voice_chat.status: every role and the shop phone; available false in the plain registry
//   - voice_chat.begin / finish: internal only (not reachable through /v1/op); run through runOp with
//     the codes the routes will answer (voice_chat_off, voice_chat_busy, account_read_only, ...)
import { VOICE_CHAT_MODEL, VOICE_CHAT_NOTICE_VERSION } from '@erp/contract';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { ROLES, seedCompany, type Role, type SeededCompany } from '../../db/src/seed.js';
import { createTestDb, type TestDb } from '../../db/src/testing.js';
import type { DbPool } from '../src/db.js';
import { ApiError, mapDbError } from '../src/errors.js';
import { runOp, type Session, type SessionResolver } from '../src/executor.js';
import { INTERNAL_REGISTRY } from '../src/registry/index.js';
import { buildServer } from '../src/server.js';
import { bearer, poolFor, testConfig, mirrorSessions } from './helpers.js';

let t: TestDb;
let A: SeededCompany;
let pool: DbPool;
let app: ReturnType<typeof buildServer>;
let appOn: ReturnType<typeof buildServer>;
const SHOP = 'shop-token';

const contexts = new Map<string, Session>();
const sessions: SessionResolver = async (_c, token) => contexts.get(token) ?? null;
/** fresh = PIN typed just now; else 10 minutes ago (stale for a step-up op). */
const tok = (c: SeededCompany, role: Role, fresh = false): string => {
  const k = `${c.companyId}.${role}.${fresh}`;
  contexts.set(k, { userId: c.userIds[role], companyId: c.companyId, deviceId: c.deviceId, isShop: false, pinVerifiedAt: new Date(Date.now() - (fresh ? 0 : 61 * 60_000)) });
  return k;
};
async function op(name: string, token: string, payload: object = {}, server = app) {
  const res = await server.inject({ method: 'POST', url: `/v1/op/${name}`, headers: bearer(token), payload });
  return { status: res.statusCode, body: res.json() as { data?: Record<string, unknown>; code?: string } };
}
const switchOn = async () => (await t.asAdmin((q) => q<{ v: boolean }>(`SELECT voice_chat AS v FROM companies WHERE id = $1`, [A.companyId])))[0]!.v;
/** An internal op as the routes run it: the answer, or [status, code]. */
async function internal(name: string, token: string, input: object): Promise<unknown> {
  try {
    return await runOp({ pool, sessions, now: () => new Date() }, INTERNAL_REGISTRY.get(name)!, token, input);
  } catch (e) {
    const m = e instanceof ApiError ? { status: e.status, code: e.code } : mapDbError(e);
    if (!m) throw e;
    return [m.status, m.code];
  }
}
const BEGIN = { model: VOICE_CHAT_MODEL, sessionSeconds: 300, dayMinutes: 20, monthMinutes: 60 };

beforeAll(async () => {
  t = await createTestDb();
  A = await seedCompany(t, 'Parler A');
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
  appOn = buildServer({ db: pool, config: testConfig({ voiceChat: 'fake' }), sessions: mirrorSessions(sessions) });
  await appOn.ready();
});

afterAll(async () => {
  await appOn.close();
  await app.close();
  await pool.end();
  await t.db.close();
});

describe('the company switch', () => {
  it('VOICE_CHAT=off: owner and admin with fresh PIN -> 403 voice_chat_off, DB stays false; other roles -> 403 forbidden_role; OFF still works', async () => {
    expect(await op('company.enable_voice_chat', tok(A, 'owner', true), { noticeVersion: VOICE_CHAT_NOTICE_VERSION }, app)).toEqual({ status: 403, body: { code: 'voice_chat_off' } });
    expect(await switchOn()).toBe(false);
    expect(await op('company.enable_voice_chat', tok(A, 'admin', true), { noticeVersion: VOICE_CHAT_NOTICE_VERSION }, app)).toEqual({ status: 403, body: { code: 'voice_chat_off' } });
    expect(await op('company.enable_voice_chat', tok(A, 'finance', true), { noticeVersion: VOICE_CHAT_NOTICE_VERSION }, app)).toEqual({ status: 403, body: { code: 'forbidden_role' } });
    expect(await op('company.disable_voice_chat', tok(A, 'owner'), {}, app)).toEqual({ status: 200, body: { data: { ok: true } } });
    expect(await switchOn()).toBe(false);
  });

  it('VOICE_CHAT=fake: ON without a fresh PIN -> 401 pin_required, nothing written; with a fresh PIN -> on', async () => {
    expect(await op('company.enable_voice_chat', tok(A, 'owner'), { noticeVersion: VOICE_CHAT_NOTICE_VERSION }, appOn)).toEqual({ status: 401, body: { code: 'pin_required' } });
    expect(await switchOn()).toBe(false);
    expect(await op('company.enable_voice_chat', tok(A, 'owner', true), { noticeVersion: VOICE_CHAT_NOTICE_VERSION }, appOn)).toEqual({ status: 200, body: { data: { ok: true } } });
    expect(await switchOn()).toBe(true);
  });

  it('not the owner nor an admin -> forbidden_role, even with a fresh PIN; OFF needs no PIN', async () => {
    expect(await op('company.enable_voice_chat', tok(A, 'finance', true), { noticeVersion: VOICE_CHAT_NOTICE_VERSION }, appOn)).toEqual({ status: 403, body: { code: 'forbidden_role' } });
    expect(await op('company.disable_voice_chat', tok(A, 'finance', true), {}, appOn)).toEqual({ status: 403, body: { code: 'forbidden_role' } });
    expect(await op('company.disable_voice_chat', tok(A, 'owner'), {}, appOn)).toEqual({ status: 200, body: { data: { ok: true } } });
    expect(await switchOn()).toBe(false);
    expect((await op('company.enable_voice_chat', tok(A, 'owner', true), { noticeVersion: 'Bad Version' }, appOn)).status).toBe(400);
  });
});

describe('voice_chat.status', () => {
  it('an admin may turn it on (fresh PIN) and off (no PIN); ON without the PIN is refused', async () => {
    expect(await op('company.enable_voice_chat', tok(A, 'admin'), { noticeVersion: VOICE_CHAT_NOTICE_VERSION }, appOn)).toEqual({ status: 401, body: { code: 'pin_required' } });
    expect(await op('company.enable_voice_chat', tok(A, 'admin', true), { noticeVersion: VOICE_CHAT_NOTICE_VERSION }, appOn)).toEqual({ status: 200, body: { data: { ok: true } } });
    expect(await switchOn()).toBe(true);
    expect(await op('company.disable_voice_chat', tok(A, 'admin'), {}, appOn)).toEqual({ status: 200, body: { data: { ok: true } } });
    expect(await switchOn()).toBe(false);
  });

  it('every role and the shop phone; available false here (VOICE_CHAT off); isOwner = owner or admin', async () => {
    const base = { available: false, on: false, monthSecondsLeft: 3600, daySecondsLeft: 1200, busy: false, budgetBlocked: false };
    expect(await op('voice_chat.status', tok(A, 'owner'))).toEqual({ status: 200, body: { data: { ...base, isOwner: true } } });
    for (const r of ROLES.filter((x) => x !== 'owner')) expect(await op('voice_chat.status', tok(A, r)), r).toEqual({ status: 200, body: { data: { ...base, isOwner: r === 'admin' } } });
    expect(await op('voice_chat.status', SHOP)).toEqual({ status: 200, body: { data: { ...base, isOwner: false } } });
  });
});

describe('internal begin / finish', () => {
  it('not public', async () => {
    expect((await op('voice_chat.begin', tok(A, 'owner', true), BEGIN)).body.code).toBe('unknown_op');
    expect((await op('voice_chat.finish', tok(A, 'owner', true), {})).body.code).toBe('unknown_op');
  });

  it('switch off -> 409 voice_chat_off; on -> session; again -> 409 voice_chat_busy; finish twice -> replay', async () => {
    const owner = tok(A, 'owner');
    expect(await internal('voice_chat.begin', owner, BEGIN)).toEqual([409, 'voice_chat_off']);
    await op('company.enable_voice_chat', tok(A, 'owner', true), { noticeVersion: VOICE_CHAT_NOTICE_VERSION }, appOn);
    expect(await internal('voice_chat.begin', tok(A, 'finance'), BEGIN)).toEqual([403, 'forbidden_role']);
    const s = (await internal('voice_chat.begin', owner, BEGIN)) as { sessionId: string; maxSeconds: number };
    expect(s.maxSeconds).toBe(300);
    expect(await internal('voice_chat.begin', owner, BEGIN)).toEqual([409, 'voice_chat_busy']);
    const fin = { sessionId: s.sessionId, seconds: 60, textIn: 100, audioIn: 1500, textOut: 50, audioOut: 1500, reason: 'user_stop' };
    const cost = Math.ceil(100 * 0.75 + 1500 * 3 + 50 * 4.5 + 1500 * 12);
    expect(await internal('voice_chat.finish', owner, fin)).toEqual({ costMicroUsd: cost, replay: false });
    expect(await internal('voice_chat.finish', owner, fin)).toEqual({ costMicroUsd: cost, replay: true });
    expect((await op('voice_chat.status', owner)).body.data).toMatchObject({ on: true, monthSecondsLeft: 3540, busy: false });
  });

  it('a read-only account -> 403 account_read_only, a blocked one -> 403 account_blocked', async () => {
    const setEnd = (d: number) => t.asAdmin((q) => q(`UPDATE companies SET plan_state = 'trial', trial_ends_on = app._casablanca_day(now()) + $2::int WHERE id = $1`, [A.companyId, d]));
    try {
      await setEnd(-5);
      expect(await internal('voice_chat.begin', tok(A, 'owner'), BEGIN)).toEqual([403, 'account_read_only']);
      await setEnd(-31);
      expect(await internal('voice_chat.begin', tok(A, 'owner'), BEGIN)).toEqual([403, 'account_blocked']);
    } finally {
      await setEnd(30);
    }
  });

  it('the database raising a plan code itself maps to 403 (P0001 account_read_only / account_blocked)', () => {
    expect(mapDbError({ code: 'P0001', message: 'account_read_only' })).toEqual({ status: 403, code: 'account_read_only' });
    expect(mapDbError({ code: 'P0001', message: 'account_blocked' })).toEqual({ status: 403, code: 'account_blocked' });
    expect(mapDbError({ code: 'P0001', message: 'voice_minutes_reached' })).toEqual({ status: 409, code: 'voice_minutes_reached' });
  });
});
