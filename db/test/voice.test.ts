// 0110 voice (plan docs/superpowers/plans/2026-11-18-voice-slice-4-settings.md):
//   - defaults: voice badr, language ary, names on, listening off; CHECKs refuse other values
//   - app.set_company_voice: owner only; app.set_my_voice_language: the caller's own membership,
//     never the shop account; neither column is writable directly
//   - app.voice_status: own language and consent; this Casablanca month's tts + stt spend, owner only
//   - RLS: no member writes on ai_calls / voice_name_clips / voice_consents; another company's rows
//     are invisible; only the owner reads ai_calls; a user sees only their own consent
// Values are test values only.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { ROLES, seedCompany, type Role, type SeededCompany } from '../src/seed.js';
import { createTestDb, type TestDb, type UserCtx } from '../src/testing.js';

let t: TestDb;
let A: SeededCompany;
let B: SeededCompany;
let shopUser = '';

const HASH = 'a'.repeat(64);

beforeAll(async () => {
  t = await createTestDb();
  A = await seedCompany(t, 'Voix A');
  B = await seedCompany(t, 'Voix B');
  await t.asAdmin(async (q) => {
    const u = await q<{ id: string }>(`INSERT INTO users (display_name, is_shop_account) VALUES ('shop A', true) RETURNING id::text AS id`);
    shopUser = u[0]!.id;
    await q('INSERT INTO memberships (company_id, user_id, role_id) VALUES ($1, $2, $3)', [A.companyId, shopUser, A.roleIds.worker]);
  });
});
afterAll(async () => {
  await t.db.close();
});

const as = (co: SeededCompany, role: Role): UserCtx => ({ userId: co.userIds[role], companyId: co.companyId });

interface Status {
  voice: string;
  language: string;
  names: boolean;
  listening: boolean;
  consented: boolean;
  spent_micro_usd: string | null;
}
const status = (who: UserCtx) =>
  t.asUser(who, (q) => q<Status>('SELECT voice, language, names, listening, consented, spent_micro_usd::text AS spent_micro_usd FROM app.voice_status()')).then((r) => r[0]!);

const addCall = (co: SeededCompany, kind: string, cost: number, at = 'now()', unit = 'characters') =>
  t.asAdmin((q) =>
    q(
      `INSERT INTO ai_calls (company_id, user_id, at, provider, kind, model, units, unit, cost_micro_usd, outcome)
       VALUES ($1, $2, ${at}, 'elevenlabs', $3, 'eleven_v4', 10, $4, $5, 'ok')`,
      [co.companyId, co.userIds.owner, kind, unit, cost],
    ),
  );

describe('defaults and CHECKs', () => {
  it('a new company speaks with Badr, names on, listening off; every member in Darija', async () => {
    const c = await t.asAdmin((q) => q<{ voice: string; voice_names: boolean; voice_listening: boolean }>('SELECT voice, voice_names, voice_listening FROM companies WHERE id = $1', [A.companyId]));
    expect(c[0]).toEqual({ voice: 'badr', voice_names: true, voice_listening: false });
    const m = await t.asAdmin((q) => q<{ l: string }>('SELECT DISTINCT voice_language AS l FROM memberships WHERE company_id = $1', [A.companyId]));
    expect(m).toEqual([{ l: 'ary' }]);
  });

  it('other values are refused by the database', async () => {
    await expect(t.asAdmin((q) => q(`UPDATE companies SET voice = 'other' WHERE id = $1`, [A.companyId]))).rejects.toThrow(/check/i);
    await expect(t.asAdmin((q) => q(`UPDATE memberships SET voice_language = 'en' WHERE company_id = $1`, [A.companyId]))).rejects.toThrow(/check/i);
    await expect(addCall(A, 'music', 1)).rejects.toThrow(/check/i);
    await expect(addCall(A, 'tts', -1)).rejects.toThrow(/check/i);
    await expect(addCall(A, 'tts', 1, 'now()', 'bytes')).rejects.toThrow(/check/i);
    await expect(
      t.asAdmin((q) =>
        q(`INSERT INTO ai_calls (company_id, provider, kind, model, units, unit, cost_micro_usd, outcome) VALUES ($1, 'x', 'tts', 'm', 1, 'characters', 1, 'Not OK!')`, [A.companyId]),
      ),
    ).rejects.toThrow(/check/i);
    await expect(
      t.asAdmin((q) =>
        q(`INSERT INTO voice_name_clips (company_id, voice, lang, pack_version, name_hash, characters, file_path) VALUES ($1, 'badr', 'ary', 'v1', 'xyz', 5, 'f')`, [A.companyId]),
      ),
    ).rejects.toThrow(/check/i);
  });
});

