// 0206: staff reads — companies, phone reveal, heartbeats, server flags, health (plan T18, T19, T24
// and the wall for the new functions). Routes and the canary (T17) are in api/test/admin-reads.test.ts.
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { readdirSync } from 'node:fs';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { Db } from '../src/db.js';
import { SEED_DISPLAY_NAMES, seedCompany, type SeededCompany } from '../src/seed.js';
import { createTestDb, type TestDb } from '../src/testing.js';

let t: TestDb;

const hex = (n: number) => randomBytes(n).toString('hex');
const fakeHash = () => `scrypt$1024$8$1$${hex(32)}`;
const tokenHash = () => createHash('sha256').update(randomBytes(32)).digest('hex');
const mail = (name: string) => `${name.replace(/_/g, '-')}@mosaid.test`;

const asStaff = <T>(fn: (q: Db['query']) => Promise<T>) =>
  t.asAdmin(async (q) => {
    await q('SET LOCAL ROLE app_staff');
    return fn(q);
  });

const codeOf = async (p: Promise<unknown>): Promise<string> => {
  try {
    await p;
    return 'ok';
  } catch (e) {
    return String((e as Error).message);
  }
};

async function createStaff(login: string, role: 'lecture' | 'exploitation' | 'admin'): Promise<void> {
  const r = await t.db.query<{ id: string }>('SELECT staff.create_staff($1, $2, $3, $4, $5) AS id', [mail(login), `Nom ${login}`, role, fakeHash(), hex(16)]);
  await t.db.query('UPDATE staff.staff_users SET pw_temporary = false WHERE id = $1', [r[0]!.id]);
}

async function login(name: string): Promise<string> {
  const th = tokenHash();
  await asStaff(async (q) => {
    await q('SELECT state FROM staff.begin_login($1, $2)', [mail(name), '10.0.0.1']);
    return q('SELECT * FROM staff.finish_login($1, true, $2, $3)', [mail(name), th, '10.0.0.1']);
  });
  return th;
}

const NEW_STAFF_FNS = ['companies_list', 'company_get', 'reveal_phone_once', 'health'];

let co: SeededCompany;
let lect = '';
let expl = '';
let adm = '';

beforeAll(async () => {
  t = await createTestDb();
  co = await seedCompany(t, 'Lectures SARL');
  await createStaff('r_lect', 'lecture');
  await createStaff('r_expl', 'exploitation');
  await createStaff('r_adm', 'admin');
  lect = await login('r_lect');
  expl = await login('r_expl');
  adm = await login('r_adm');
});

afterAll(async () => {
  await t.db.close();
});

