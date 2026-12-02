// 1130-1132: in-app acceptance of Mosaid's documents.
//   - the four DRAFT texts are published (fr + ar), marked as drafts, never claiming CNDP or a certification
//   - texts and acceptances are immutable (no update / delete / truncate, the migration login included)
//   - publishing: next version only, both languages, migration login only; ai_data is owner-only
//   - the gate (app.terms_pending): owner-only kinds for the owner only, latest version, gone once accepted,
//     back when a new version is published; nothing for the shop account; refused through a connector channel
//   - app.terms_accept: the exact text (sha256), the latest version, owner-only kinds by the owner; once
//   - RLS: a person reads their own acceptances, the owner the company's; another company none
//   - the AI / voice wall (1131): no budget reserve (text chat begin refused), no new voice name, no connector, until the
//     owner accepts the latest ai_data text; a new ai_data version closes it again
// Values are test values only.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createHash } from 'node:crypto';
import { seedCompany, type Role, type SeededCompany } from '../src/seed.js';
import { createTestDb, type TestDb, type UserCtx } from '../src/testing.js';

let t: TestDb;
let A: SeededCompany; // wall closed: nobody accepted anything
let B: SeededCompany; // seeded as usual (owner accepted ai_data)
let shopUser = '';

const as = (co: SeededCompany, role: Role): UserCtx => ({ userId: co.userIds[role], companyId: co.companyId, deviceId: co.deviceId });
const sha = (s: string) => createHash('sha256').update(s, 'utf8').digest('hex');

interface Doc {
  kind: string;
  version: number;
  lang: string;
  required_for: string;
  draft: boolean;
  title: string;
  body: string;
  body_sha256: string;
}
const pending = (who: UserCtx) =>
  t.asUser(who, (q) => q<Doc>(`SELECT kind, version, lang, required_for, draft, title, body, body_sha256 FROM app.terms_pending()`));
const kinds = (rows: Doc[]) => [...new Set(rows.map((r) => r.kind))];
const accept = (who: UserCtx, d: Pick<Doc, 'kind' | 'version' | 'lang' | 'body_sha256'>, ip: string | null = sha('ip')) =>
  t.asUser(who, (q) => q<{ ok: boolean }>(`SELECT app.terms_accept($1, $2, $3, $4, $5) AS ok`, [d.kind, d.version, d.lang, d.body_sha256, ip])).then((r) => r[0]!.ok);
const wallOpen = (co: SeededCompany) =>
  t.asAdmin((q) => q<{ ok: boolean }>(`SELECT app._terms_ai_data_ok($1) AS ok`, [co.companyId])).then((r) => r[0]!.ok);
const latest = async (kind: string, lang = 'fr') =>
  (await t.asAdmin((q) => q<Doc>(`SELECT * FROM terms_documents WHERE kind = $1 AND lang = $2 ORDER BY version DESC LIMIT 1`, [kind, lang])))[0]!;
const publish = (kind: string, version: number, requiredFor = 'member') =>
  t.asAdmin((q) => q(`SELECT app.admin_publish_terms($1, $2, $3, false, $4, 'Texte FR', $5, 'نص AR')`, [kind, version, requiredFor, `Titre ${kind} v${version}`, `عنوان ${kind} ${version}`]));

