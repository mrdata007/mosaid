// 0111 voice names (plan docs/superpowers/plans/2026-11-18-voice-slice-6-names.md, spec §5, §9):
//   - app.voice_name_lookup: the company's voice, the name's hash (sha256 of voice|lang|pack|name),
//     'stored' (last_used_at moved) / 'missing' / 'off' (company switch); bad text -> invalid_input
//   - app.voice_name_begin: under the company's lock: a stored clip -> 'stored' (no row); over 30 a
//     minute / 300 a day -> 'rate_minute' / 'rate_day'; month's tts + stt + this cost over the cap ->
//     'budget'; else one pending ai_calls row (elevenlabs, tts, eleven_v4, characters)
//   - app.voice_name_finish: ok -> the clip row + outcome ok; failed -> cost 0, outcome
//     provider_error; only the caller's own pending call, once
//   - another company never sees the clip; app_user cannot write the tables nor call the helper
// Values are test values only.
import { createHash } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { seedCompany, type Role, type SeededCompany } from '../src/seed.js';
import { createTestDb, type TestDb, type UserCtx } from '../src/testing.js';

let t: TestDb;
let A: SeededCompany;
let B: SeededCompany;
let shopUser = '';

const CAP = 2_000_000;
const sha = (s: string) => createHash('sha256').update(s, 'utf8').digest('hex');