describe('wall: grants, definer, _require first', () => {
  it('app_staff may EXECUTE the four new read functions; app_user / app_auth / PUBLIC none of them', async () => {
    const rows = await t.db.query<{ fn: string; staff: boolean; usr: boolean; auth: boolean; pub: number; definer: boolean; pinned: boolean }>(`
      SELECT p.proname AS fn, has_function_privilege('app_staff', p.oid, 'EXECUTE') AS staff,
             has_function_privilege('app_user', p.oid, 'EXECUTE') AS usr, has_function_privilege('app_auth', p.oid, 'EXECUTE') AS auth,
             (SELECT count(*)::int FROM aclexplode(coalesce(p.proacl, acldefault('f', p.proowner))) a WHERE a.grantee = 0) AS pub,
             p.prosecdef AS definer, EXISTS (SELECT 1 FROM unnest(p.proconfig) c WHERE c LIKE 'search_path=%') AS pinned
        FROM pg_proc p WHERE p.pronamespace = 'staff'::regnamespace AND p.proname = ANY($1) ORDER BY 1`, [NEW_STAFF_FNS]);
    expect(rows.map((r) => r.fn).sort()).toEqual([...NEW_STAFF_FNS].sort());
    expect(rows.every((r) => r.staff && !r.usr && !r.auth && r.pub === 0 && r.definer && r.pinned)).toBe(true);
  });

  it('record_heartbeat and the internal helpers: nobody; report_server_flags: app_auth only (not app_staff, app_user, PUBLIC)', async () => {
    const rows = await t.db.query<{ sig: string; staff: boolean; usr: boolean; auth: boolean; pub: number; owner: string; definer: boolean }>(`
      SELECT p.oid::regprocedure::text AS sig, has_function_privilege('app_staff', p.oid, 'EXECUTE') AS staff,
             has_function_privilege('app_user', p.oid, 'EXECUTE') AS usr, has_function_privilege('app_auth', p.oid, 'EXECUTE') AS auth,
             (SELECT count(*)::int FROM aclexplode(coalesce(p.proacl, acldefault('f', p.proowner))) a WHERE a.grantee = 0) AS pub,
             pg_get_userbyid(p.proowner) AS owner, p.prosecdef AS definer
        FROM pg_proc p
       WHERE p.oid IN ('staff.record_heartbeat(text,boolean,text)'::regprocedure, 'staff._mask_phone(text)'::regprocedure,
                       'staff._company_status(app.plan_state,date,date)'::regprocedure, 'staff._company_people(uuid)'::regprocedure,
                       'staff._job_period(text)'::regprocedure, 'auth.report_server_flags(boolean,boolean,boolean,text)'::regprocedure)
       ORDER BY 1`);
    expect(rows).toHaveLength(6);
    for (const r of rows) {
      expect(r.owner, r.sig).toBe('app_owner');
      expect(r.staff || r.usr || r.pub > 0, r.sig).toBe(false);
      expect(r.auth, r.sig).toBe(r.sig.startsWith('auth.report_server_flags'));
    }
    expect(rows.find((r) => r.sig.startsWith('auth.'))!.definer).toBe(true);
  });

  it('staff._require is the first thing every new staff function does', async () => {
    const rows = await t.db.query<{ fn: string; src: string }>(
      `SELECT p.proname AS fn, p.prosrc AS src FROM pg_proc p WHERE p.pronamespace = 'staff'::regnamespace AND p.proname = ANY($1)`,
      [NEW_STAFF_FNS],
    );
    expect(rows).toHaveLength(4);
    for (const r of rows) {
      expect(r.src, r.fn).toMatch(/^\s*(#variable_conflict use_column\s+)?DECLARE\s+v uuid := staff\._require\(p_token_hash, '(lecture|exploitation|admin)'\);/);
    }
  });

  it('app_staff cannot call record_heartbeat, report_server_flags or the helpers; app_auth cannot call the staff reads', async () => {
    for (const sql of [
      `SELECT staff.record_heartbeat('backup', true, 'x')`,
      `SELECT auth.report_server_flags(true, true, true, 'off')`,
      `SELECT staff._mask_phone('+212612345612')`,
      `SELECT * FROM staff._company_people('${randomUUID()}')`,
    ]) {
      expect(await codeOf(asStaff((q) => q(sql)))).toMatch(/permission denied/);
    }
    const asAuth = (sql: string) =>
      t.asAdmin(async (q) => {
        await q('SET LOCAL ROLE app_auth');
        return q(sql);
      });
    expect(await codeOf(asAuth(`SELECT * FROM staff.companies_list('${'0'.repeat(64)}', NULL, NULL, 1)`))).toMatch(/permission denied/);
    expect(await codeOf(asAuth(`SELECT staff.health('${'0'.repeat(64)}')`))).toMatch(/permission denied/);
    expect(await codeOf(asAuth('SELECT * FROM staff.server_flags'))).toMatch(/permission denied/);
  });

  it('no session -> no_session (unknown, malformed); wrong role -> forbidden_role', async () => {
    for (const th of [tokenHash(), 'nope']) {
      expect(await codeOf(asStaff((q) => q('SELECT * FROM staff.companies_list($1, NULL, NULL, 1)', [th])))).toBe('no_session');
      expect(await codeOf(asStaff((q) => q('SELECT staff.company_get($1, $2)', [th, co.companyId])))).toBe('no_session');
      expect(await codeOf(asStaff((q) => q('SELECT staff.health($1)', [th])))).toBe('no_session');
      expect(await codeOf(asStaff((q) => q('SELECT staff.reveal_phone_once($1, $2, $3, $4, $5)', [th, randomUUID(), co.companyId, co.userIds.owner, 'raison suffisante'])))).toBe('no_session');
    }
    for (const th of [lect, expl]) {
      expect(await codeOf(asStaff((q) => q('SELECT staff.reveal_phone_once($1, $2, $3, $4, $5)', [th, randomUUID(), co.companyId, co.userIds.owner, 'raison suffisante'])))).toBe('forbidden_role');
    }
    // lecture is enough for the reads
    expect(await codeOf(asStaff((q) => q('SELECT staff.health($1)', [lect])))).toBe('ok');
  });

  it('the new staff tables: owner app_owner, RLS forced, nobody else reads them', async () => {
    const rows = await t.db.query<{ name: string; owner: string; forced: boolean; staff: boolean; auth: boolean; usr: boolean }>(`
      SELECT c.relname AS name, pg_get_userbyid(c.relowner) AS owner, c.relforcerowsecurity AS forced,
             has_table_privilege('app_staff', c.oid, 'SELECT') AS staff, has_table_privilege('app_auth', c.oid, 'SELECT') AS auth,
             has_table_privilege('app_user', c.oid, 'SELECT') AS usr
        FROM pg_class c WHERE c.oid IN ('staff.ops_heartbeats'::regclass, 'staff.server_flags'::regclass) ORDER BY 1`);
    expect(rows).toEqual([
      { name: 'ops_heartbeats', owner: 'app_owner', forced: true, staff: false, auth: false, usr: false },
      { name: 'server_flags', owner: 'app_owner', forced: true, staff: false, auth: false, usr: false },
    ]);
  });
});

describe('T19: status mapping follows app._plan_access', () => {
  const ids: Record<string, string> = {};

  beforeAll(async () => {
    // Casablanca today, as app._plan_access sees it.
    const mk = async (label: string, state: string, endOffset: number | null) => {
      const r = await t.db.query<{ id: string }>(
        `INSERT INTO public.companies (name, plan_state, trial_ends_on)
         VALUES ($1, $2::app.plan_state, CASE WHEN $3::int IS NULL THEN NULL ELSE app._casablanca_day(now()) + $3::int END)
         RETURNING id::text AS id`,
        [`T19 ${label}`, state, endOffset],
      );
      ids[label] = r[0]!.id;
    };
    await mk('trial_last_day', 'trial', 1);
    await mk('read_only_day1', 'trial', 0);
    await mk('read_only_day30', 'trial', -29);
    await mk('blocked_day31', 'trial', -30);
    await mk('active', 'active', null);
    await mk('locked', 'locked', null);
    await mk('locked_old_trial', 'locked', -3);
  });

  const EXPECTED: Record<string, [string, string]> = {
    trial_last_day: ['trial', 'full'],
    read_only_day1: ['read_only', 'read_only'],
    read_only_day30: ['read_only', 'read_only'],
    blocked_day31: ['blocked', 'blocked'],
    active: ['active', 'full'],
    locked: ['locked', 'blocked'],
    locked_old_trial: ['locked', 'blocked'],
  };

  it('list: status and access per company, access equal to app._plan_access', async () => {
    const rows = await asStaff((q) =>
      q<{ id: string; name: string; status: string; access: string }>(`SELECT id::text AS id, name, status, access FROM staff.companies_list($1, 'T19 ', NULL, 1)`, [lect]),
    );
    expect(rows).toHaveLength(7);
    const truth = await t.db.query<{ id: string; a: string }>(
      `SELECT id::text AS id, app._plan_access(plan_state, trial_ends_on, app._casablanca_day(now()), grace_until) AS a FROM public.companies WHERE name LIKE 'T19 %'`,
    );
    for (const r of rows) {
      const label = r.name.slice(4);
      expect([r.status, r.access], label).toEqual(EXPECTED[label]);
      expect(r.access, label).toBe(truth.find((x) => x.id === r.id)!.a);
    }
  });

  it('status filter; company_get agrees; unknown status / page 0 / long search -> invalid_input', async () => {
    for (const status of ['trial', 'read_only', 'blocked', 'active', 'locked']) {
      const rows = await asStaff((q) => q<{ name: string }>(`SELECT name FROM staff.companies_list($1, 'T19 ', $2, 1)`, [lect, status]));
      const want = Object.entries(EXPECTED).filter(([, v]) => v[0] === status).map(([k]) => `T19 ${k}`).sort();
      expect(rows.map((r) => r.name).sort(), status).toEqual(want);
    }
    for (const [label, [status, access]] of Object.entries(EXPECTED)) {
      const g = await asStaff((q) => q<{ r: { status: string; access: string } }>('SELECT staff.company_get($1, $2) AS r', [lect, ids[label]]));
      expect([g[0]!.r.status, g[0]!.r.access], label).toEqual([status, access]);
    }
    expect(await codeOf(asStaff((q) => q(`SELECT * FROM staff.companies_list($1, NULL, 'suspended', 1)`, [lect])))).toBe('invalid_input');
    expect(await codeOf(asStaff((q) => q(`SELECT * FROM staff.companies_list($1, NULL, NULL, 0)`, [lect])))).toBe('invalid_input');
    expect(await codeOf(asStaff((q) => q(`SELECT * FROM staff.companies_list($1, $2, NULL, 1)`, [lect, 'x'.repeat(101)])))).toBe('invalid_input');
    expect(await codeOf(asStaff((q) => q('SELECT staff.company_get($1, $2)', [lect, randomUUID()])))).toBe('not_found');
  });

  it('a search with LIKE wildcards matches them literally', async () => {
    const rows = await asStaff((q) => q(`SELECT name FROM staff.companies_list($1, '%', NULL, 1)`, [lect]));
    expect(rows).toEqual([]);
  });
});

describe('company_get: metadata and masked phones; T18 reveal', () => {
  let ownerId = '';
  let adminId = '';

  beforeAll(async () => {
    ownerId = co.userIds.owner;
    adminId = co.userIds.admin;
    await t.db.query(`INSERT INTO auth.credentials (user_id, phone_e164) VALUES ($1, '+212612345612'), ($2, '+212698765434')`, [ownerId, adminId]);
    await t.db.query(`INSERT INTO public.company_sectors (company_id, sector) VALUES ($1, 'btp'), ($1, 'negoce')`, [co.companyId]);
    await t.db.query(`INSERT INTO public.company_industries (company_id, industry, is_primary, detail) VALUES ($1, 'menuiserie', true, NULL), ($1, 'autre', false, 'Texte libre privé')`, [co.companyId]);
    await t.db.query(`SELECT app.admin_set_plan($1, 'trial', 45, 'prolongé pour essai')`, [co.companyId]);
    await t.db.query(`INSERT INTO public.ai_budgets (company_id, monthly_limit_micro_usd) VALUES ($1, 25000000)`, [co.companyId]);
  });

  it('owner and set-up employee: name + masked phone (+2126••••••12); budget, history, sectors', async () => {
    const r = (await asStaff((q) => q<{ r: Record<string, unknown> }>('SELECT staff.company_get($1, $2) AS r', [lect, co.companyId])))[0]!.r;
    expect(r.people).toEqual([
      { userId: ownerId, kind: 'owner', name: SEED_DISPLAY_NAMES.owner, phoneMasked: '+2126••••••12' },
      { userId: adminId, kind: 'setup', name: SEED_DISPLAY_NAMES.admin, phoneMasked: '+2126••••••34' },
    ]);
    expect(JSON.stringify(r)).not.toContain('612345612');
    expect(r.sectors).toEqual(['btp', 'negoce']);
    // 1370: the owner's industry codes next to the sectors, read only, never the free text
    expect(r.industries).toEqual([{ industry: 'menuiserie', primary: true }, { industry: 'autre', primary: false }]);
    expect(JSON.stringify(r)).not.toContain('Texte libre');
    expect(r.aiBudget).toEqual({ limitMicroUsd: 25000000, monthSpentMicroUsd: 0 });
    expect((r.planEvents as { toState: string; note: string }[])[0]).toMatchObject({ toState: 'trial', note: 'prolongé pour essai' });
    expect(Object.keys(r).sort()).toEqual(
      ['access', 'activeLogins', 'activeUsers', 'aiBudget', 'aiSwitches', 'billing', 'bytesUsed', 'constructionPack', 'createdAt', 'extraAiDocs',
        'graceUntil', 'id', 'industries', 'lastActivityDay', 'maxLogins', 'monthlyAiDocs', 'name', 'paidUntil', 'people', 'planEvents', 'planState',
        'planTier', 'quotaBytes', 'sectors', 'status', 'trialEndsOn', 'usedAiDocs'].sort(),
    );
  });

  const reveal = (th: string, event: string, user: string, reason = 'rappel du gérant avant la fiche') =>
    asStaff((q) => q<{ r: { phone: string | null; userId: string } }>('SELECT staff.reveal_phone_once($1, $2, $3, $4, $5) AS r', [th, event, co.companyId, user, reason]));

  const auditRows = (event: string) =>
    t.db.query<{ action: string; reason: string; target: string; company_id: string; after: unknown; staff_id: string }>(
      'SELECT action, reason, target, company_id::text AS company_id, after, staff_id::text AS staff_id FROM staff.audit_log WHERE client_event_id = $1',
      [event],
    );

  it('reveal needs role admin (D1-bis: no step-up, a reason)', async () => {
    expect(await codeOf(reveal(lect, randomUUID(), ownerId))).toBe('forbidden_role');
    expect(await codeOf(reveal(expl, randomUUID(), ownerId))).toBe('forbidden_role');
  });

  it('reason missing / short -> invalid_input, nothing written; not a listed person -> not_found', async () => {
    const e1 = randomUUID();
    expect(await codeOf(reveal(adm, e1, ownerId, 'court'))).toBe('invalid_input');
    expect(await auditRows(e1)).toHaveLength(0);
    expect(await codeOf(reveal(adm, randomUUID(), co.userIds.magasin))).toBe('not_found');
  });

  it('reveal: full phone, one journal row without the phone; replay same answer, one row', async () => {
    const event = randomUUID();
    const first = (await reveal(adm, event, ownerId))[0]!.r;
    expect(first).toEqual({ companyId: co.companyId, userId: ownerId, phone: '+212612345612' });
    const rows = await auditRows(event);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ action: 'company.reveal_phone', reason: 'rappel du gérant avant la fiche', target: ownerId, company_id: co.companyId });
    expect(JSON.stringify(rows[0])).not.toContain('612345612');
    const ev = await t.db.query<{ result: unknown }>('SELECT result FROM staff.admin_events WHERE client_event_id = $1', [event]);
    expect(JSON.stringify(ev[0]!.result)).not.toContain('612345612');
    // replay: the same answer, still one journal row
    expect((await reveal(adm, event, ownerId))[0]!.r).toEqual(first);
    expect(await auditRows(event)).toHaveLength(1);
    // same event, other content -> invalid_event
    expect(await codeOf(reveal(adm, event, adminId))).toBe('invalid_event');
  });
});

