// 1481_ops_status: DB-level tests for auth.ops_status() — permissions, zero tenant leakage,
// heartbeats (ok/failed/late/unknown + backup detail parsing), aggregate error counts, and server flags.
import { randomBytes, randomUUID } from 'node:crypto';
import { readdirSync } from 'node:fs';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { Db } from '../src/db.js';
import { seedCatalog, seedCompany, type SeededCompany } from '../src/seed.js';
import { createTestDb, type TestDb } from '../src/testing.js';

let t: TestDb;
let coA: SeededCompany;
let coB: SeededCompany;

interface OpsStatusRow {
  r: {
    lastMigration: string | null;
    heartbeats: {
      job: string;
      ok: boolean | null;
      state: 'ok' | 'failed' | 'late' | 'unknown';
      at: string | null;
      lastOkAt: string | null;
      ageSeconds: number | null;
      detail: string | null;
    }[];
    backup: {
      ok: boolean | null;
      state: 'ok' | 'failed' | 'late' | 'unknown';
      at: string | null;
      lastOkAt: string | null;
      ageSeconds: number | null;
      detail: string | null;
      sizeBytes: number | null;
      checksum: string | null;
      check: {
        ok: boolean | null;
        state: 'ok' | 'failed' | 'late' | 'unknown';
        at: string | null;
        lastOkAt: string | null;
        ageSeconds: number | null;
        detail: string | null;
      };
    };
    errorCounts: {
      lifecycleFailed: number;
      lifecyclePending: number;
      inboxFailed: number;
      inboxStuck: number;
    };
    serverFlags: {
      sms: string | null;
      email: string | null;
      ai_client: string | null;
      inbox_reader: string | null;
    };
  };
}

const asRole = <T>(role: string, fn: (q: Db['query']) => Promise<T>) =>
  t.asAdmin(async (q) => {
    await q(`SET LOCAL ROLE ${role}`);
    return fn(q);
  });

const opsStatus = () =>
  asRole('app_auth', (q) => q<OpsStatusRow>('SELECT auth.ops_status() AS r')).then((rows) => rows[0]!.r);

const codeOf = async (p: Promise<unknown>): Promise<string> => {
  try {
    await p;
    return 'ok';
  } catch (e) {
    return String((e as Error).message);
  }
};

beforeAll(async () => {
  t = await createTestDb();
  coA = await seedCompany(t, 'SecretTenantAlpha SARL');
  coB = await seedCompany(t, 'ConfidentielBeta SAS');
  await seedCatalog(t, coA.companyId);
});

afterAll(async () => {
  await t.db.close();
});

describe('1481 auth.ops_status(): catalog & permissions', () => {
  it('owned by app_owner, SECURITY DEFINER, search_path pinned; EXECUTE granted ONLY to app_auth', async () => {
    const rows = await t.db.query<{
      owner: string;
      definer: boolean;
      config: string[] | null;
      auth: boolean;
      usr: boolean;
      staff: boolean;
      pub: number;
    }>(`
      SELECT pg_get_userbyid(p.proowner) AS owner,
             p.prosecdef AS definer,
             p.proconfig AS config,
             has_function_privilege('app_auth', p.oid, 'EXECUTE') AS auth,
             has_function_privilege('app_user', p.oid, 'EXECUTE') AS usr,
             has_function_privilege('app_staff', p.oid, 'EXECUTE') AS staff,
             (SELECT count(*)::int FROM aclexplode(coalesce(p.proacl, acldefault('f', p.proowner))) a WHERE a.grantee = 0) AS pub
        FROM pg_proc p
       WHERE p.oid = 'auth.ops_status()'::regprocedure`);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      owner: 'app_owner',
      definer: true,
      auth: true,
      usr: false,
      staff: false,
      pub: 0,
    });
    expect(rows[0]!.config?.some((c) => c.startsWith('search_path=pg_catalog'))).toBe(true);
  });

  it('app_auth can call auth.ops_status(); app_user, app_staff, and an unprivileged role are denied', async () => {
    const r = await opsStatus();
    expect(r.lastMigration).toBeTruthy();

    expect(await codeOf(asRole('app_user', (q) => q('SELECT auth.ops_status()')))).toMatch(/permission denied/);
    expect(await codeOf(asRole('app_staff', (q) => q('SELECT auth.ops_status()')))).toMatch(/permission denied/);

    const unpriv = `zz_ops_unpriv_${randomBytes(4).toString('hex')}`;
    await t.db.query(`CREATE ROLE ${unpriv} NOLOGIN NOBYPASSRLS`);
    expect(await codeOf(asRole(unpriv, (q) => q('SELECT auth.ops_status()')))).toMatch(/permission denied/);
  });
});

