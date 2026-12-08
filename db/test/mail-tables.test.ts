// 0202 (automatic e-mails, design 2026-11-20 §5): company switches, a member's own digests, the outbox.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { Db } from '../src/db.js';
import { seedCompany, seedPartners, type Role, type SeededCompany } from '../src/seed.js';
import { createTestDb, type TestDb, type UserCtx } from '../src/testing.js';

let t: TestDb;
let A: SeededCompany;
let B: SeededCompany;
let customer = '';

const ctx = (c: SeededCompany, role: Role): UserCtx => ({ userId: c.userIds[role], companyId: c.companyId, deviceId: c.deviceId });
const as = <T = Record<string, unknown>>(c: UserCtx, sql: string, params: unknown[] = []) => t.asUser(c, (q: Db['query']) => q<T>(sql, params));
const one = async <T>(c: UserCtx, sql: string, params: unknown[] = []): Promise<T> => (await as<{ v: T }>(c, sql, params))[0]!.v;

beforeAll(async () => {
  t = await createTestDb();
  A = await seedCompany(t, 'Atelier A');
  B = await seedCompany(t, 'Atelier B');
  customer = (await seedPartners(t, A)).customer;
});
afterAll(async () => {
  await t.db.close();
});

describe('company switches (mail_settings)', () => {
  it('everything is off by default, cap 200', async () => {
    expect(await one(ctx(A, 'owner'), 'SELECT app.mail_settings_get() AS v')).toEqual({
      masterOn: false, c1On: false, c2On: false, c3On: false, i1On: false, m1On: false, m2On: false, instrumentsOn: true, dailyCap: 200,
    });
  });
  it('only the owner changes them; a key absent stays as it was; the change is audited', async () => {
    await expect(as(ctx(A, 'admin'), `SELECT app.mail_settings_set('{"masterOn":true}'::jsonb)`)).rejects.toThrow('forbidden_role');
    await as(ctx(A, 'owner'), `SELECT app.mail_settings_set('{"masterOn":true,"c1On":true,"dailyCap":50}'::jsonb)`);
    await as(ctx(A, 'owner'), `SELECT app.mail_settings_set('{"c2On":true}'::jsonb)`);
    expect(await one(ctx(A, 'owner'), 'SELECT app.mail_settings_get() AS v')).toMatchObject({ masterOn: true, c1On: true, c2On: true, c3On: false, dailyCap: 50 });
    // The first change makes the row (insert) and sets it (update); the second is one update.
    const acts = await as<{ action: string }>(ctx(A, 'owner'), `SELECT action FROM audit_log WHERE table_name = 'mail_settings' ORDER BY id`);
    expect(acts.map((a) => a.action)).toEqual(['insert', 'update', 'update']);
    // B is untouched.
    expect(await one(ctx(B, 'owner'), 'SELECT app.mail_settings_get() AS v')).toMatchObject({ masterOn: false });
  });
  it('a bad key or a cap out of range: invalid_input', async () => {
    await expect(as(ctx(A, 'owner'), `SELECT app.mail_settings_set('{"evil":true}'::jsonb)`)).rejects.toThrow('invalid_input');
    await expect(as(ctx(A, 'owner'), `SELECT app.mail_settings_set('{"dailyCap":0}'::jsonb)`)).rejects.toThrow('invalid_input');
    await expect(as(ctx(A, 'owner'), `SELECT app.mail_settings_set('{"dailyCap":5001}'::jsonb)`)).rejects.toThrow('invalid_input');
    await expect(as(ctx(A, 'owner'), `SELECT app.mail_settings_set('{"masterOn":"yes"}'::jsonb)`)).rejects.toThrow('invalid_input');
  });
});