describe('heartbeats, server flags, T24 health', () => {
  it('health before anything is reported: unknown jobs, null flags', async () => {
    const h = (await asStaff((q) => q<{ r: Record<string, unknown> }>('SELECT staff.health($1) AS r', [lect])))[0]!.r;
    expect(h.flags).toEqual({ sms: null, email: null, ai_client: null, inbox_reader: null });
    expect((h.jobs as { state: string }[]).every((j) => j.state === 'unknown')).toBe(true);
    // The highest migration file (any order is allowed, so the last name sorted): not pinned here, health.test pins it.
    const lastMigration = readdirSync(new URL('../migrations/', import.meta.url)).filter((f) => f.endsWith('.sql')).sort().at(-1)!.replace(/\.sql$/, '');
    expect(h.lastMigration).toBe(lastMigration);
  });

  it('record_heartbeat (migration login): ok / failed / late; last_ok_at kept on a failure; detail alphabet checked', async () => {
    await t.db.query(`SELECT staff.record_heartbeat('backup', true, 'exit=0')`);
    await t.db.query(`SELECT staff.record_heartbeat('backup', false, 'exit=1')`);
    await t.db.query(`SELECT staff.record_heartbeat('health_beat', true, 'root_free=42% backup_free=40%')`);
    await t.db.query(`SELECT staff.record_heartbeat('purge_drive', true, 'exit=0')`);
    await t.db.query(`UPDATE staff.ops_heartbeats SET at = now() - interval '48 hours 1 minute' WHERE job = 'purge_drive'`);
    expect(await codeOf(t.db.query(`SELECT staff.record_heartbeat('rm_rf', true, 'x')`))).toMatch(/check constraint/);
    expect(await codeOf(t.db.query(`SELECT staff.record_heartbeat('backup', true, 'KEY="abc"; DROP')`))).toMatch(/check constraint/);
    const h = (await asStaff((q) => q<{ r: { jobs: { job: string; state: string; detail: string | null; lastOkAt: string | null }[] } }>('SELECT staff.health($1) AS r', [lect])))[0]!.r;
    const by = Object.fromEntries(h.jobs.map((j) => [j.job, j]));
    expect(by.backup).toMatchObject({ state: 'failed', detail: 'exit=1' });
    expect(by.backup!.lastOkAt).not.toBeNull();
    expect(by.health_beat).toMatchObject({ state: 'ok', detail: 'root_free=42% backup_free=40%' });
    expect(by.purge_drive!.state).toBe('late');
    expect(by.import_notices!.state).toBe('unknown');
  });

  it('0700: the shared notice reader beats too (deploy/mosaid.sh notice-reader); listed last, daily', async () => {
    await t.db.query(`SELECT staff.record_heartbeat('notice_reader', true, 'exit=0')`);
    const h = (await asStaff((q) => q<{ r: { jobs: { job: string; state: string }[] } }>('SELECT staff.health($1) AS r', [lect])))[0]!.r;
    expect(h.jobs.find((j) => j.job === 'notice_reader')).toMatchObject({ job: 'notice_reader', state: 'ok' });
  });

  it('0761: the finance agent beats too (deploy/mosaid.sh finance-agent); listed last, daily', async () => {
    const before = (await asStaff((q) => q<{ r: { jobs: { job: string; state: string }[] } }>('SELECT staff.health($1) AS r', [lect])))[0]!.r;
    expect(before.jobs.at(-1)).toMatchObject({ job: 'finance_agent', state: 'unknown' });
    await t.db.query(`SELECT staff.record_heartbeat('finance_agent', false, 'exit=1')`);
    const h = (await asStaff((q) => q<{ r: { jobs: { job: string; state: string }[] } }>('SELECT staff.health($1) AS r', [lect])))[0]!.r;
    expect(h.jobs.at(-1)).toMatchObject({ job: 'finance_agent', state: 'failed' });
  });

  it('report_server_flags (app_auth): yes / no only; an unknown reader mode -> invalid_input', async () => {
    const asAuth = (sql: string, p: unknown[]) =>
      t.asAdmin(async (q) => {
        await q('SET LOCAL ROLE app_auth');
        return q(sql, p);
      });
    await asAuth('SELECT auth.report_server_flags($1, $2, $3, $4)', [true, false, true, 'fake']);
    expect(await codeOf(asAuth('SELECT auth.report_server_flags($1, $2, $3, $4)', [true, false, true, 'sk-ant-123']))).toBe('invalid_input');
    expect(await codeOf(asAuth('SELECT auth.report_server_flags($1, $2, $3, $4)', [true, null, true, 'off']))).toBe('invalid_input');
    const h = (await asStaff((q) => q<{ r: Record<string, unknown> }>('SELECT staff.health($1) AS r', [lect])))[0]!.r;
    expect(h.flags).toEqual({ sms: 'yes', email: 'no', ai_client: 'yes', inbox_reader: 'yes' });
    const vals = await t.db.query<{ value: string }>('SELECT value FROM staff.server_flags');
    expect(vals.every((v) => v.value === 'yes' || v.value === 'no')).toBe(true);
  });

  it('health counts failed and stuck inbox items, lists the last 7 notice runs', async () => {
    const before = (await asStaff((q) => q<{ r: { inbox: { failed: number; stuckReading: number } } }>('SELECT staff.health($1) AS r', [lect])))[0]!.r.inbox;
    await t.asAdmin(async (q) => {
      await q('SET LOCAL session_replication_role = replica');
      await q(
        `INSERT INTO public.inbox_items (company_id, sender_user_id, status, client_event_id, next_attempt_at)
         VALUES ($1, $2, 'failed', gen_random_uuid(), NULL), ($1, $2, 'reading', gen_random_uuid(), now() - interval '2 hours'),
                ($1, $2, 'reading', gen_random_uuid(), now() + interval '5 minutes')`,
        [co.companyId, co.userIds.owner],
      );
    });
    for (let i = 0; i < 9; i++) await t.db.query(`INSERT INTO public.notice_import_runs (started_at) VALUES (now() - make_interval(days => $1))`, [i]);
    const h = (await asStaff((q) => q<{ r: { inbox: { failed: number; stuckReading: number }; noticeRuns: unknown[]; databaseBytes: number } }>('SELECT staff.health($1) AS r', [lect])))[0]!.r;
    expect(h.inbox).toEqual({ failed: before.failed + 1, stuckReading: before.stuckReading + 1 });
    expect(h.noticeRuns).toHaveLength(7);
    expect(h.databaseBytes).toBeGreaterThan(0);
  });
});
