// Voice slice 6 (plan docs/superpowers/plans/2026-11-18-voice-slice-6-names.md; spec §5, §6.5, §9,
// §11): POST /v1/voice/name through the real server, the fake speech provider and a memory clip store.
//   - no session -> 401 before the body is read; bad text / lang -> 400; names off -> 403
//   - a new name: one provider call, the clip stored under the company + hash, one ai_calls row ok;
//     the same name again (even spelled with other spaces) -> served from the store, no provider call
//   - another company makes its own clip and never gets A's; the shop phone may ask
//   - read-only company: stored clip yes, new clip 403 account_read_only; blocked: 403 account_blocked
//   - no key: new names 503 voice_off, stored clips still served; voice.status.available follows
//   - over the budget -> 402 voice_budget_reached; over 30 a minute -> 429; no provider call
//   - provider fails -> 502 voice_provider_error, the cost row reversed, nothing stored
//   - two requests at once for the same new name -> one provider call
import { createHash } from 'node:crypto';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { seedCompany, type SeededCompany } from '../../db/src/seed.js';
import { createTestDb, type TestDb } from '../../db/src/testing.js';
import type { DbPool } from '../src/db.js';
import type { Session, SessionResolver } from '../src/executor.js';
import { buildServer } from '../src/server.js';
import { createFakeSpeech, type FakeSpeech } from '../src/voice/provider.js';
import { memoryVoiceClips, type VoiceClipStore } from '../src/voice/store.js';
import { bearer, poolFor, testConfig, mirrorSessions } from './helpers.js';

let t: TestDb;
let A: SeededCompany;
let B: SeededCompany;
let R: SeededCompany;
let pool: DbPool;
let app: ReturnType<typeof buildServer>;
let keyless: ReturnType<typeof buildServer>;
let speech: FakeSpeech;
let clips: VoiceClipStore;
const SHOP = 'shop-token';

const contexts = new Map<string, Session>();
const sessions: SessionResolver = async (_c, token) => contexts.get(token) ?? null;
const tok = (c: SeededCompany, role: 'owner' | 'worker' | 'ventes' = 'worker'): string => {
  const k = `${c.companyId}.${role}`;
  contexts.set(k, { userId: c.userIds[role], companyId: c.companyId, deviceId: c.deviceId, isShop: false, pinVerifiedAt: null });
  return k;
};
const sha = (s: string) => createHash('sha256').update(s, 'utf8').digest('hex');

async function say(token: string | null, payload: unknown, server = app) {
  const res = await server.inject({
    method: 'POST',
    url: '/v1/voice/name',
    headers: { ...(token ? bearer(token) : {}), 'content-type': 'application/json' },
    payload: typeof payload === 'string' ? payload : JSON.stringify(payload),
  });
  const audio = res.headers['content-type'] === 'audio/mpeg';
  return { status: res.statusCode, type: res.headers['content-type'], bytes: audio ? res.rawPayload : null, body: audio ? null : (res.json() as { code?: string }), headers: res.headers };
}
const calls = (co: SeededCompany) =>
  t.asAdmin((q) =>
    q<{ cost: string; outcome: string; units: number; user_id: string }>(
      `SELECT cost_micro_usd::text AS cost, outcome, units, user_id::text AS user_id FROM ai_calls WHERE company_id = $1 ORDER BY at, id`,
      [co.companyId],
    ),
  );
const clearCalls = (co: SeededCompany) => t.asAdmin((q) => q('DELETE FROM ai_calls WHERE company_id = $1', [co.companyId]));

beforeAll(async () => {
  t = await createTestDb();
  A = await seedCompany(t, 'Noms A');
  B = await seedCompany(t, 'Noms B');
  R = await seedCompany(t, 'Noms R');
  let shopUser = '';
  await t.asAdmin(async (q) => {
    const u = await q<{ id: string }>(`INSERT INTO users (display_name, is_shop_account) VALUES ('shop A', true) RETURNING id::text AS id`);
    shopUser = u[0]!.id;
    await q('INSERT INTO memberships (company_id, user_id, role_id) VALUES ($1, $2, $3)', [A.companyId, shopUser, A.roleIds.worker]);
  });
  contexts.set(SHOP, { userId: shopUser, companyId: A.companyId, deviceId: A.deviceId, isShop: true, pinVerifiedAt: null });
  pool = poolFor(t, 4);
  speech = createFakeSpeech();
  clips = memoryVoiceClips();
  app = buildServer({ db: pool, config: testConfig(), sessions: mirrorSessions(sessions), speech, voiceClips: clips });
  keyless = buildServer({ db: pool, config: testConfig(), sessions: mirrorSessions(sessions), speech: null, voiceClips: clips });
  await app.ready();
  await keyless.ready();
});