beforeAll(async () => {
  t = await createTestDb();
  A = await seedCompany(t, 'Termes A', { acceptAiData: false });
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

describe('1132 draft texts', () => {
  it('publishes version 1 of the four kinds in fr and ar, as drafts, saying so, never claiming CNDP or a certification', async () => {
    const rows = await t.asAdmin((q) => q<Doc>(`SELECT kind, version, lang, required_for, draft, title, body, body_sha256 FROM terms_documents ORDER BY kind, lang`));
    expect(rows.map((r) => `${r.kind}/${r.version}/${r.lang}/${r.required_for}/${r.draft}`)).toEqual([
      'ai_data/1/ar/owner/true', 'ai_data/1/fr/owner/true',
      'cgu/1/ar/owner/true', 'cgu/1/fr/owner/true',
      'guidelines/1/ar/member/true', 'guidelines/1/fr/member/true',
      'privacy/1/ar/member/true', 'privacy/1/fr/member/true',
    ]);
    for (const r of rows) {
      if (r.lang === 'fr') {
        expect(r.title).toMatch(/^PROJET — /);
        expect(r.body).toContain('Projet — à faire relire par un avocat');
      } else {
        expect(r.title).toMatch(/^مشروع — /);
        expect(r.body).toContain('مشروع — يجب أن يراجعه محامٍ');
      }
      expect(`${r.title} ${r.body}`).not.toMatch(/CNDP|certifi|conforme|agréé|09-08/i);
      expect(r.body_sha256).toBe(sha(`${r.title}\n\n${r.body}`));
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
    // app_user: no grant at all on the texts, select only on the acceptances
    await expect(t.asUser(as(A, 'owner'), (q) => q(`SELECT 1 FROM terms_documents`))).rejects.toThrow(/permission denied/);
    await expect(t.asUser(as(A, 'owner'), (q) => q(`INSERT INTO terms_acceptances (company_id, user_id, kind, version, lang, text_sha256)
      VALUES ($1, $2, 'cgu', 1, 'fr', $3)`, [A.companyId, A.userIds.owner, sha('x')]))).rejects.toThrow(/permission denied/);
  });

  it('publishing: the next version only, both languages, ai_data owner-only; app_user cannot publish', async () => {
    await expect(publish('privacy', 1)).rejects.toThrow(/terms_outdated/);
    await expect(publish('privacy', 3)).rejects.toThrow(/terms_outdated/);
    await expect(publish('ai_data', 2, 'member')).rejects.toThrow(/invalid_input/);
    await expect(publish('other', 1)).rejects.toThrow(/invalid_input/);
    await expect(t.asUser(as(A, 'owner'), (q) => q(`SELECT app.admin_publish_terms('privacy', 2, 'member', false, 'a', 'b', 'c', 'd')`)))
      .rejects.toThrow(/permission denied/);
  });
});

describe('1130 the gate and the acceptance', () => {
  it('the owner sees the four kinds, a staff member only the "member" ones, the shop account nothing', async () => {
    const owner = await pending(as(A, 'owner'));
    expect(kinds(owner)).toEqual(['cgu', 'privacy', 'guidelines', 'ai_data']);
    expect(owner).toHaveLength(8); // fr + ar each
    expect(kinds(await pending(as(A, 'worker')))).toEqual(['privacy', 'guidelines']);
    expect(kinds(await pending(as(A, 'admin')))).toEqual(['privacy', 'guidelines']);
    expect(await pending({ userId: shopUser, companyId: A.companyId })).toEqual([]);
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
    const mine = await t.asUser(as(A, 'worker'), (q) => q<{ user_id: string }>(`SELECT user_id::text AS user_id FROM terms_acceptances`));
    expect(new Set(mine.map((r) => r.user_id))).toEqual(new Set([A.userIds.worker]));
    const all = await t.asUser(as(A, 'owner'), (q) => q<{ user_id: string }>(`SELECT user_id::text AS user_id FROM terms_acceptances`));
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
    expect(wv.acceptances.map((a) => a.name)).toEqual(['Termes A worker']);

    const text = await t.asUser(as(A, 'worker'), (q) => q<Doc>(`SELECT * FROM app.terms_text('cgu', 1, 'ar')`));
    expect(text[0]!.title).toMatch(/^مشروع/);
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

  it('only the owner can open it; accepting opens it; a new ai_data version closes it again', async () => {
    const ai = await latest('ai_data', 'ar');
    await expect(accept(as(A, 'admin'), ai)).rejects.toThrow(/forbidden_role/);
    expect(await wallOpen(A)).toBe(false);
    expect(await accept(as(A, 'owner'), ai)).toBe(true);
    expect(await wallOpen(A)).toBe(true);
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
    // a second owner first (the database keeps at least one), then the one who accepted is switched off
    await t.asAdmin(async (q) => {
      const u = await q<{ id: string }>(`INSERT INTO users (display_name) VALUES ('Termes B owner 2') RETURNING id::text AS id`);
      await q('INSERT INTO memberships (company_id, user_id, role_id) VALUES ($1, $2, $3)', [B.companyId, u[0]!.id, B.roleIds.owner]);
      await q(`UPDATE memberships SET active = false WHERE company_id = $1 AND user_id = $2`, [B.companyId, B.userIds.owner]);
    });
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
