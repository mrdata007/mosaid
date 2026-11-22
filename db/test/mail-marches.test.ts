// 0204 (automatic e-mails, design 2026-11-20 §2 M1 / M2; plan Task 8): the Marchés digests read by the
// send-notifications job (as app_mailer), and the outbox purge.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { Db } from '../src/db.js';
import { seedCompany, type Role, type SeededCompany } from '../src/seed.js';
import { createTestDb, type TestDb, type UserCtx } from '../src/testing.js';

let t: TestDb;
let A: SeededCompany;
let B: SeededCompany;
let today = '';
type Q = Db['query'];

const ctx = (c: SeededCompany, role: Role): UserCtx => ({ userId: c.userIds[role], companyId: c.companyId, deviceId: c.deviceId });
const admin = <R = Record<string, unknown>>(sql: string, params: unknown[] = []) => t.asAdmin((q: Q) => q<R>(sql, params));
const asMailer = <R = Record<string, unknown>>(sql: string, params: unknown[] = []) =>
  t.asAdmin(async (q: Q) => {
    await q('SET LOCAL ROLE app_mailer');
    return q<R>(sql, params);
  });
const importer = (sql: string, params: unknown[] = []) =>
  t.asAdmin(async (q: Q) => {
    await q('SET LOCAL ROLE app_notice_importer');
    return q<{ v: string }>(sql, params);
  });