describe("a member's own digests (mail_member_prefs)", () => {
  it('off by default; the person sets their own; another person sees their own only', async () => {
    expect(await one(ctx(A, 'ventes'), 'SELECT app.mail_prefs_get() AS v')).toMatchObject({ marchesDigest: false, ownerSummary: false, canMarches: true, isOwner: false });
    await as(ctx(A, 'ventes'), `SELECT app.mail_prefs_set('{"marchesDigest":true}'::jsonb)`);
    expect(await one(ctx(A, 'ventes'), 'SELECT app.mail_prefs_get() AS v')).toMatchObject({ marchesDigest: true });
    expect(await one(ctx(A, 'owner'), 'SELECT app.mail_prefs_get() AS v')).toMatchObject({ marchesDigest: false, isOwner: true });
  });
  it('the Marchés digest needs tenders.view; the owner summary needs the owner role', async () => {
    await expect(as(ctx(A, 'worker'), `SELECT app.mail_prefs_set('{"marchesDigest":true}'::jsonb)`)).rejects.toThrow('forbidden_role');
    await expect(as(ctx(A, 'ventes'), `SELECT app.mail_prefs_set('{"ownerSummary":true}'::jsonb)`)).rejects.toThrow('forbidden_role');
    await as(ctx(A, 'owner'), `SELECT app.mail_prefs_set('{"ownerSummary":true}'::jsonb)`);
    expect(await one(ctx(A, 'owner'), 'SELECT app.mail_prefs_get() AS v')).toMatchObject({ ownerSummary: true });
  });
  it('construction_pack = false gates marchesDigest (pack_off on enable; disable & ownerSummary still work; restored when pack returns)', async () => {
    await as(ctx(A, 'owner'), 'SELECT app.set_construction_pack(false)');
    try {
      expect(await one(ctx(A, 'ventes'), 'SELECT app.mail_prefs_get() AS v')).toMatchObject({ marchesDigest: false, canMarches: false });
      await expect(as(ctx(A, 'ventes'), `SELECT app.mail_prefs_set('{"marchesDigest":true}'::jsonb)`)).rejects.toThrow('pack_off');
      // Disabling marchesDigest and changing non-Marchés prefs still work while pack is off.
      await as(ctx(A, 'owner'), `SELECT app.mail_prefs_set('{"marchesDigest":false,"ownerSummary":true}'::jsonb)`);
      expect(await one(ctx(A, 'owner'), 'SELECT app.mail_prefs_get() AS v')).toMatchObject({ marchesDigest: false, ownerSummary: true, canMarches: false });
    } finally {
      await as(ctx(A, 'owner'), 'SELECT app.set_construction_pack(true)');
    }
    // Restored when pack is back on (ventes's saved preference was preserved).
    expect(await one(ctx(A, 'ventes'), 'SELECT app.mail_prefs_get() AS v')).toMatchObject({ marchesDigest: true, canMarches: true });
    await as(ctx(A, 'owner'), `SELECT app.mail_prefs_set('{"marchesDigest":true}'::jsonb)`);
    expect(await one(ctx(A, 'owner'), 'SELECT app.mail_prefs_get() AS v')).toMatchObject({ marchesDigest: true, canMarches: true });
  });
});

describe('outbox and privileges', () => {
  it('app_user can write none of the three tables; company B sees none of A', async () => {
    for (const sql of [
      `INSERT INTO public.mail_settings (company_id) VALUES ($1)`,
      `INSERT INTO public.mail_member_prefs (company_id, user_id) VALUES ($1, gen_random_uuid())`,
      `INSERT INTO public.mail_outbox (company_id, kind, recipient_kind, recipient_id, period_key, status) VALUES ($1, 'c1_reminder', 'customer', gen_random_uuid(), 'x', 'queued')`,
    ]) {
      await expect(as(ctx(A, 'owner'), sql, [A.companyId]), sql).rejects.toThrow(/permission denied/);
    }
    expect(await one<number>(ctx(B, 'owner'), 'SELECT count(*)::int AS v FROM public.mail_settings')).toBe(0);
  });
  it('the outbox log: owner only, newest first, the customer name and never an address, at most the asked limit', async () => {
    await t.asAdmin((q) =>
      q(
        `INSERT INTO public.mail_outbox (company_id, kind, recipient_kind, recipient_id, period_key, status, created_at)
         SELECT $1, 'c1_reminder', 'customer', $2, '2026-W' || g, 'sent', now() - make_interval(days => g) FROM generate_series(1, 250) g`,
        [A.companyId, customer],
      ),
    );
    await expect(as(ctx(A, 'admin'), 'SELECT * FROM app.mail_outbox_list(10)')).rejects.toThrow('forbidden_role');
    const rows = await as<Record<string, unknown>>(ctx(A, 'owner'), 'SELECT * FROM app.mail_outbox_list(10)');
    expect(rows).toHaveLength(10);
    expect(rows[0]).toMatchObject({ kind: 'c1_reminder', status: 'sent', period_key: '2026-W1' });
    expect(typeof rows[0]!.recipient_name).toBe('string');
    // Casablanca local time as text: the web never converts times.
    expect(rows[0]!.created_local).toMatch(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/);
    expect(JSON.stringify(rows)).not.toContain('@');
    expect(await as(ctx(A, 'owner'), 'SELECT * FROM app.mail_outbox_list(1000)')).toHaveLength(200);
    expect(await as(ctx(B, 'owner'), 'SELECT * FROM app.mail_outbox_list(10)')).toHaveLength(0);
  });
  it('the outbox refuses an unknown status or kind, and keeps one row per (company, kind, recipient, period)', async () => {
    const ins = (kind: string, status: string, period = 'p1') =>
      t.asAdmin((q) => q(`INSERT INTO public.mail_outbox (company_id, kind, recipient_kind, recipient_id, period_key, status) VALUES ($1, $2, 'customer', $3, $4, $5)`, [A.companyId, kind, customer, period, status]));
    await expect(ins('c1_reminder', 'bogus')).rejects.toThrow();
    await expect(ins('spam', 'queued')).rejects.toThrow();
    await ins('c2_quote', 'queued');
    await expect(ins('c2_quote', 'queued')).rejects.toThrow(/unique|duplicate/);
  });
  it('the role app_mailer exists and cannot log in', async () => {
    const r = await t.asAdmin((q) => q<{ rolcanlogin: boolean; rolbypassrls: boolean }>(`SELECT rolcanlogin, rolbypassrls FROM pg_roles WHERE rolname = 'app_mailer'`));
    expect(r).toEqual([{ rolcanlogin: false, rolbypassrls: false }]);
  });
});