describe('company voice: owner only', () => {
  it('owner sets badr (the only voice); ghalia is refused; every other role -> forbidden_role; bad value -> invalid_input', async () => {
    await expect(t.asUser(as(A, 'owner'), (q) => q(`SELECT app.set_company_voice('ghalia')`))).rejects.toThrow('invalid_input');
    await t.asUser(as(A, 'owner'), (q) => q(`SELECT app.set_company_voice('badr')`));
    expect((await status(as(A, 'worker'))).voice).toBe('badr');
    expect((await status(as(B, 'worker'))).voice).toBe('badr');
    for (const r of ROLES.filter((x) => x !== 'owner')) {
      await expect(t.asUser(as(A, r), (q) => q(`SELECT app.set_company_voice('badr')`)), r).rejects.toThrow('forbidden_role');
    }
    await expect(t.asUser(as(A, 'owner'), (q) => q(`SELECT app.set_company_voice('other')`))).rejects.toThrow('invalid_input');
    await expect(t.asUser(as(A, 'owner'), (q) => q(`SELECT app.set_company_voice(NULL)`))).rejects.toThrow('invalid_input');
    await t.asUser(as(A, 'owner'), (q) => q(`SELECT app.set_company_voice('badr')`));
    expect((await status(as(A, 'owner'))).voice).toBe('badr');
  });

  it('nobody writes the voice columns directly', async () => {
    await expect(t.asUser(as(A, 'owner'), (q) => q(`UPDATE companies SET voice = 'ghalia' WHERE id = $1`, [A.companyId]))).rejects.toThrow(/permission denied/);
    await expect(t.asUser(as(A, 'owner'), (q) => q(`UPDATE companies SET voice_listening = true WHERE id = $1`, [A.companyId]))).rejects.toThrow(/permission denied/);
    await expect(
      t.asUser(as(A, 'owner'), (q) => q(`UPDATE memberships SET voice_language = 'fr' WHERE company_id = $1`, [A.companyId])),
    ).rejects.toThrow(/permission denied/);
  });
});

describe('own language', () => {
  it('every role sets its own language, and only its own', async () => {
    for (const r of ROLES) {
      await t.asUser(as(A, r), (q) => q(`SELECT app.set_my_voice_language('fr')`));
      expect((await status(as(A, r))).language, r).toBe('fr');
    }
    // B untouched.
    expect((await status(as(B, 'worker'))).language).toBe('ary');
    await t.asUser(as(A, 'ventes'), (q) => q(`SELECT app.set_my_voice_language('ary')`));
    expect((await status(as(A, 'ventes'))).language).toBe('ary');
    expect((await status(as(A, 'finance'))).language).toBe('fr');
  });

  it('bad value -> invalid_input; the shop account -> forbidden_role', async () => {
    await expect(t.asUser(as(A, 'worker'), (q) => q(`SELECT app.set_my_voice_language('en')`))).rejects.toThrow('invalid_input');
    await expect(t.asUser({ userId: shopUser, companyId: A.companyId }, (q) => q(`SELECT app.set_my_voice_language('fr')`))).rejects.toThrow('forbidden_role');
    // The shop phone still reads the status.
    expect((await status({ userId: shopUser, companyId: A.companyId })).language).toBe('ary');
  });
});

describe('voice spend (owner only)', () => {
  it('sums this Casablanca month, kinds tts + stt only; null for every other role', async () => {
    const start = `(date_trunc('month', now() AT TIME ZONE 'Africa/Casablanca') AT TIME ZONE 'Africa/Casablanca')`;
    const before = Number((await status(as(A, 'owner'))).spent_micro_usd);
    await addCall(A, 'tts', 100);
    await addCall(A, 'stt', 20, 'now()', 'seconds');
    await addCall(A, 'vision', 5000, 'now()', 'tokens');
    await addCall(A, 'chat', 7000, 'now()', 'tokens');
    await addCall(A, 'tts', 3, `${start} + interval '30 minutes'`);
    await addCall(A, 'tts', 900, `${start} - interval '30 minutes'`);
    await addCall(A, 'tts', 800, `${start} + interval '1 month' + interval '1 minute'`);
    await addCall(B, 'tts', 4000);
    expect(Number((await status(as(A, 'owner'))).spent_micro_usd) - before).toBe(123);
    for (const r of ROLES.filter((x) => x !== 'owner')) expect((await status(as(A, r))).spent_micro_usd, r).toBeNull();
  });
});