afterAll(async () => {
  await app.close();
  await keyless.close();
  await pool.end();
  await t.db.close();
});

beforeEach(() => {
  speech.calls.length = 0;
  speech.fail = false;
  speech.delayMs = 0;
});

describe('before the body', () => {
  it('no session, or a token that is not a session -> 401, even with a broken body', async () => {
    expect(await say(null, { text: 'Benali', lang: 'ary' })).toMatchObject({ status: 401, body: { code: 'no_session' } });
    expect(await say(null, '{not json')).toMatchObject({ status: 401, body: { code: 'no_session' } });
    expect(await say('nobody', '{not json')).toMatchObject({ status: 401, body: { code: 'no_session' } });
    expect(speech.calls).toEqual([]);
  });
});

describe('input', () => {
  it('empty, > 60 characters, a line break, digits only, another language, other keys -> 400 invalid_input', async () => {
    const k = tok(A);
    for (const p of [
      { text: '', lang: 'ary' },
      { text: '    ', lang: 'ary' },
      { text: 'a'.repeat(61), lang: 'ary' },
      { text: 'Ben\nali', lang: 'ary' },
      { text: '12 345', lang: 'ary' },
      { text: 'Benali', lang: 'en' },
      { text: 'Benali' },
      { text: 'Benali', lang: 'ary', voice: 'other' },
      '{not json',
    ]) {
      expect(await say(k, p), JSON.stringify(p)).toMatchObject({ status: 400, body: { code: 'invalid_input' } });
    }
    expect(speech.calls).toEqual([]);
    expect(await calls(A)).toEqual([]);
  });

  it('a body over the limit -> 413 or 400, never read whole', async () => {
    const r = await say(tok(A), { text: 'x'.repeat(50_000), lang: 'ary' });
    expect([400, 413]).toContain(r.status);
    expect(speech.calls).toEqual([]);
  });
});

describe('a new name, then the same name again', () => {
  it('made once by the provider, stored under company + hash, then served from the store', async () => {
    const first = await say(tok(A, 'ventes'), { text: 'Benali', lang: 'ary' });
    expect(first.status).toBe(200);
    expect(first.type).toBe('audio/mpeg');
    expect(speech.calls).toEqual([{ text: 'Benali', voice: 'badr', lang: 'ary' }]);
    const hash = sha('badr|ary|v1|Benali');
    expect(await clips.get(A.companyId, hash)).toEqual(first.bytes);
    expect(await calls(A)).toEqual([{ cost: String(6 * 80), outcome: 'ok', units: 6, user_id: A.userIds.ventes }]);
    expect(first.headers['cache-control']).toBe('private, no-store');
    expect(first.headers['x-content-type-options']).toBe('nosniff');

    // same name, other spaces, another member: no provider call, same bytes, no new cost row
    const again = await say(tok(A, 'worker'), { text: '  Benali  ', lang: 'ary' });
    expect(again).toMatchObject({ status: 200, type: 'audio/mpeg' });
    expect(again.bytes).toEqual(first.bytes);
    const shop = await say(SHOP, { text: 'Benali', lang: 'ary' });
    expect(shop.bytes).toEqual(first.bytes);
    expect(speech.calls).toHaveLength(1);
    expect(await calls(A)).toHaveLength(1);

    // French is another clip
    expect((await say(tok(A), { text: 'Benali', lang: 'fr' })).status).toBe(200);
    expect(speech.calls).toEqual([{ text: 'Benali', voice: 'badr', lang: 'ary' }, { text: 'Benali', voice: 'badr', lang: 'fr' }]);
  });

  it("another company makes its own clip; it never gets A's", async () => {
    const r = await say(tok(B), { text: 'Benali', lang: 'ary' });
    expect(r.status).toBe(200);
    expect(speech.calls).toEqual([{ text: 'Benali', voice: 'badr', lang: 'ary' }]);
    expect(await clips.get(B.companyId, sha('badr|ary|v1|Benali'))).toEqual(r.bytes);
    expect(await calls(B)).toHaveLength(1);
    await clearCalls(B);
  });

  it('a shop phone keeps stored names but cannot generate a new one at the credit cap', async () => {
    await t.asAdmin(q => q('SELECT app.admin_set_ai_budget($1, 0)', [A.companyId]));
    try {
      expect((await say(SHOP, { text: 'Benali', lang: 'ary' })).status).toBe(200);
      const blocked = await say(SHOP, { text: 'Maison Nora', lang: 'fr' });
      expect(blocked).toMatchObject({ status: 402, body: { code: 'AI_CREDITS_EXHAUSTED' } });
      expect(Object.keys(blocked.body as object).sort()).toEqual(['code', 'topup_packs', 'upgrade_options']);
      expect(speech.calls).toEqual([]);
    } finally {
      await t.asAdmin(q => q('SELECT app.admin_set_ai_budget($1, NULL)', [A.companyId]));
    }
  });

  it('the shop phone may make a new name', async () => {
    expect((await say(SHOP, { text: 'Hôtel Atlas', lang: 'fr' })).status).toBe(200);
    expect(speech.calls).toEqual([{ text: 'Hôtel Atlas', voice: 'badr', lang: 'fr' }]);
  });
});