describe('1481 auth.ops_status(): operational aggregates & zero tenant leakage', () => {
  it('returns latest migration, 8 unknown jobs, zero counts, and null flags on a clean state', async () => {
    const r = await opsStatus();
    const expectedMigration = readdirSync(new URL('../migrations/', import.meta.url))
      .filter((f) => f.endsWith('.sql'))
      .sort()
      .at(-1)!
      .replace(/\.sql$/, '');
    expect(r.lastMigration).toBe(expectedMigration);
    expect(r.heartbeats).toHaveLength(8);
    expect(r.heartbeats.map((h) => h.job)).toEqual([
      'backup',
      'backup_check',
      'purge_drive',
      'purge_demo_requests',
      'import_notices',
      'health_beat',
      'notice_reader',
      'finance_agent',
    ]);
    expect(r.heartbeats.every((h) => h.state === 'unknown' && h.ok === null && h.at === null && h.ageSeconds === null)).toBe(true);
    expect(r.backup).toEqual({
      ok: null,
      state: 'unknown',
      at: null,
      lastOkAt: null,
      ageSeconds: null,
      detail: null,
      sizeBytes: null,
      checksum: null,
      check: {
        ok: null,
        state: 'unknown',
        at: null,
        lastOkAt: null,
        ageSeconds: null,
        detail: null,
      },
    });
    expect(r.errorCounts).toEqual({
      lifecycleFailed: 0,
      lifecyclePending: 0,
      inboxFailed: 0,
      inboxStuck: 0,
    });
    expect(r.serverFlags).toEqual({ sms: null, email: null, ai_client: null, inbox_reader: null });
  });

  it('accurately reports heartbeats (ok/failed/late), parsed backup sizeBytes/checksum, counts, and flags with ZERO tenant leakage', async () => {
    const secretIce = '009876543210987';
    const secretEmail = 'patron-prive@secrettenantalpha.ma';
    const secretPhone = '+212655443322';
    const secretInboxNote = 'FACTURE-CONFIDENTIELLE-998877-SALAIRE';

    // Seed sensitive tenant records across companies, company_legal_details, credentials, lifecycle outbox, and inbox_items.
    await t.asAdmin(async (q) => {
      await q(
        `INSERT INTO public.company_legal_details (company_id, legal_name, ice, phone, email)
         VALUES ($1, 'SecretTenantAlpha Legal', $2, $3, $4)
         ON CONFLICT (company_id) DO UPDATE SET ice = EXCLUDED.ice, phone = EXCLUDED.phone, email = EXCLUDED.email`,
        [coA.companyId, secretIce, secretPhone, secretEmail],
      );
      await q(
        `INSERT INTO auth.credentials (user_id, phone_e164, email, email_verified_at)
         VALUES ($1, $2, $3, now())
         ON CONFLICT (user_id) DO UPDATE SET phone_e164 = EXCLUDED.phone_e164, email = EXCLUDED.email, email_verified_at = now()`,
        [coA.userIds.owner, secretPhone, secretEmail],
      );
      await q(
        `INSERT INTO app.lifecycle_event_outbox (company_id, user_id, event, recipient, recipient_name, lang, params, status, attempts, dedupe_key)
         VALUES
           ($1, $2, 'welcome_first_login', $3, 'Owner Alpha', 'fr', '{"ENTREPRISE":"SecretTenantAlpha SARL"}'::jsonb, 'failed', 6, $4),
           ($1, $2, 'trial_started', $3, 'Owner Alpha', 'fr', '{"ENTREPRISE":"SecretTenantAlpha SARL"}'::jsonb, 'pending', 1, $5),
           ($1, $2, 'pin_locked', $3, 'Owner Alpha', 'fr', '{"NOM":"Owner Alpha"}'::jsonb, 'pending', 0, $6),
           ($1, $2, 'team_invite', $3, 'Owner Alpha', 'fr', '{"COMPANY_NAME":"SecretTenantAlpha SARL"}'::jsonb, 'done', 1, $7),
           ($1, $2, 'plan_changed', $3, 'Owner Alpha', 'fr', '{}'::jsonb, 'expired', 0, $8)`,
        [coA.companyId, coA.userIds.owner, secretEmail, `f:${randomUUID()}`, `p1:${randomUUID()}`, `p2:${randomUUID()}`, `d:${randomUUID()}`, `e:${randomUUID()}`],
      );
      await q('SET LOCAL session_replication_role = replica');
      await q(
        `INSERT INTO public.inbox_items (company_id, sender_user_id, note, status, client_event_id, next_attempt_at)
         VALUES
           ($1, $2, $3, 'failed', gen_random_uuid(), NULL),
           ($1, $2, $3, 'failed', gen_random_uuid(), NULL),
           ($1, $2, $3, 'reading', gen_random_uuid(), now() - interval '2 hours'),
           ($1, $2, $3, 'reading', gen_random_uuid(), now() + interval '5 minutes')`,
        [coA.companyId, coA.userIds.owner, secretInboxNote],
      );
      // A failed item that was put in the bin is no longer a problem: not counted (migration 1495).
      await q(
        `INSERT INTO public.inbox_items (company_id, sender_user_id, note, status, client_event_id, binned_at, binned_by)
         VALUES ($1, $2, $3, 'failed', gen_random_uuid(), now(), $2)`,
        [coA.companyId, coA.userIds.owner, secretInboxNote],
      );
    });

    // Seed heartbeats & server flags.
    await t.db.query(`SELECT staff.record_heartbeat('backup', true, 'exit=0 size=52428800 sha256=deadbeef12345678')`);
    await t.db.query(`SELECT staff.record_heartbeat('backup_check', true, 'exit=0')`);
    await t.db.query(`SELECT staff.record_heartbeat('health_beat', true, 'root_free=48% backup_free=62%')`);
    await t.db.query(`SELECT staff.record_heartbeat('purge_drive', true, 'exit=0')`);
    await t.db.query(`UPDATE staff.ops_heartbeats SET at = now() - interval '50 hours' WHERE job = 'purge_drive'`);
    await t.db.query(`SELECT staff.record_heartbeat('finance_agent', false, 'exit=2')`);
    await asRole('app_auth', (q) => q(`SELECT auth.report_server_flags(false, true, true, 'off')`));

    const r = await opsStatus();

    // Backup summary + parsed sizeBytes / checksum + check
    expect(r.backup).toMatchObject({
      ok: true,
      state: 'ok',
      detail: 'exit=0 size=52428800 sha256=deadbeef12345678',
      sizeBytes: 52428800,
      checksum: 'deadbeef12345678',
      check: { ok: true, state: 'ok', detail: 'exit=0' },
    });
    expect(r.backup.at).toBeTruthy();
    expect(r.backup.lastOkAt).toBeTruthy();
    expect(typeof r.backup.ageSeconds).toBe('number');
    expect(r.backup.ageSeconds).toBeGreaterThanOrEqual(0);

    // Heartbeat states
    const byJob = Object.fromEntries(r.heartbeats.map((h) => [h.job, h]));
    expect(byJob.health_beat).toMatchObject({ ok: true, state: 'ok', detail: 'root_free=48% backup_free=62%' });
    expect(byJob.purge_drive).toMatchObject({ ok: true, state: 'late' });
    expect(byJob.purge_drive!.ageSeconds).toBeGreaterThanOrEqual(49 * 3600);
    expect(byJob.finance_agent).toMatchObject({ ok: false, state: 'failed', detail: 'exit=2', lastOkAt: null });
    expect(byJob.import_notices).toMatchObject({ ok: null, state: 'unknown' });

    // Error counts (integers only)
    expect(r.errorCounts).toEqual({
      lifecycleFailed: 1,
      lifecyclePending: 2,
      inboxFailed: 2,
      inboxStuck: 1,
    });

    // Server flags
    expect(r.serverFlags).toEqual({
      sms: 'no',
      email: 'yes',
      ai_client: 'yes',
      inbox_reader: 'no',
    });

    // ZERO tenant data leakage check across the entire JSON payload
    const raw = JSON.stringify(r);
    for (const forbidden of [
      coA.companyId,
      coB.companyId,
      'SecretTenantAlpha',
      'ConfidentielBeta',
      coA.userIds.owner,
      coB.userIds.owner,
      secretIce,
      secretEmail,
      secretPhone,
      secretInboxNote,
      'Owner Alpha',
    ]) {
      expect(raw, `must not leak ${forbidden}`).not.toContain(forbidden);
    }

    // When backup detail has plain 'exit=0' (no size/checksum), sizeBytes & checksum are null.
    await t.db.query(`SELECT staff.record_heartbeat('backup', true, 'exit=0')`);
    const plain = await opsStatus();
    expect(plain.backup.sizeBytes).toBeNull();
    expect(plain.backup.checksum).toBeNull();
  });
});