describe('RLS', () => {
  it('members cannot write ai_calls, voice_name_clips or voice_consents', async () => {
    const owner = as(A, 'owner');
    await expect(
      t.asUser(owner, (q) =>
        q(`INSERT INTO ai_calls (company_id, provider, kind, model, units, unit, cost_micro_usd, outcome) VALUES ($1, 'x', 'tts', 'm', 1, 'characters', 1, 'ok')`, [A.companyId]),
      ),
    ).rejects.toThrow(/permission denied/);
    await expect(t.asUser(owner, (q) => q(`UPDATE ai_calls SET cost_micro_usd = 0`))).rejects.toThrow(/permission denied/);
    await expect(
      t.asUser(owner, (q) =>
        q(`INSERT INTO voice_name_clips (company_id, voice, lang, pack_version, name_hash, characters, file_path) VALUES ($1, 'badr', 'ary', 'v1', $2, 5, 'f')`, [A.companyId, HASH]),
      ),
    ).rejects.toThrow(/permission denied/);
    await expect(t.asUser(owner, (q) => q(`UPDATE voice_name_clips SET characters = 1`))).rejects.toThrow(/permission denied/);
    await expect(
      t.asUser(owner, (q) => q(`INSERT INTO voice_consents (company_id, user_id, text_version) VALUES ($1, $2, 'v1')`, [A.companyId, A.userIds.owner])),
    ).rejects.toThrow(/permission denied/);
    await expect(t.asUser(owner, (q) => q(`UPDATE voice_consents SET withdrawn_at = now()`))).rejects.toThrow(/permission denied/);
  });

  it("another company's rows are invisible; only the owner reads ai_calls", async () => {
    await t.asAdmin(async (q) => {
      for (const co of [A, B]) {
        await q(`INSERT INTO voice_name_clips (company_id, voice, lang, pack_version, name_hash, characters, file_path) VALUES ($1, 'badr', 'ary', 'v1', $2, 6, 'voice/x.mp3')`, [co.companyId, HASH]);
      }
    });
    const count = (who: UserCtx, table: string) => t.asUser(who, (q) => q<{ n: number; other: number }>(`SELECT count(*)::int AS n, count(*) FILTER (WHERE company_id <> $1)::int AS other FROM ${table}`, [who.companyId])).then((r) => r[0]!);
    for (const table of ['ai_calls', 'voice_name_clips', 'voice_consents']) {
      expect((await count(as(A, 'owner'), table)).other, table).toBe(0);
    }
    expect((await count(as(A, 'owner'), 'ai_calls')).n).toBeGreaterThan(0);
    expect((await count(as(A, 'worker'), 'voice_name_clips')).n).toBe(1);
    for (const r of ROLES.filter((x) => x !== 'owner')) expect((await count(as(A, r), 'ai_calls')).n, r).toBe(0);
  });

  it('a user sees only their own consent; status says consented until withdrawn', async () => {
    await t.asAdmin(async (q) => {
      await q(`INSERT INTO voice_consents (company_id, user_id, text_version) VALUES ($1, $2, 'v1'), ($1, $3, 'v1')`, [A.companyId, A.userIds.owner, A.userIds.worker]);
    });
    const mine = (who: UserCtx) => t.asUser(who, (q) => q<{ u: string }>('SELECT user_id::text AS u FROM voice_consents'));
    expect(await mine(as(A, 'owner'))).toEqual([{ u: A.userIds.owner }]);
    expect(await mine(as(A, 'worker'))).toEqual([{ u: A.userIds.worker }]);
    expect(await mine(as(A, 'admin'))).toEqual([]);
    expect((await status(as(A, 'worker'))).consented).toBe(true);
    expect((await status(as(A, 'admin'))).consented).toBe(false);
    await t.asAdmin((q) => q('UPDATE voice_consents SET withdrawn_at = now() WHERE company_id = $1 AND user_id = $2', [A.companyId, A.userIds.worker]));
    expect((await status(as(A, 'worker'))).consented).toBe(false);
  });

  it('a consent needs a membership of that company (composite FK)', async () => {
    await expect(
      t.asAdmin((q) => q(`INSERT INTO voice_consents (company_id, user_id, text_version) VALUES ($1, $2, 'v1')`, [A.companyId, B.userIds.worker])),
    ).rejects.toThrow(/foreign key/);
  });
});