beforeAll(async () => {
  t = await createTestDb();
  A = await seedCompany(t, 'Noms A');
  B = await seedCompany(t, 'Noms B');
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

interface Lookup {
  status: string;
  company_id: string;
  voice: string;
  name_hash: string;
  file_path: string | null;
}
interface Begin extends Lookup {
  call_id: string | null;
}
const lookup = (who: UserCtx, text: string, lang = 'ary') =>
  t
    .asUser(who, (q) => q<Lookup>(`SELECT status, company_id::text AS company_id, voice, name_hash, file_path FROM app.voice_name_lookup($1, 'v1', $2)`, [lang, text]))
    .then((r) => r[0]!);
const begin = (who: UserCtx, text: string, cost: number, lang = 'ary', cap = CAP) =>
  t
    .asUser(who, (q) =>
      q<Begin>(
        `SELECT status, call_id::text AS call_id, company_id::text AS company_id, voice, name_hash, file_path FROM app.voice_name_begin($1, 'v1', $2, $3, $4)`,
        [lang, text, cost, cap],
      ),
    )
    .then((r) => r[0]!);
const finish = (who: UserCtx, callId: string, ok: boolean) => t.asUser(who, (q) => q('SELECT app.voice_name_finish($1::uuid, $2)', [callId, ok]));

interface Call {
  user_id: string;
  provider: string;
  kind: string;
  model: string;
  units: number;
  unit: string;
  cost_micro_usd: string;
  outcome: string;
  ref: string;
}
const call = (id: string) =>
  t.asAdmin((q) => q<Call>(`SELECT user_id::text AS user_id, provider, kind, model, units, unit, cost_micro_usd::text AS cost_micro_usd, outcome, ref FROM ai_calls WHERE id = $1`, [id])).then((r) => r[0]!);
const callCount = (co: SeededCompany) =>
  t.asAdmin((q) => q<{ n: number }>('SELECT count(*)::int AS n FROM ai_calls WHERE company_id = $1', [co.companyId])).then((r) => r[0]!.n);
const clearCalls = (co: SeededCompany) => t.asAdmin((q) => q('DELETE FROM ai_calls WHERE company_id = $1', [co.companyId]));
const addCalls = (co: SeededCompany, n: number, at: string, kind = 'tts', cost = 0) =>
  t.asAdmin((q) =>
    q(
      `INSERT INTO ai_calls (company_id, user_id, at, provider, kind, model, units, unit, cost_micro_usd, ref, outcome)
       SELECT $1, $2, ${at}, 'elevenlabs', $3, 'eleven_v4', 5, 'characters', $4, 'voice_name:test', 'ok' FROM generate_series(1, $5)`,
      [co.companyId, co.userIds.owner, kind, cost, n],
    ),
  );

describe('lookup', () => {
  it("the company's voice, the hash of voice|lang|pack|name, 'missing' before any clip", async () => {
    const r = await lookup(as(A, 'worker'), 'Benali');
    expect(r).toEqual({ status: 'missing', company_id: A.companyId, voice: 'badr', name_hash: sha('badr|ary|v1|Benali'), file_path: null });
    expect((await lookup(as(A, 'worker'), 'Benali', 'fr')).name_hash).toBe(sha('badr|fr|v1|Benali'));
    expect((await lookup(as(A, 'worker'), 'Hôtel Atlas')).name_hash).toBe(sha('badr|ary|v1|Hôtel Atlas'));
    expect((await lookup({ userId: shopUser, companyId: A.companyId }, 'Benali')).status).toBe('missing');
  });

  it('text not normalised, empty, > 60 characters, a line break, digits only, another language or pack -> invalid_input', async () => {
    const w = as(A, 'worker');
    for (const bad of ['', ' Benali', 'Benali ', 'Ben  ali', 'a'.repeat(61), 'Ben\nali', '12 34']) {
      await expect(lookup(w, bad), JSON.stringify(bad)).rejects.toThrow('invalid_input');
    }
    expect((await lookup(w, 'ب'.repeat(60))).status).toBe('missing');
    await expect(lookup(w, 'Benali', 'en')).rejects.toThrow('invalid_input');
    await expect(t.asUser(w, (q) => q(`SELECT * FROM app.voice_name_lookup('ary', 'v 1', 'Benali')`))).rejects.toThrow('invalid_input');
  });

  it("names switched off -> 'off' (lookup and begin), no row written", async () => {
    await t.asAdmin((q) => q('UPDATE companies SET voice_names = false WHERE id = $1', [A.companyId]));
    try {
      expect((await lookup(as(A, 'owner'), 'Benali')).status).toBe('off');
      expect((await begin(as(A, 'owner'), 'Benali', 480)).status).toBe('off');
      expect(await callCount(A)).toBe(0);
    } finally {
      await t.asAdmin((q) => q('UPDATE companies SET voice_names = true WHERE id = $1', [A.companyId]));
    }
  });
});

describe('begin and finish', () => {
  it('begin writes one pending row; finish ok stores the clip; then lookup and begin say stored', async () => {
    const r = await begin(as(A, 'ventes'), 'Benali', 480);
    expect(r).toMatchObject({ status: 'new', company_id: A.companyId, voice: 'badr', name_hash: sha('badr|ary|v1|Benali'), file_path: null });
    expect(await call(r.call_id!)).toEqual({
      user_id: A.userIds.ventes,
      provider: 'elevenlabs',
      kind: 'tts',
      model: 'eleven_v4',
      units: 6,
      unit: 'characters',
      cost_micro_usd: '480',
      outcome: 'pending',
      ref: `voice_name:badr:ary:v1:${r.name_hash}`,
    });
    // another member cannot close it, nor another company
    await expect(finish(as(A, 'worker'), r.call_id!, true)).rejects.toThrow('not_found');
    await expect(finish(as(B, 'ventes'), r.call_id!, true)).rejects.toThrow('not_found');
    await finish(as(A, 'ventes'), r.call_id!, true);
    expect((await call(r.call_id!)).outcome).toBe('ok');
    // once only
    await expect(finish(as(A, 'ventes'), r.call_id!, false)).rejects.toThrow('not_found');
    expect((await call(r.call_id!)).cost_micro_usd).toBe('480');

    const clip = await t.asAdmin((q) =>
      q<{ voice: string; lang: string; pack_version: string; characters: number; file_path: string }>(
        'SELECT voice, lang, pack_version, characters, file_path FROM voice_name_clips WHERE company_id = $1 AND name_hash = $2',
        [A.companyId, r.name_hash],
      ),
    );
    expect(clip).toEqual([{ voice: 'badr', lang: 'ary', pack_version: 'v1', characters: 6, file_path: `voice/${A.companyId}/${r.name_hash}.mp3` }]);

    await t.asAdmin((q) => q(`UPDATE voice_name_clips SET last_used_at = now() - interval '3 days' WHERE company_id = $1`, [A.companyId]));
    expect(await lookup(as(A, 'worker'), 'Benali')).toMatchObject({ status: 'stored', file_path: `voice/${A.companyId}/${r.name_hash}.mp3` });
    const used = await t.asAdmin((q) => q<{ fresh: boolean }>(`SELECT last_used_at > now() - interval '1 minute' AS fresh FROM voice_name_clips WHERE company_id = $1`, [A.companyId]));
    expect(used).toEqual([{ fresh: true }]);
    const before = await callCount(A);
    expect(await begin(as(A, 'worker'), 'Benali', 480)).toMatchObject({ status: 'stored', call_id: null, file_path: `voice/${A.companyId}/${r.name_hash}.mp3` });
    expect(await callCount(A)).toBe(before);

    // another language, another voice: another clip; B never sees A's
    expect((await lookup(as(A, 'worker'), 'Benali', 'fr')).status).toBe('missing');
    expect((await lookup(as(B, 'worker'), 'Benali')).status).toBe('missing');
    expect(await t.asUser(as(B, 'owner'), (q) => q('SELECT 1 FROM voice_name_clips'))).toEqual([]);
    await t.asAdmin((q) => q(`UPDATE companies SET voice = 'ghalia' WHERE id = $1`, [A.companyId]));
    try {
      const g = await lookup(as(A, 'worker'), 'Benali');
      expect(g).toMatchObject({ status: 'missing', voice: 'ghalia', name_hash: sha('ghalia|ary|v1|Benali') });
    } finally {
      await t.asAdmin((q) => q(`UPDATE companies SET voice = 'badr' WHERE id = $1`, [A.companyId]));
    }
  });

  it('the shop phone may begin; a failed call is reversed (cost 0, provider_error) and stores nothing', async () => {
    const shop = { userId: shopUser, companyId: A.companyId };
    const r = await begin(shop, 'Hôtel Atlas', 880);
    expect(r.status).toBe('new');
    await finish(shop, r.call_id!, false);
    expect(await call(r.call_id!)).toMatchObject({ cost_micro_usd: '0', outcome: 'provider_error', user_id: shopUser });
    expect((await lookup(shop, 'Hôtel Atlas')).status).toBe('missing');
  });

  it('bad cost or cap -> invalid_input', async () => {
    await expect(begin(as(A, 'owner'), 'Alami', -1)).rejects.toThrow('invalid_input');
    await expect(begin(as(A, 'owner'), 'Alami', 400, 'ary', 0)).rejects.toThrow('invalid_input');
  });
});

describe('budget (this Casablanca month, tts + stt, pending rows included)', () => {
  it("spend + this clip's cost over the cap -> 'budget', no row; exactly the cap passes", async () => {
    await clearCalls(A);
    const start = `(date_trunc('month', now() AT TIME ZONE 'Africa/Casablanca') AT TIME ZONE 'Africa/Casablanca')`;
    await addCalls(A, 1, 'now()', 'tts', 1_000_000);
    await addCalls(A, 1, 'now()', 'stt', 999_000);
    await addCalls(A, 1, 'now()', 'vision', 5_000_000);
    await addCalls(A, 1, `${start} - interval '1 minute'`, 'tts', 5_000_000);
    await addCalls(B, 1, 'now()', 'tts', 5_000_000);
    // 1 999 000 spent: 1 001 more is over, 1 000 is exactly the cap
    const n = await callCount(A);
    expect((await begin(as(A, 'owner'), 'Alami', 1001)).status).toBe('budget');
    expect(await callCount(A)).toBe(n);
    const ok = await begin(as(A, 'owner'), 'Alami', 1000);
    expect(ok.status).toBe('new');
    // the pending row counts: the next one is refused
    expect((await begin(as(A, 'owner'), 'Tazi', 1)).status).toBe('budget');
    // reversed -> its cost is free again
    await finish(as(A, 'owner'), ok.call_id!, false);
    expect((await begin(as(A, 'owner'), 'Tazi', 1)).status).toBe('new');
    // B is untouched by A's spend, A by B's
    expect((await begin(as(B, 'owner'), 'Alami', 1000)).status).toBe('budget');
    await clearCalls(A);
    await clearCalls(B);
  });
});

describe('rate limits (new names of the company)', () => {
  it("30 in the last minute -> 'rate_minute'; 300 in the last day -> 'rate_day'; older rows do not count", async () => {
    await clearCalls(A);
    await addCalls(A, 29, 'now()');
    expect((await begin(as(A, 'owner'), 'Name One', 0)).status).toBe('new');
    expect((await begin(as(A, 'owner'), 'Name Two', 0)).status).toBe('rate_minute');
    // other kinds and other companies do not count
    expect((await begin(as(B, 'owner'), 'Name Two', 0)).status).toBe('new');
    await clearCalls(A);
    await addCalls(A, 299, `now() - interval '2 hours'`);
    await addCalls(A, 50, `now() - interval '25 hours'`);
    await addCalls(A, 10, 'now()', 'stt');
    expect((await begin(as(A, 'owner'), 'Name Three', 0)).status).toBe('new');
    expect((await begin(as(A, 'owner'), 'Name Four', 0)).status).toBe('rate_day');
    await clearCalls(A);
    await clearCalls(B);
  });
});

describe('rights', () => {
  it('app_user writes neither table and cannot call the hash helper', async () => {
    const o = as(A, 'owner');
    await expect(
      t.asUser(o, (q) => q(`INSERT INTO voice_name_clips (company_id, voice, lang, pack_version, name_hash, characters, file_path) VALUES ($1, 'badr', 'ary', 'v1', $2, 1, 'f')`, [A.companyId, 'a'.repeat(64)])),
    ).rejects.toThrow(/permission denied/);
    await expect(t.asUser(o, (q) => q(`UPDATE ai_calls SET outcome = 'ok'`))).rejects.toThrow(/permission denied/);
    await expect(t.asUser(o, (q) => q(`SELECT app._voice_name_hash('badr', 'ary', 'v1', 'Benali')`))).rejects.toThrow(/permission denied/);
  });
});

describe('a paid call still pending (review fix)', () => {
  it("the same name while its call is pending -> 'busy', no second row; after 10 minutes it may be made again", async () => {
    await clearCalls(A);
    const first = await begin(as(A, 'owner'), 'Tazi', 400);
    expect(first.status).toBe('new');
    const again = await begin(as(A, 'owner'), 'Tazi', 400);
    expect(again.status).toBe('busy');
    expect(await callCount(A)).toBe(1);
    await t.asAdmin((q) => q(`UPDATE ai_calls SET at = now() - interval '11 minutes' WHERE id = $1`, [first.call_id]));
    expect((await begin(as(A, 'owner'), 'Tazi', 400)).status).toBe('new');
  });
});