describe('company switches and plan', () => {
  it('names off -> 403 voice_names_off, stored or not, no provider call', async () => {
    await t.asAdmin((q) => q('UPDATE companies SET voice_names = false WHERE id = $1', [A.companyId]));
    try {
      expect(await say(tok(A), { text: 'Benali', lang: 'ary' })).toMatchObject({ status: 403, body: { code: 'voice_names_off' } });
      expect(await say(tok(A), { text: 'Tazi', lang: 'ary' })).toMatchObject({ status: 403, body: { code: 'voice_names_off' } });
      expect(speech.calls).toEqual([]);
    } finally {
      await t.asAdmin((q) => q('UPDATE companies SET voice_names = true WHERE id = $1', [A.companyId]));
    }
  });

  it('read-only company: stored clip yes, new clip 403 account_read_only; blocked: nothing', async () => {
    expect((await say(tok(R), { text: 'Alami', lang: 'ary' })).status).toBe(200);
    speech.calls.length = 0;
    await t.asAdmin((q) => q(`UPDATE companies SET plan_state = 'trial', trial_ends_on = app._casablanca_day(now()) - 5 WHERE id = $1`, [R.companyId]));
    expect(await say(tok(R), { text: 'Alami', lang: 'ary' })).toMatchObject({ status: 200, type: 'audio/mpeg' });
    expect(await say(tok(R), { text: 'Tazi', lang: 'ary' })).toMatchObject({ status: 403, body: { code: 'account_read_only' } });
    await t.asAdmin((q) => q(`UPDATE companies SET plan_state = 'locked' WHERE id = $1`, [R.companyId]));
    expect(await say(tok(R), { text: 'Alami', lang: 'ary' })).toMatchObject({ status: 403, body: { code: 'account_blocked' } });
    expect(await say(tok(R), { text: 'Tazi', lang: 'ary' })).toMatchObject({ status: 403, body: { code: 'account_blocked' } });
    expect(speech.calls).toEqual([]);
    expect(await calls(R)).toHaveLength(1);
  });
});

describe('no key', () => {
  it('a new name -> 503 voice_off with no row; a stored one still plays; voice.status says available false', async () => {
    expect(await say(tok(A), { text: 'Inconnu', lang: 'ary' }, keyless)).toMatchObject({ status: 503, body: { code: 'voice_off' } });
    expect(await say(tok(A), { text: 'Benali', lang: 'ary' }, keyless)).toMatchObject({ status: 200, type: 'audio/mpeg' });
    const st = async (server: typeof app) =>
      (await server.inject({ method: 'POST', url: '/v1/op/voice.status', headers: bearer(tok(A, 'owner')), payload: {} })).json() as { data: { available: boolean } };
    expect((await st(keyless)).data.available).toBe(false);
    expect((await st(app)).data.available).toBe(true);
    expect((await calls(A)).filter((c) => c.outcome !== 'ok')).toEqual([]);
  });
});

