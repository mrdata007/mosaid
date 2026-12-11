// 1130-1131: in-app acceptance of Mosaid's documents.
//   - no migration publishes a text: on a fresh server the gate is empty and the AI / voice wall is closed for every
//     company; the DRAFT texts are files under docs/legal/drafts (fr + ar), marked PROJET, never claiming CNDP or a
//     certification. This test publishes its own fixture texts.
//   - texts and acceptances are immutable (no update / delete / truncate, the migration login included)
//   - publishing: next version only, both languages, migration login only; ai_data is owner-only and has a pop-up
//     text (the others none); the hash covers title, summary, checkbox label, pop-up and body
//   - the gate (app.terms_pending): owner-only kinds for the owner only, latest version, gone once accepted,
//     back when a new version is published; nothing for the shop account; refused through a connector channel
//   - app.terms_status: the company's name, owner or not, the wall
//   - app.terms_accept: the exact text (sha256), the latest version, owner-only kinds by the owner; once
//   - RLS: a person reads their own acceptances, the owner the company's; another company none; never the device
//     or the IP hash through a direct SELECT
//   - the AI / voice wall (1131): no budget reserve (text chat begin refused), no new voice name, no connector, until the
//     owner accepts the latest ai_data text; a new ai_data version closes it again; accepting puts the inbox items
//     set aside as not_read 'ai_data_off' back in the reading queue
// Values are test values only.
import { createHash } from 'node:crypto';
import { readdirSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { SEED_DISPLAY_NAMES, seedCompany, type Role, type SeededCompany } from '../src/seed.js';
import { createTestDb, type TestDb, type UserCtx } from '../src/testing.js';

let t: TestDb;
let A: SeededCompany; // wall closed: nobody accepted anything
let B: SeededCompany; // seeded as usual (owner accepted ai_data)
let shopUser = '';
let empty: { pending: unknown[]; wall: boolean; voice: string; reserve: string } | undefined;
const DRAFTS = fileURLToPath(new URL('../../docs/legal/drafts/', import.meta.url));

const as = (co: SeededCompany, role: Role): UserCtx => ({ userId: co.userIds[role], companyId: co.companyId, deviceId: co.deviceId });
const sha = (s: string) => createHash('sha256').update(s, 'utf8').digest('hex');

interface Doc {
  kind: string;
  version: number;
  lang: string;
  required_for: string;
  draft: boolean;
  title: string;
  summary: string;
  checkbox_label: string;
  popup: string | null;
  body: string;
  body_sha256: string;
}
const pending = (who: UserCtx) => t.asUser(who, (q) => q<Doc>(`SELECT * FROM app.terms_pending()`));
const kinds = (rows: Doc[]) => [...new Set(rows.map((r) => r.kind))];
const accept = (who: UserCtx, d: Pick<Doc, 'kind' | 'version' | 'lang' | 'body_sha256'>, ip: string | null = sha('ip')) =>
  t.asUser(who, (q) => q<{ ok: boolean }>(`SELECT app.terms_accept($1, $2, $3, $4, $5) AS ok`, [d.kind, d.version, d.lang, d.body_sha256, ip])).then((r) => r[0]!.ok);
const wallOpen = (co: SeededCompany) =>
  t.asAdmin((q) => q<{ ok: boolean }>(`SELECT app._terms_ai_data_ok($1) AS ok`, [co.companyId])).then((r) => r[0]!.ok);
const latest = async (kind: string, lang = 'fr') =>
  (await t.asAdmin((q) => q<Doc>(`SELECT * FROM terms_documents WHERE kind = $1 AND lang = $2 ORDER BY version DESC LIMIT 1`, [kind, lang])))[0]!;
/** Fixture text of one language; popup only for ai_data unless forced. */
const text = (kind: string, version: number, lang: 'fr' | 'ar', popup = kind === 'ai_data') => ({
  title: lang === 'fr' ? `Titre ${kind} v${version}` : `عنوان ${kind} ${version}`,
  summary: lang === 'fr' ? `Résumé ${kind}` : `ملخص ${kind}`,
  checkbox: lang === 'fr' ? `J'accepte ${kind}` : `أوافق ${kind}`,
  ...(popup ? { popup: lang === 'fr' ? 'Activer ?' : 'تفعيل؟' } : {}),
  body: lang === 'fr' ? 'Texte FR' : 'نص AR',
});
const publish = (kind: string, version: number, requiredFor = 'member', fr: object = text(kind, version, 'fr'), ar: object = text(kind, version, 'ar')) =>
  t.asAdmin((q) => q(`SELECT app.admin_publish_terms($1, $2, $3, false, $4::jsonb, $5::jsonb)`, [kind, version, requiredFor, JSON.stringify(fr), JSON.stringify(ar)]));

beforeAll(async () => {
  t = await createTestDb();
  A = await seedCompany(t, 'Termes A', { acceptAiData: false });
  // what a fresh server looks like: nothing published
  empty = {
    pending: await pending(as(A, 'owner')),
    wall: await wallOpen(A),
    voice: (await t.asUser(as(A, 'owner'), (q) => q<{ status: string }>(`SELECT status FROM app.voice_name_begin('ary', 'v1', 'Karim', 10, 2000000)`)))[0]!.status,
    reserve: await t.asAdmin(async (q) => {
      await q(`SELECT set_config('app.company_id', $1, true), set_config('app.user_id', $2, true)`, [A.companyId, A.userIds.owner]);
      await q(`SELECT app._ai_budget_reserve('text_chat', 'gemini-4-neon')`);
      return 'ok';
    }).catch((e: Error) => e.message),
  };
  // the test's own fixture texts, version 1 of each kind
  await publish('cgu', 1, 'owner');
  await publish('privacy', 1);
  await publish('guidelines', 1);
  await publish('ai_data', 1, 'owner');
  B = await seedCompany(t, 'Termes B');
  await t.asAdmin(async (q) => {
    const u = await q<{ id: string }>(`INSERT INTO users (display_name, is_shop_account) VALUES ('shop A', true) RETURNING id::text AS id`);
    shopUser = u[0]!.id;
    await q('INSERT INTO memberships (company_id, user_id, role_id) VALUES ($1, $2, $3)', [A.companyId, shopUser, A.roleIds.worker]);
  });
}, 600_000);
afterAll(async () => {
  await t?.db.close();
});

describe('nothing published by the migrations', () => {
  it('a fresh server: empty gate, AI / voice wall closed (no ai_data text yet), plain refusals', () => {
    expect(empty).toEqual({ pending: [], wall: false, voice: 'off', reserve: 'ai_data_not_accepted' });
  });

  it('the DRAFT texts are files for the lawyer: fr + ar of the four kinds, marked PROJET, no CNDP or certification claim', () => {
    const files = readdirSync(DRAFTS).filter((f) => f.endsWith('.md') && f !== 'README.md').sort();
    expect(files).toEqual(['ai_data-ar.md', 'ai_data-fr.md', 'cgu-ar.md', 'cgu-fr.md', 'guidelines-ar.md', 'guidelines-fr.md', 'privacy-ar.md', 'privacy-fr.md']);
    for (const f of files) {
      const body = readFileSync(DRAFTS + f, 'utf8');
      expect(body).toContain(f.endsWith('-fr.md') ? 'Projet — à faire relire par un avocat' : 'مشروع — يجب أن يراجعه محامٍ');
      expect(body).not.toMatch(/CNDP|certifi|conforme|agréé|09-08/i);
    }
  });

  it('the hash is the database\'s own, over title, summary, checkbox label, pop-up and body', async () => {
    const rows = await t.asAdmin((q) => q<Doc>(`SELECT * FROM terms_documents`));
    expect(rows).toHaveLength(8);
    for (const r of rows) {
      const shown = [r.title, r.summary, r.checkbox_label, ...(r.popup === null ? [] : [r.popup]), r.body].join('\n\n');
      expect(r.body_sha256).toBe(sha(shown));
      expect(r.popup === null).toBe(r.kind !== 'ai_data');
    }
  });
});

describe('1130 immutability and publishing', () => {
  it('texts and acceptances refuse update, delete and truncate for every role, the migration login included', async () => {
    await expect(t.asAdmin((q) => q(`UPDATE terms_documents SET body = 'x' WHERE kind = 'cgu'`))).rejects.toThrow(/immutable_row/);
    await expect(t.asAdmin((q) => q(`DELETE FROM terms_documents WHERE kind = 'cgu'`))).rejects.toThrow(/immutable_row/);
    await expect(t.asAdmin((q) => q(`TRUNCATE terms_documents CASCADE`))).rejects.toThrow(/immutable_row/);
    await expect(t.asAdmin((q) => q(`UPDATE terms_acceptances SET lang = 'ar'`))).rejects.toThrow(/immutable_row/);
    await expect(t.asAdmin((q) => q(`DELETE FROM terms_acceptances`))).rejects.toThrow(/immutable_row/);
    await expect(t.asAdmin((q) => q(`TRUNCATE terms_acceptances`))).rejects.toThrow(/immutable_row/);
    // app_user: no grant at all on the texts; on the acceptances never the device or the IP hash
    await expect(t.asUser(as(A, 'owner'), (q) => q(`SELECT 1 FROM terms_documents`))).rejects.toThrow(/permission denied/);
    await expect(t.asUser(as(A, 'owner'), (q) => q(`SELECT ip_hash FROM terms_acceptances`))).rejects.toThrow(/permission denied/);
    await expect(t.asUser(as(A, 'owner'), (q) => q(`SELECT device_id FROM terms_acceptances`))).rejects.toThrow(/permission denied/);
    await expect(t.asUser(as(A, 'owner'), (q) => q(`SELECT * FROM terms_acceptances`))).rejects.toThrow(/permission denied/);
    await expect(t.asUser(as(A, 'owner'), (q) => q(`INSERT INTO terms_acceptances (company_id, user_id, kind, version, lang, text_sha256)
      VALUES ($1, $2, 'cgu', 1, 'fr', $3)`, [A.companyId, A.userIds.owner, sha('x')]))).rejects.toThrow(/permission denied/);
  });

  it('publishing: the next version only, both languages complete, ai_data owner-only with a pop-up; app_user cannot publish', async () => {
    await expect(publish('privacy', 1)).rejects.toThrow(/terms_outdated/);
    await expect(publish('privacy', 3)).rejects.toThrow(/terms_outdated/);
    await expect(publish('ai_data', 2, 'member')).rejects.toThrow(/invalid_input/);
    await expect(publish('other', 1)).rejects.toThrow(/invalid_input/);
    await expect(publish('ai_data', 2, 'owner', text('ai_data', 2, 'fr', false))).rejects.toThrow(/invalid_input/); // no pop-up
    await expect(publish('privacy', 2, 'member', text('privacy', 2, 'fr', true))).rejects.toThrow(/invalid_input/); // pop-up on privacy
    await expect(publish('privacy', 2, 'member', { ...text('privacy', 2, 'fr'), summary: ' ' })).rejects.toThrow(/invalid_input/);
    await expect(publish('privacy', 2, 'member', { ...text('privacy', 2, 'fr'), extra: 'x' })).rejects.toThrow(/invalid_input/);
    await expect(t.asUser(as(A, 'owner'), (q) => q(`SELECT app.admin_publish_terms('privacy', 2, 'member', false, '{}'::jsonb, '{}'::jsonb)`)))
      .rejects.toThrow(/permission denied/);
  });
});

describe('1130 the gate and the acceptance', () => {
  it('the owner sees the four kinds, a staff member only the "member" ones, the shop account nothing', async () => {
    const owner = await pending(as(A, 'owner'));
    expect(kinds(owner)).toEqual(['cgu', 'privacy', 'guidelines', 'ai_data']);
    expect(owner).toHaveLength(8); // fr + ar each
    expect(owner.find((d) => d.kind === 'ai_data' && d.lang === 'ar')).toMatchObject({ summary: 'ملخص ai_data', checkbox_label: 'أوافق ai_data', popup: 'تفعيل؟' });
    expect(kinds(await pending(as(A, 'worker')))).toEqual(['privacy', 'guidelines']);
    expect(kinds(await pending(as(A, 'admin')))).toEqual(['privacy', 'guidelines']);
    expect(await pending({ userId: shopUser, companyId: A.companyId })).toEqual([]);
  });

  it('terms_status: the company, owner or not, the wall', async () => {
    const st = (who: UserCtx) => t.asUser(who, (q) => q<{ s: unknown }>(`SELECT app.terms_status() AS s`)).then((r) => r[0]!.s);
    expect(await st(as(A, 'owner'))).toEqual({ company: 'Termes A', is_owner: true, ai_data_on: false });
    expect(await st(as(A, 'worker'))).toEqual({ company: 'Termes A', is_owner: false, ai_data_on: false });
    expect(await st(as(B, 'worker'))).toEqual({ company: 'Termes B', is_owner: false, ai_data_on: true });
  });

  it('refused through an AI channel', async () => {
    await expect(t.asUser(as(A, 'owner'), async (q) => {
      await q(`SELECT set_config('app.ai_channel', '1', true)`);
      return q(`SELECT * FROM app.terms_pending()`);
    })).rejects.toThrow(/forbidden_role/);
  });

  it('accept: the exact text of the latest version, owner-only kinds by the owner, once; then gone from the gate', async () => {
    const cgu = await latest('cgu');
    const guide = await latest('guidelines', 'ar');
    // a staff member cannot accept the owner's CGU
    await expect(accept(as(A, 'worker'), cgu)).rejects.toThrow(/forbidden_role/);
    // another text than the one stored
    await expect(accept(as(A, 'worker'), { ...guide, body_sha256: sha('autre texte') })).rejects.toThrow(/terms_outdated/);
    await expect(accept(as(A, 'worker'), { ...guide, version: 99 })).rejects.toThrow(/not_found/);
    await expect(accept(as(A, 'worker'), guide, 'not-a-hash')).rejects.toThrow(/invalid_input/);
    await expect(accept({ userId: shopUser, companyId: A.companyId }, guide)).rejects.toThrow(/forbidden_role/);

    expect(await accept(as(A, 'worker'), guide)).toBe(true);
    expect(await accept(as(A, 'worker'), guide)).toBe(false); // once
    expect(kinds(await pending(as(A, 'worker')))).toEqual(['privacy']);
    // the owner's gate is per person
    expect(kinds(await pending(as(A, 'owner')))).toEqual(['cgu', 'privacy', 'guidelines', 'ai_data']);

    const row = (await t.asAdmin((q) => q<{ lang: string; device_id: string | null; ip_hash: string; text_sha256: string }>(
      `SELECT lang, device_id::text AS device_id, ip_hash, text_sha256 FROM terms_acceptances WHERE company_id = $1 AND user_id = $2`,
      [A.companyId, A.userIds.worker])))[0]!;
    expect(row).toEqual({ lang: 'ar', device_id: A.deviceId, ip_hash: sha('ip'), text_sha256: guide.body_sha256 });
    // masked audit
    const audit = (await t.asAdmin((q) => q<{ new_row: Record<string, unknown> }>(
      `SELECT new_row FROM audit_log WHERE company_id = $1 AND table_name = 'terms_acceptances'`, [A.companyId])))[0]!;
    expect(audit.new_row).toMatchObject({ kind: 'guidelines', ip_hash: '[masqué]', device_id: '[masqué]' });
  });

  it('a new version brings the document back to the gate; the old version can no longer be accepted', async () => {
    const v1 = await latest('privacy');
    expect(await accept(as(A, 'checker'), v1)).toBe(true);
    expect(kinds(await pending(as(A, 'checker')))).toEqual(['guidelines']);
    await publish('privacy', 2);
    expect(kinds(await pending(as(A, 'checker')))).toEqual(['privacy', 'guidelines']);
    await expect(accept(as(A, 'worker'), v1)).rejects.toThrow(/terms_outdated/);
    const v2 = await latest('privacy');
    expect(v2.version).toBe(2);
    expect(await accept(as(A, 'checker'), v2)).toBe(true);
  });

  it('RLS and overview: a person reads their own acceptances, the owner the company, another company none', async () => {
    const cols = 'user_id::text AS user_id';
    const mine = await t.asUser(as(A, 'worker'), (q) => q<{ user_id: string }>(`SELECT ${cols} FROM terms_acceptances`));
    expect(new Set(mine.map((r) => r.user_id))).toEqual(new Set([A.userIds.worker]));
    const all = await t.asUser(as(A, 'owner'), (q) => q<{ user_id: string }>(`SELECT ${cols} FROM terms_acceptances`));
    expect(new Set(all.map((r) => r.user_id))).toEqual(new Set([A.userIds.worker, A.userIds.checker]));
    expect(await t.asUser(as(B, 'owner'), (q) => q(`SELECT 1 FROM terms_acceptances WHERE company_id = $1`, [A.companyId]))).toEqual([]);

    const ov = (await t.asUser(as(A, 'owner'), (q) => q<{ o: { ai_data_on: boolean; is_owner: boolean; acceptances: { kind: string; name: string }[]; documents: { kind: string }[] } }>(
      `SELECT app.terms_overview() AS o`)))[0]!.o;
    expect(ov.ai_data_on).toBe(false);
    expect(ov.is_owner).toBe(true);
    expect(ov.acceptances.length).toBe(3);
    expect(JSON.stringify(ov)).not.toMatch(/ip_hash|device/);
    const wv = (await t.asUser(as(A, 'worker'), (q) => q<{ o: { is_owner: boolean; acceptances: { name: string }[] } }>(`SELECT app.terms_overview() AS o`)))[0]!.o;
    expect(wv.is_owner).toBe(false);
    expect(wv.acceptances.map((a) => a.name)).toEqual([SEED_DISPLAY_NAMES.worker]);

    const shown = await t.asUser(as(A, 'worker'), (q) => q<Doc>(`SELECT * FROM app.terms_text('cgu', 1, 'ar')`));
    expect(shown[0]).toMatchObject({ title: 'عنوان cgu 1', summary: 'ملخص cgu', checkbox_label: 'أوافق cgu', popup: null });
    await expect(t.asUser(as(A, 'worker'), (q) => q(`SELECT * FROM app.terms_text('cgu', 9, 'fr')`))).rejects.toThrow(/not_found/);
  });
});

describe('1131 the AI / voice wall', () => {
  const voiceBegin = (co: SeededCompany) =>
    t.asUser(as(co, 'owner'), (q) => q<{ status: string }>(`SELECT status FROM app.voice_name_begin('ary', 'v1', 'Karim', 10, 2000000)`)).then((r) => r[0]!.status);

  it('the seeded company B is open; A stays closed until its owner accepts ai_data', async () => {
    expect(await wallOpen(B)).toBe(true);
    expect(await wallOpen(A)).toBe(false);
    // _ai_budget_reserve is internal: the paid begin functions call it as the definer
    await expect(t.asAdmin(async (q) => {
      await q(`SELECT set_config('app.company_id', $1, true), set_config('app.user_id', $2, true)`, [A.companyId, A.userIds.owner]);
      return q(`SELECT app._ai_budget_reserve('text_chat', 'gemini-4-neon')`);
    })).rejects.toThrow(/ai_data_not_accepted/);
    await t.asAdmin(async (q) => {
      await q(`SELECT set_config('app.company_id', $1, true), set_config('app.user_id', $2, true)`, [B.companyId, B.userIds.owner]);
      return q(`SELECT app._ai_budget_reserve('text_chat', 'gemini-4-neon')`);
    });
    expect(await voiceBegin(A)).toBe('off');
    expect(await voiceBegin(B)).toBe('new');
    // the paid begin of the text chat (0850) refuses before anything is spent
    await t.asAdmin((q) => q(`UPDATE companies SET text_chat = true, text_chat_notice = 'v1' WHERE id = $1`, [A.companyId]));
    await expect(t.asUser(as(A, 'owner'), (q) => q(`SELECT * FROM app.text_chat_begin('gemini-4-neon', 8, 300)`))).rejects.toThrow(/ai_data_not_accepted/);
  });

  it('only the owner can open it; accepting opens it and re-queues the inbox items set aside; a new version closes it again', async () => {
    const ai = await latest('ai_data', 'ar');
    const [setAside, otherReason] = await t.asAdmin(async (q) => {
      const ins = (reason: string) => q<{ id: string }>(
        `INSERT INTO public.inbox_items (company_id, channel, status, check_reason, sender_user_id, client_event_id, attempts, next_attempt_at)
         VALUES ($1, 'upload', 'not_read', $3, $2, gen_random_uuid(), 2, NULL) RETURNING id::text AS id`, [A.companyId, A.userIds.owner, reason]);
      return [(await ins('ai_data_off'))[0]!.id, (await ins('ai_budget'))[0]!.id];
    });
    const item = (id: string) => t.asAdmin((q) => q<{ status: string; check_reason: string | null; attempts: number; queued: boolean }>(
      `SELECT status, check_reason, attempts, next_attempt_at IS NOT NULL AS queued FROM inbox_items WHERE id = $1`, [id])).then((r) => r[0]!);

    await expect(accept(as(A, 'admin'), ai)).rejects.toThrow(/forbidden_role/);
    expect(await wallOpen(A)).toBe(false);
    expect(await item(setAside!)).toEqual({ status: 'not_read', check_reason: 'ai_data_off', attempts: 2, queued: false });
    expect(await accept(as(A, 'owner'), ai)).toBe(true);
    expect(await wallOpen(A)).toBe(true);
    expect(await item(setAside!)).toEqual({ status: 'received', check_reason: null, attempts: 0, queued: true });
    expect(await item(otherReason!)).toEqual({ status: 'not_read', check_reason: 'ai_budget', attempts: 2, queued: false });
    expect(await voiceBegin(A)).toBe('new');
    expect(kinds(await pending(as(A, 'owner')))).toEqual(['cgu', 'privacy', 'guidelines']);

    await publish('ai_data', 2, 'owner');
    expect(await wallOpen(A)).toBe(false);
    expect(await wallOpen(B)).toBe(false);
    expect(kinds(await pending(as(A, 'owner')))).toContain('ai_data');
    const v2 = await latest('ai_data');
    expect(await accept(as(A, 'owner'), v2)).toBe(true);
    expect(await wallOpen(A)).toBe(true);
  });

  it('an owner who left the company no longer keeps the wall open (the new owner must accept)', async () => {
    const v2 = await latest('ai_data');
    expect(await accept(as(B, 'owner'), v2)).toBe(true);
    expect(await wallOpen(B)).toBe(true);
    // 1085/1086: one owner at every instant, so the owner seat moves through the owner transfer (request by the
    // owner, accepted by the new owner, who has a PIN and a phone); then the one who accepted is switched off.
    await t.asAdmin((q) =>
      q(
        `INSERT INTO auth.credentials (user_id, phone_e164, pin_hash, pin_salt, pin_set_at, email, email_verified_at)
         VALUES ($1, '+212690000431', 'scrypt$h', 's', now(), 'n-' || md5(random()::text) || '@example.test', now())
         ON CONFLICT (user_id) DO UPDATE SET email = coalesce(auth.credentials.email, EXCLUDED.email), email_verified_at = now(), phone_e164 = coalesce(auth.credentials.phone_e164, '+212690000431'),
           pin_hash = 'scrypt$h', pin_salt = 's', pin_set_at = now()`,
        [B.userIds.office],
      ),
    );
    const [req] = await t.asUser(as(B, 'owner'), (q) =>
      q<{ id: string }>('SELECT app.request_owner_transfer($1, $2)::text AS id', [B.userIds.office, B.roleIds.admin]),
    );
    await t.asUser(as(B, 'office'), (q) => q('SELECT app.confirm_owner_transfer($1)', [req!.id]));
    await t.asAdmin((q) => q(`UPDATE memberships SET active = false WHERE company_id = $1 AND user_id = $2`, [B.companyId, B.userIds.owner]));
    expect(await wallOpen(B)).toBe(false);
  });

  it('connectors: auth._may_connect is false while the wall is closed', async () => {
    const C = await seedCompany(t, 'Termes C', { acceptAiData: false });
    await t.asAdmin(async (q) => {
      await q(`INSERT INTO auth.credentials (user_id, pin_hash, pin_salt, pin_set_at) VALUES ($1, 'scrypt$h', 's', now()) ON CONFLICT DO NOTHING`, [C.userIds.owner]);
      await q(`UPDATE companies SET ai_connectors_allowed = true, ai_vendors = ARRAY['claude'], ai_consent_version = 'v1', ai_consent_by = $2, ai_consent_at = now() WHERE id = $1`,
        [C.companyId, C.userIds.owner]);
    });
    const may = () => t.asAdmin((q) => q<{ ok: boolean }>(`SELECT auth._may_connect($1, $2, 'claude') AS ok`, [C.companyId, C.userIds.owner])).then((r) => r[0]!.ok);
    expect(await may()).toBe(false);
    const ai = await latest('ai_data');
    expect(await accept(as(C, 'owner'), ai)).toBe(true);
    expect(await may()).toBe(true);
  });
});