const day = (n: number) => {
  const d = new Date(`${today}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
};
const notice = (ref: string, over: Record<string, unknown> = {}) => ({
  org: 'cmsale',
  ref,
  procedure: 'aoo',
  nature: 'travaux',
  reference: `${ref}/2026`,
  object: 'Aménagement de la voirie et des trottoirs à Salé',
  buyer_name: 'Commune de Salé',
  place: 'Salé',
  estimate_centimes: 140_400_000,
  caution_centimes: 2_000_000,
  qualification_text: 'Secteur A, qualification A2, classe 3',
  submission_deadline_local: `${day(20)}T10:00`,
  ...over,
});
async function publish(list: unknown[]): Promise<void> {
  const run = (await importer('SELECT app.notice_import_begin()::text AS v'))[0]!.v;
  await importer('SELECT app.notice_import_publish($1, $2::jsonb)', [run, JSON.stringify(list)]);
  await importer('SELECT app.notice_import_end($1, 1, 0, 0, NULL)', [run]);
}
const W = { mots: 1, qualification: 1, zone: 1, taille: 1, charge: 1, caution: 1, papiers: 1, historique: 1, retours: 1 };
const PROFILE = {
  natures: ['travaux'],
  estimate_min_centimes: 50_000_000,
  estimate_max_centimes: 300_000_000,
  caution_ceiling_centimes: 10_000_000,
  min_days: 5,
  max_same_week: 2,
  weights: W,
  terms: [{ kind: 'domaine', label: 'Voirie', words: ['voirie', 'chaussée', 'route', 'trottoir'], region_code: null }],
};
const verify = (c: SeededCompany, role: Role, email: string | null) =>
  admin(
    `INSERT INTO auth.credentials (user_id, email, email_verified_at) VALUES ($1, $2, CASE WHEN $2::text IS NULL THEN NULL ELSE now() END)
     ON CONFLICT (user_id) DO UPDATE SET email = excluded.email, email_verified_at = excluded.email_verified_at`,
    [c.userIds[role], email],
  );
const digestOn = (c: SeededCompany, role: Role) => admin(`INSERT INTO mail_member_prefs (company_id, user_id, marches_digest) VALUES ($1, $2, true)`, [c.companyId, c.userIds[role]]);
type M1 = { notices: { reference: string; score: number; url: string; deadline: string | null }[]; alerts: { label: string; newCount: number }[] };
const m1 = async (c: SeededCompany, role: Role, since: string, limit = 10) =>
  (await asMailer<{ v: M1 }>('SELECT app.mail_m1_data($1, $2, $3::timestamptz, $4) AS v', [c.companyId, c.userIds[role], since, limit]))[0]!.v;

beforeAll(async () => {
  t = await createTestDb();
  A = await seedCompany(t, 'Atelier A');
  B = await seedCompany(t, 'Atelier B');
  today = (await admin<{ d: string }>(`SELECT to_char(app._casablanca_day(now()), 'YYYY-MM-DD') AS d`))[0]!.d;
  await t.asUser(ctx(A, 'ventes'), (q) => q('SELECT app.reco_profile_save($1::jsonb, 0)', [JSON.stringify(PROFILE)]));
  await publish([notice('3001'), notice('3002'), notice('3003', { submission_deadline_local: `${day(1)}T10:00` }), notice('3004', { nature: 'services' })]);
});
afterAll(async () => {
  await t.db.close();
});

describe('who gets the Marchés digests (app.mail_members)', () => {
  it('tenders.view + verified e-mail + digest on; nobody else', async () => {
    await verify(A, 'ventes', 'vendeur@exemple.ma');
    await verify(A, 'owner', 'patron@exemple.ma');
    await verify(A, 'achats', null);
    await digestOn(A, 'ventes');
    await digestOn(A, 'achats');
    const rows = await asMailer<{ user_id: string; address: string }>('SELECT * FROM app.mail_members($1)', [A.companyId]);
    expect(rows.map((r) => r.user_id)).toEqual([A.userIds.ventes]);
    expect(rows[0]!.address).toBe('vendeur@exemple.ma');
    expect(await asMailer('SELECT * FROM app.mail_members($1)', [B.companyId])).toHaveLength(0);
  });
});

describe('M1 new recommended notices (app.mail_m1_data)', () => {
  it('only notices first seen after the cursor, recommended for the company, at most the limit', async () => {
    const all = await m1(A, 'ventes', '2000-01-01T00:00:00Z');
    expect(all.notices.map((n) => n.reference)).not.toContain('3004/2026'); // services: outside the profile
    expect(all.notices.length).toBeGreaterThan(0);
    expect(all.notices.every((n) => n.url.startsWith('https://www.marchespublics.gov.ma/'))).toBe(true);
    expect(all.notices.every((n) => typeof n.score === 'number')).toBe(true);
    expect((await m1(A, 'ventes', '2000-01-01T00:00:00Z', 1)).notices).toHaveLength(1);
    const later = (await admin<{ v: string }>(`SELECT (now() + interval '1 minute')::text AS v`))[0]!.v;
    expect((await m1(A, 'ventes', later)).notices).toHaveLength(0);
  });
  it('0507: the buyer is printed readable (the part after the portal code block)', async () => {
    await publish([notice('3005', { buyer_name: 'MENESFC / DPMENSS - DIRECTION PROVINCIALE DE L’EDUCATION NATIONALE DE SALE' })]);
    const all = await asMailer<{ v: { notices: { reference: string; buyer: string }[] } }>(
      'SELECT app.mail_m1_data($1, $2, $3::timestamptz, 25) AS v', [A.companyId, A.userIds.ventes, '2000-01-01T00:00:00Z']);
    expect(all[0]!.v.notices.find((n) => n.reference === '3005/2026')?.buyer).toBe('DIRECTION PROVINCIALE DE L’EDUCATION NATIONALE DE SALE');
    expect(all[0]!.v.notices.find((n) => n.reference === '3001/2026')?.buyer).toBe('Commune de Salé');
  });
  it('the cursor moves; saved searches are the person\'s own', async () => {
    await asMailer('SELECT app.mail_set_m1_cursor($1, $2, now())', [A.companyId, A.userIds.ventes]);
    const p = await admin<{ last_m1_at: string | null }>('SELECT last_m1_at FROM mail_member_prefs WHERE company_id = $1 AND user_id = $2', [A.companyId, A.userIds.ventes]);
    expect(p[0]!.last_m1_at).not.toBeNull();
    await t.asUser(ctx(A, 'owner'), (q) => q(`SELECT app.reco_alert_save_once(gen_random_uuid(), NULL, '{"label":"Voirie du patron","words":["voirie"]}'::jsonb, NULL)`));
    expect((await m1(A, 'ventes', '2000-01-01T00:00:00Z')).alerts).toEqual([]);
    expect((await m1(A, 'owner', '2000-01-01T00:00:00Z')).alerts.map((a) => a.label)).toEqual(['Voirie du patron']);
  });
});

describe('M2 deadlines this week (app.mail_m2_data)', () => {
  it("a recommended notice due this week, and the company's followed tender due this week", async () => {
    await admin(
      `INSERT INTO tenders (company_id, reference, buyer_name, object, nature, stage, submission_deadline, created_by)
       VALUES ($1, 'AO-77/2026', 'Commune Test', 'Réfection de chaussée', 'travaux', 'preparation', app._casablanca_ts($3), $2)`,
      // due today at noon (Casablanca): always inside the week of "today", whatever the weekday (now() + 1 day fell into
      // the next week on Sundays)
      [A.companyId, A.userIds.owner, `${today}T12:00`],
    );
    const v = (await asMailer<{ v: { items: { reference: string; deadline: string }[] } }>('SELECT app.mail_m2_data($1, $2, $3::date) AS v', [A.companyId, A.userIds.ventes, today]))[0]!.v;
    const refs = v.items.map((i) => i.reference);
    expect(refs).toContain('AO-77/2026');
    expect(v.items.every((i) => /^\d{4}-\d{2}-\d{2}$/.test(i.deadline))).toBe(true);
    const vb = (await asMailer<{ v: { items: unknown[] } }>('SELECT app.mail_m2_data($1, $2, $3::date) AS v', [B.companyId, B.userIds.owner, today]))[0]!.v;
    expect(JSON.stringify(vb)).not.toContain('AO-77/2026');
  });
});

describe('construction_pack gate (R2-T14-001)', () => {
  it('pack off: mail_members returns none, mail_m1_data and mail_m2_data return empty; pack back on restores everything', async () => {
    await t.asUser(ctx(A, 'owner'), (q) => q('SELECT app.set_construction_pack(false)'));
    try {
      expect(await asMailer('SELECT * FROM app.mail_members($1)', [A.companyId])).toEqual([]);
      expect(await m1(A, 'ventes', '2000-01-01T00:00:00Z')).toEqual({ notices: [], alerts: [] });
      expect(await m1(A, 'owner', '2000-01-01T00:00:00Z')).toEqual({ notices: [], alerts: [] });
      const m2Off = (await asMailer<{ v: { items: unknown[] } }>('SELECT app.mail_m2_data($1, $2, $3::date) AS v', [A.companyId, A.userIds.ventes, today]))[0]!.v;
      expect(m2Off).toEqual({ items: [] });
    } finally {
      await t.asUser(ctx(A, 'owner'), (q) => q('SELECT app.set_construction_pack(true)'));
    }
    const membersOn = await asMailer<{ user_id: string }>('SELECT * FROM app.mail_members($1)', [A.companyId]);
    expect(membersOn.map((r) => r.user_id)).toEqual([A.userIds.ventes]);
    expect((await m1(A, 'ventes', '2000-01-01T00:00:00Z')).notices.length).toBeGreaterThan(0);
    expect((await m1(A, 'owner', '2000-01-01T00:00:00Z')).alerts.map((a) => a.label)).toEqual(['Voirie du patron']);
    const m2On = (await asMailer<{ v: { items: { reference: string }[] } }>('SELECT app.mail_m2_data($1, $2, $3::date) AS v', [A.companyId, A.userIds.ventes, today]))[0]!.v;
    expect(m2On.items.map((i) => i.reference)).toContain('AO-77/2026');
  });
});

describe('queued e-mails (app.mail_queued: the cap catch-up)', () => {
  it("lists one company's queued rows of one kind, nothing else", async () => {
    await admin(
      `INSERT INTO mail_outbox (company_id, kind, recipient_kind, recipient_id, period_key, status)
       VALUES ($1, 'c1_reminder', 'customer', gen_random_uuid(), '2026-W47', 'queued'),
              ($1, 'c1_reminder', 'customer', gen_random_uuid(), '2026-W47', 'sent'),
              ($1, 'c2_quote', 'customer', gen_random_uuid(), 'q:d7', 'queued'),
              ($1, 'c1_reminder', 'customer', gen_random_uuid(), '2026-W47-retry', 'failed'),
              ($2, 'c1_reminder', 'customer', gen_random_uuid(), '2026-W47', 'queued')`,
      [A.companyId, B.companyId],
    );
    await admin(`UPDATE mail_outbox SET attempts = 1 WHERE period_key = '2026-W47-retry'`);
    const rows = await asMailer<{ period_key: string }>('SELECT * FROM app.mail_queued($1, $2)', [A.companyId, 'c1_reminder']);
    // QA 3: a failed row with attempts left is retried inside its period too.
    expect(rows.map((r) => r.period_key).sort()).toEqual(['2026-W47', '2026-W47-retry']);
    await admin(`UPDATE mail_outbox SET attempts = 3 WHERE period_key = '2026-W47-retry'`);
    expect((await asMailer<{ period_key: string }>('SELECT * FROM app.mail_queued($1, $2)', [A.companyId, 'c1_reminder'])).map((r) => r.period_key)).toEqual(['2026-W47']);
    await expect(t.asUser(ctx(A, 'owner'), (q) => q('SELECT * FROM app.mail_queued($1, $2)', [A.companyId, 'c1_reminder']))).rejects.toThrow(/permission denied/);
    await admin(`DELETE FROM mail_outbox WHERE period_key IN ('2026-W47', 'q:d7', '2026-W47-retry')`);
  });
});

describe('outbox purge and privileges', () => {
  it('rows older than 12 months go; newer stay; dry run counts only', async () => {
    await admin(
      `INSERT INTO mail_outbox (company_id, kind, recipient_kind, recipient_id, period_key, status, created_at)
       VALUES ($1, 'i1_owner', 'member', $2, 'old', 'sent', now() - interval '13 months'), ($1, 'i1_owner', 'member', $2, 'new', 'sent', now() - interval '11 months')`,
      [A.companyId, A.userIds.owner],
    );
    expect((await asMailer<{ v: number }>('SELECT app.mail_purge(true) AS v'))[0]!.v).toBe(1);
    expect((await admin<{ n: number }>(`SELECT count(*)::int AS n FROM mail_outbox WHERE period_key IN ('old', 'new')`))[0]!.n).toBe(2);
    expect((await asMailer<{ v: number }>('SELECT app.mail_purge(false) AS v'))[0]!.v).toBe(1);
    expect((await admin<{ k: string }>(`SELECT period_key AS k FROM mail_outbox WHERE period_key IN ('old', 'new')`)).map((r) => r.k)).toEqual(['new']);
  });
  it('an owner session cannot call the job functions', async () => {
    await expect(t.asUser(ctx(A, 'owner'), (q) => q('SELECT * FROM app.mail_members($1)', [A.companyId]))).rejects.toThrow(/permission denied/);
    await expect(t.asUser(ctx(A, 'owner'), (q) => q('SELECT app.mail_purge(true)'))).rejects.toThrow(/permission denied/);
  });
});