describe('budget and limits', () => {
  it('over the voice budget -> 402 voice_budget_reached, no provider call, no row', async () => {
    await clearCalls(B);
    await t.asAdmin((q) =>
      q(
        `INSERT INTO ai_calls (company_id, provider, kind, model, units, unit, cost_micro_usd, outcome) VALUES ($1, 'elevenlabs', 'stt', 'm', 1, 'seconds', 1999700, 'ok')`,
        [B.companyId],
      ),
    );
    // 'Tazi' costs 4 x 80 = 320 > 300 left
    expect(await say(tok(B), { text: 'Tazi', lang: 'ary' })).toMatchObject({ status: 402, body: { code: 'voice_budget_reached' } });
    expect(speech.calls).toEqual([]);
    expect(await calls(B)).toHaveLength(1);
    // 'Ali' costs 240: still fits
    expect((await say(tok(B), { text: 'Ali', lang: 'ary' })).status).toBe(200);
    await clearCalls(B);
  });

  it('30 new names in a minute -> the 31st is 429 rate_limited without a provider call', async () => {
    await clearCalls(B);
    await t.asAdmin((q) =>
      q(
        `INSERT INTO ai_calls (company_id, provider, kind, model, units, unit, cost_micro_usd, ref, outcome)
         SELECT $1, 'elevenlabs', 'tts', 'eleven_v4', 3, 'characters', 0, 'voice_name:x', 'ok' FROM generate_series(1, 30)`,
        [B.companyId],
      ),
    );
    expect(await say(tok(B), { text: 'Berrada', lang: 'ary' })).toMatchObject({ status: 429, body: { code: 'rate_limited' } });
    expect(speech.calls).toEqual([]);
    await clearCalls(B);
  });
});

describe('provider failure', () => {
  it('502 voice_provider_error, cost reversed, nothing stored; the next try calls the provider again', async () => {
    speech.fail = true;
    expect(await say(tok(A, 'owner'), { text: 'Chraibi', lang: 'ary' })).toMatchObject({ status: 502, body: { code: 'voice_provider_error' } });
    const hash = sha('badr|ary|v1|Chraibi');
    expect(await clips.get(A.companyId, hash)).toBeNull();
    const rows = await t.asAdmin((q) => q<{ cost: string; outcome: string }>(`SELECT cost_micro_usd::text AS cost, outcome FROM ai_calls WHERE ref LIKE $1`, [`%${hash}`]));
    expect(rows).toEqual([{ cost: '0', outcome: 'provider_error' }]);
    speech.fail = false;
    expect((await say(tok(A, 'owner'), { text: 'Chraibi', lang: 'ary' })).status).toBe(200);
    expect(speech.calls).toHaveLength(2);
  });
});

describe('at the same time', () => {
  it('two requests for the same new name -> one provider call, one cost row, both get the clip', async () => {
    speech.delayMs = 50;
    const [a, b] = await Promise.all([say(tok(A, 'owner'), { text: 'Ouazzani', lang: 'ary' }), say(tok(A, 'worker'), { text: 'Ouazzani', lang: 'ary' })]);
    expect([a.status, b.status]).toEqual([200, 200]);
    expect(a.bytes).toEqual(b.bytes);
    expect(speech.calls).toHaveLength(1);
    const hash = sha('badr|ary|v1|Ouazzani');
    const rows = await t.asAdmin((q) => q<{ n: number }>(`SELECT count(*)::int AS n FROM ai_calls WHERE ref LIKE $1`, [`%${hash}`]));
    expect(rows).toEqual([{ n: 1 }]);
  });
});

describe('a store failure after payment (review fix)', () => {
  it('the paid clip is still returned; the same name right after is 409 voice_name_busy, never paid twice', async () => {
    const put = clips.put;
    let tries = 0;
    clips.put = async () => { tries++; throw new Error('disk full'); };
    try {
      const first = await say(tok(A, 'owner'), { text: 'Bennani', lang: 'ary' });
      expect(first.status).toBe(200);
      expect(first.bytes?.length).toBeGreaterThan(0);
      expect(tries).toBe(2); // saved twice before giving up
      expect(await say(tok(A, 'worker'), { text: 'Bennani', lang: 'ary' })).toMatchObject({ status: 409, body: { code: 'voice_name_busy' } });
      expect(speech.calls).toHaveLength(1);
    } finally {
      clips.put = put;
    }
  });
});

