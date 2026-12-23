// 0205: Mosaid staff core — the role wall, sessions, lock-out, password change, journal (plan T1–T4,
// T6, T16, D1-bis: e-mail + password only). Hash comparisons live in the admin program
// (api/test/admin-auth.test.ts); here the database is driven directly with made-up hashes and the
// "ok" the program would send.
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { Db } from '../src/db.js';
import { createTestDb, MIGRATIONS_DIR, type TestDb } from '../src/testing.js';

let t: TestDb;

beforeAll(async () => {
  t = await createTestDb();
});

afterAll(async () => {
  await t.db.close();
});

const hex = (n: number) => randomBytes(n).toString('hex');
const fakeHash = () => `scrypt$1024$8$1$${hex(32)}`;
const tokenHash = () => createHash('sha256').update(randomBytes(32)).digest('hex');
const mail = (name: string) => `${name}@mosaid.test`;

const asStaff = <T>(fn: (q: Db['query']) => Promise<T>) =>
  t.asAdmin(async (q) => {
    await q('SET LOCAL ROLE app_staff');
    return fn(q);
  });

/** Runs fn as another session user, then back to the original one (PGlite ignores RESET SESSION AUTHORIZATION). */
async function asRole(role: string, fn: () => Promise<void>): Promise<void> {
  const orig = (await t.db.query<{ u: string }>('SELECT session_user AS u'))[0]!.u;
  await t.db.query(`SET SESSION AUTHORIZATION ${role}`);
  try {
    await fn();
  } finally {
    await t.db.query(`SET SESSION AUTHORIZATION "${orig}"`);
  }
}

const codeOf = async (p: Promise<unknown>): Promise<string> => {
  try {
    await p;
    return 'ok';
  } catch (e) {
    return String((e as Error).message);
  }
};

async function createStaff(name: string, role: 'lecture' | 'exploitation' | 'admin', temporary = false): Promise<string> {
  const r = await t.db.query<{ id: string }>('SELECT staff.create_staff($1, $2, $3, $4, $5) AS id', [mail(name), `Nom ${name}`, role, fakeHash(), hex(16)]);
  const id = r[0]!.id;
  if (!temporary) await t.db.query('UPDATE staff.staff_users SET pw_temporary = false WHERE id = $1', [id]);
  return id;
}

async function login(name: string): Promise<string> {
  const th = tokenHash();
  const rows = await asStaff(async (q) => {
    const b = await q<{ state: string }>('SELECT state FROM staff.begin_login($1, $2)', [mail(name), '10.0.0.1']);
    expect(b[0]?.state).toBe('ok');
    return q('SELECT * FROM staff.finish_login($1, true, $2, $3)', [mail(name), th, '10.0.0.1']);
  });
  expect(rows).toHaveLength(1);
  return th;
}

const failLogin = (name: string) =>
  asStaff(async (q) => {
    const b = await q<{ state: string; pw_hash: string | null }>('SELECT state, pw_hash FROM staff.begin_login($1, NULL)', [mail(name)]);
    await q('SELECT * FROM staff.finish_login($1, false, $2, NULL)', [mail(name), tokenHash()]);
    return b[0]!;
  });

const sessionOf = (th: string) => codeOf(asStaff((q) => q('SELECT * FROM staff.session($1)', [th])));

const disable = (th: string, target: string, event = randomUUID(), reason = 'départ du collaborateur') =>
  asStaff((q) => q<{ r: Record<string, unknown> }>('SELECT staff.staff_disable_once($1, $2, $3, $4) AS r', [th, event, target, reason]));

const lockMinutes = (id: string) =>
  t.db
    .query<{ mins: number; lock_count: number }>(`SELECT round(extract(epoch FROM locked_until - now()) / 60)::int AS mins, lock_count FROM staff.staff_users WHERE id = $1`, [id])
    .then((r) => r[0]!);

describe('T1/T2: the role wall (catalog)', () => {
  it('app_staff: NOLOGIN, no BYPASSRLS, owns nothing, no privilege on any table or sequence in any schema', async () => {
    const r = await t.db.query<{ login: boolean; bypass: boolean; owned: number; tables: string[] | null; seqs: string[] | null }>(`
      SELECT (SELECT rolcanlogin FROM pg_roles WHERE rolname = 'app_staff') AS login,
             (SELECT rolbypassrls FROM pg_roles WHERE rolname = 'app_staff') AS bypass,
             (SELECT count(*)::int FROM pg_class WHERE relowner = 'app_staff'::regrole) AS owned,
             (SELECT array_agg(n.nspname || '.' || c.relname ORDER BY 1)
                FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
               WHERE c.relkind IN ('r', 'p', 'v', 'm', 'f')
                 AND n.nspname NOT IN ('pg_catalog', 'information_schema') AND n.nspname NOT LIKE 'pg_toast%'
                 AND has_table_privilege('app_staff', c.oid, 'SELECT,INSERT,UPDATE,DELETE,TRUNCATE,REFERENCES,TRIGGER')) AS tables,
             (SELECT array_agg(n.nspname || '.' || c.relname ORDER BY 1)
                FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
               WHERE c.relkind = 'S' AND n.nspname NOT IN ('pg_catalog', 'information_schema')
                 AND CASE WHEN c.relkind = 'S' THEN has_sequence_privilege('app_staff', c.oid, 'USAGE,SELECT,UPDATE') ELSE false END) AS seqs`);
    expect(r[0]).toEqual({ login: false, bypass: false, owned: 0, tables: null, seqs: null });
  });

  it('every function app_staff may execute (outside pg_catalog) is in schema staff, SECURITY DEFINER, search_path pinned', async () => {
    const rows = await t.db.query<{ fn: string; schema: string; definer: boolean; pinned: boolean }>(`
      SELECT p.oid::regprocedure::text AS fn, n.nspname AS schema, p.prosecdef AS definer,
             coalesce(EXISTS (SELECT 1 FROM unnest(p.proconfig) c WHERE c LIKE 'search_path=%'), false) AS pinned
        FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
       WHERE n.nspname NOT IN ('pg_catalog', 'information_schema')
         AND has_schema_privilege('app_staff', n.oid, 'USAGE')
         AND has_function_privilege('app_staff', p.oid, 'EXECUTE')
       ORDER BY 1`);
    expect(rows.map((r) => r.fn).sort()).toEqual(
      [
        'staff.audit_list(text,jsonb,integer)',
        'staff.begin_login(text,text)',
        'staff.begin_password_change(text)',
        'staff.companies_list(text,text,text,integer)',
        'staff.company_get(text,uuid)',
        'staff.finish_login(text,boolean,text,text)',
        'staff.finish_password_change(text,boolean,text,text)',
        'staff.health(text)',
        'staff.logout(text)',
        'staff.note_refused(text,text)',
        'staff.reveal_phone_once(text,uuid,uuid,uuid,text)',
        'staff.session(text)',
        'staff.staff_disable_once(text,uuid,uuid,text)',
        'staff.staff_list(text)',
        // 1612 (the WhatsApp inbox)
        'staff.wa_delete_once(text,uuid,uuid,text)',
        'staff.wa_list(text,text,integer)',
        'staff.wa_mark_read(text,uuid,timestamp with time zone)',
        'staff.wa_media(text,uuid)',
        'staff.wa_reply_once(text,uuid,uuid,uuid,text)',
        'staff.wa_set_bot_once(text,uuid,uuid,boolean)',
        'staff.wa_thread(text,uuid,uuid)',
        'staff.wa_unread(text)',
        // 0207
        'staff.add_sector_once(text,uuid,uuid,text,text)',
        'staff.set_ai_budget_once(text,uuid,uuid,bigint,text)',
        'staff.set_ai_switch_once(text,uuid,uuid,text,boolean,text,text,text,text,boolean)',
        'staff.set_construction_pack_once(text,uuid,uuid,boolean,text)',
        'staff.set_plan_once(text,uuid,uuid,text,integer,text)',
        'staff.set_storage_quota_once(text,uuid,uuid,bigint,text)',
        // 0208
        'staff.ai_usage_by_company(text,text)',
        'staff.ai_usage_company(text,uuid,text)',
        'staff.demo_counts(text)',
        'staff.demo_export_once(text,uuid,date,text)',
        'staff.demo_list(text,text,date,integer)',
        'staff.demo_set_status_once(text,uuid,uuid,text,text)',
        // 0209
        'staff.create_company_once(text,uuid,text,jsonb,jsonb,text,integer,uuid,text,boolean,text,text,text)', // 0759: + p_outside_vat; 1380: + p_link_hash, p_link_to, p_link_sealed
        'staff.issue_sheet_once(text,uuid,uuid,uuid,text,integer,text)',
        'staff.owners_not_activated(text,integer)',
        // plans (0423)
        'staff.add_ai_doc_pack_once(text,uuid,uuid,integer,text)',
        'staff.set_plan_tier_once(text,uuid,uuid,text,text)',
        // 1351: one platform payment account (replaces the per-company 1350 RIB)
        'staff.payment_account(text)',
        'staff.set_payment_account_once(text,uuid,text,text,text,text)',
        // 1360: the demo review screen (blocks and warnings)
        'staff.demo_review(text,uuid)',
        // 1380: the activation link (re-send, statuses; the reminder job has no staff session, like begin_login)
        'staff.resend_activation_once(text,uuid,uuid,uuid,text,text,integer,text,text)',
        'staff.activation_statuses(text,uuid[])',
        'staff.activation_job_due()',
        'staff.activation_job_remind(uuid,text,text,text)',
        'staff.activation_job_expired(uuid)',
        // 1391: paid subscriptions (plan choice, payment received, grace, reads)
        'staff.record_plan_choice_once(text,uuid,uuid,text,text,bigint,text,text)',
        'staff.record_payment_once(text,uuid,uuid,date,bigint,text,jsonb,text)',
        'staff.set_paid_until_once(text,uuid,uuid,date,text)', // 1392
        'staff.extend_grace_once(text,uuid,uuid,integer,text)',
        'staff.subscription_get(text,uuid)',
        'staff.payment_invoice(text,uuid,uuid)',
        // 1480: self-service sign-ups (list, block, approve, reject)
        'staff.self_signup_list(text,text,integer)',
        'staff.self_signup_block_once(text,uuid,uuid,text)',
        'staff.approve_signup_once(text,uuid,uuid,text,text,text,integer)',
        'staff.reject_signup_once(text,uuid,uuid,text)',
        // 1492: tenants directory, renewals, executive KPIs, virement activation (owner approved 2026-12-09)
        'staff.tenants_list(text,text,text,text,text,text,text,text,integer)',
        'staff.tenants_filters(text)',
        'staff.tenants_search(text,text)',
        'staff.renewals_list(text,integer)',
        'staff.tenant_overview(text,uuid)',
        'staff.executive_kpis(text)',
        'staff.activate_virement_once(text,uuid,uuid,text,text,date,bigint,text,jsonb,text)',
        // 1493: activity radar, audit search, infrastructure pulse (owner approved 2026-12-09)
        'staff.company_radar(text,text,text,text,text,integer)',
        'staff.audit_search(text,jsonb,integer)',
        'staff.audit_facets(text)',
        'staff.infra_pulse(text)',
        // 1494: staff PIN, role gate, suspend behind the PIN, module switches
        'staff.pin_status(text)',
        'staff.begin_pin_check(text,text)',
        'staff.finish_pin_check(text,text,boolean,text,text)',
        'staff.require_pin(text,text)',
        'staff.check_role(text,text,boolean)',
        'staff.set_plan_pinned(text,uuid,uuid,text,integer,text)',
        'staff.company_modules_get(text,uuid)',
        'staff.company_modules_list(text,text,integer)',
        'staff.set_company_module_once(text,uuid,uuid,text,boolean,text)',
        // 1519: the activation form's references and recorded discount (the overview keeps its 1518 keys)
        'staff.activation_ref_get(text,uuid)',
      ].sort(),
    );
    expect(rows.filter((r) => r.schema !== 'staff' || !r.definer || !r.pinned)).toEqual([]);
  });

  it('no TOTP or step-up is left anywhere in schema staff (D1-bis)', async () => {
    const r = await t.db.query<{ n: number }>(`
      SELECT (SELECT count(*) FROM pg_proc p WHERE p.pronamespace = 'staff'::regnamespace AND (p.proname ~ 'step|totp' OR p.prosrc ~* 'totp|step_up'))
           + (SELECT count(*) FROM pg_attribute a JOIN pg_class c ON c.oid = a.attrelid
               WHERE c.relnamespace = 'staff'::regnamespace AND a.attname ~ 'totp|step_up' AND NOT a.attisdropped) AS n`);
    expect(Number(r[0]!.n)).toBe(0);
  });

  it('app_user / app_auth / PUBLIC: no USAGE on schema staff, no EXECUTE on any staff function, no staff table', async () => {
    const r = await t.db.query<{ who: string; usage: boolean; fns: number; tables: number }>(`
      SELECT w.who,
             has_schema_privilege(w.who, 'staff', 'USAGE') AS usage,
             (SELECT count(*)::int FROM pg_proc p WHERE p.pronamespace = 'staff'::regnamespace AND has_function_privilege(w.who, p.oid, 'EXECUTE')) AS fns,
             (SELECT count(*)::int FROM pg_class c WHERE c.relnamespace = 'staff'::regnamespace AND c.relkind IN ('r', 'S')
                AND (has_table_privilege(w.who, c.oid, 'SELECT') OR has_table_privilege(w.who, c.oid, 'INSERT')
                     OR has_table_privilege(w.who, c.oid, 'UPDATE') OR has_table_privilege(w.who, c.oid, 'DELETE'))) AS tables
        FROM (VALUES ('app_user'), ('app_auth'), ('app_notice_importer')) w(who)`);
    expect(r.every((x) => !x.usage && x.fns === 0 && x.tables === 0)).toBe(true);
    const pub = await t.db.query<{ n: number }>(`
      SELECT (SELECT count(*) FROM pg_namespace n, aclexplode(n.nspacl) a WHERE n.nspname = 'staff' AND a.grantee = 0)
           + (SELECT count(*) FROM pg_proc p, aclexplode(coalesce(p.proacl, acldefault('f', p.proowner))) a WHERE p.pronamespace = 'staff'::regnamespace AND a.grantee = 0)
           + (SELECT count(*) FROM pg_class c, aclexplode(c.relacl) a WHERE c.relnamespace = 'staff'::regnamespace AND a.grantee = 0) AS n`);
    expect(Number(pub[0]!.n)).toBe(0);
  });

  it('staff tables: owner app_owner, RLS enabled and forced, policies TO app_owner only', async () => {
    const rows = await t.db.query<{ name: string; owner: string; rls: boolean; forced: boolean; bad_policies: number; policies: number }>(`
      SELECT c.relname AS name, pg_get_userbyid(c.relowner) AS owner, c.relrowsecurity AS rls, c.relforcerowsecurity AS forced,
             (SELECT count(*)::int FROM pg_policy p WHERE p.polrelid = c.oid) AS policies,
             (SELECT count(*)::int FROM pg_policy p WHERE p.polrelid = c.oid AND p.polroles <> ARRAY['app_owner'::regrole]::oid[]) AS bad_policies
        FROM pg_class c WHERE c.relnamespace = 'staff'::regnamespace AND c.relkind = 'r' ORDER BY 1`);
    // 0206: ops_heartbeats, server_flags
    expect(rows.map((r) => r.name)).toEqual(['admin_events', 'audit_log', 'auth_events', 'ops_heartbeats', 'pin_events', 'pin_sessions', 'pin_state', 'server_flags', 'sessions', 'staff_users', 'wa_conversations', 'wa_media', 'wa_messages']); // 1494: pin_*; 1612: wa_*
    expect(rows.every((r) => r.owner === 'app_owner' && r.rls && r.forced && r.policies === 1 && r.bad_policies === 0)).toBe(true);
  });

  it('app_staff reads no table directly, and cannot call the migration-login or internal functions', async () => {
    expect(await codeOf(asStaff((q) => q('SELECT 1 FROM staff.staff_users')))).toMatch(/permission denied/);
    expect(await codeOf(asStaff((q) => q('SELECT 1 FROM public.companies')))).toMatch(/permission denied/);
    for (const sql of [
      `SELECT staff.create_staff('x1@a.ma', 'X', 'admin', 'h', 's')`,
      `SELECT staff.reset_staff('x1@a.ma', 'h', 's')`,
      `SELECT staff.disable_staff('x1@a.ma', 'raison suffisante')`,
      `SELECT staff.enable_staff('x1@a.ma', 'raison suffisante')`,
      `SELECT staff.audit_cli('a.b', NULL, NULL, 'raison suffisante', NULL, NULL)`,
      `SELECT staff._audit('cli', NULL, 'a.b', NULL, NULL, 'raison suffisante', NULL, NULL, NULL)`,
      `SELECT staff._require('${'0'.repeat(64)}', 'lecture')`,
    ]) {
      expect(await codeOf(asStaff((q) => q(sql)))).toMatch(/permission denied/);
    }
  });

  it('the customer roles cannot become app_staff (erp_api-like login: NOINHERIT member of app_user + app_auth)', async () => {
    const r = `zz_api_like_${hex(4)}`;
    await t.db.query(`CREATE ROLE ${r} LOGIN NOINHERIT NOBYPASSRLS`);
    await t.db.query(`GRANT app_user, app_auth TO ${r}`);
    await asRole(r, async () => {
      expect(await codeOf(t.db.query('SET ROLE app_staff'))).toMatch(/permission denied/);
      await t.db.query('SET ROLE app_auth');
      expect(await codeOf(t.db.query(`SELECT * FROM staff.session('${'0'.repeat(64)}')`))).toMatch(/permission denied/);
      await t.db.query('RESET ROLE');
    });
  });

  it('0205 refuses to make app_staff without CREATEROLE: app_staff_missing (role block re-run as a plain role)', async () => {
    const sql = readFileSync(`${MIGRATIONS_DIR}/0205_staff_core.sql`, 'utf8');
    const block = /DO \$\$\s*BEGIN\s*IF NOT EXISTS \(SELECT 1 FROM pg_roles WHERE rolname = 'app_staff'\)[\s\S]*?END \$\$;/.exec(sql)?.[0];
    expect(block).toBeDefined();
    const r = `zz_migrator_like_${hex(4)}`;
    await t.db.query(`CREATE ROLE ${r} NOLOGIN NOCREATEROLE`);
    await asRole(r, async () => {
      expect(await codeOf(t.db.exec(block!.replaceAll("'app_staff'", "'app_staff_probe'")))).toMatch(/^app_staff_missing: run deploy\/admin-login\.sql/);
    });
  });

  it('audit meta: every staff write function (*_once, finish_password_change) writes the journal (staff._audit)', async () => {
    const rows = await t.db.query<{ name: string; src: string }>(
      `SELECT p.proname AS name, p.prosrc AS src FROM pg_proc p WHERE p.pronamespace = 'staff'::regnamespace AND (p.proname LIKE '%\\_once' OR p.proname = 'finish_password_change')`,
    );
    expect(rows.map((r) => r.name).sort()).toEqual(
      expect.arrayContaining([
        'finish_password_change', 'reveal_phone_once', 'staff_disable_once',
        // 0207
        'set_plan_once', 'set_construction_pack_once', 'add_sector_once', 'set_ai_switch_once', 'set_ai_budget_once', 'set_storage_quota_once',
        // 0208
        'demo_set_status_once', 'demo_export_once',
        // 0209
        'create_company_once', 'issue_sheet_once',
        // 1380
        'resend_activation_once',
        // 1391
        'record_plan_choice_once', 'record_payment_once', 'extend_grace_once', 'set_paid_until_once',
      ]),
    );
    expect(rows.filter((r) => !r.src.includes('staff._audit')).map((r) => r.name)).toEqual([]);
  });
});

describe('T3: no session, no answer (7 days at most, 12 hours idle)', () => {
  const ARG: Record<string, string> = { text: `'x'`, uuid: `'${randomUUID()}'`, integer: '1', boolean: 'false', bigint: '1', jsonb: `'{}'::jsonb` };
  let fns: { name: string; args: string[] }[] = [];

  beforeAll(async () => {
    const rows = await t.db.query<{ name: string; args: string }>(`
      SELECT p.proname AS name, pg_get_function_identity_arguments(p.oid) AS args
        FROM pg_proc p WHERE p.pronamespace = 'staff'::regnamespace AND has_function_privilege('app_staff', p.oid, 'EXECUTE')
         AND p.proname NOT IN ('begin_login', 'finish_login') AND p.proname NOT LIKE 'activation\_job\_%' ORDER BY 1`);
    fns = rows.map((r) => ({ name: r.name, args: r.args.split(',').map((a) => a.trim().split(' ').slice(-1)[0]!) }));
    // 0205: 8; 0206: + companies_list, company_get, reveal_phone_once, health; 0207: + 6 company writes;
    // 0208: + demo_list, demo_counts, demo_set_status_once, demo_export_once, ai_usage_by_company, ai_usage_company;
    // 0209: + create_company_once, issue_sheet_once, owners_not_activated
    // plans (0423): + set_plan_tier_once, add_ai_doc_pack_once
    // 1351: + payment_account, set_payment_account_once (1350's per-company RIB function is dropped).
    // 1380: + resend_activation_once, activation_statuses (the three activation_job_* have no session, like begin_login)
    expect(fns.length).toBe(73); // 1612: + 8 wa_*; 1519: + activation_ref_get; 1492: + 7 tenants/KPI/activation; 1493: + 4 radar/audit/infra (owner approved 2026-12-09); 1494: + pin_status, begin_pin_check, finish_pin_check, require_pin, check_role, set_plan_pinned, company_modules_get / _list, set_company_module_once (was 44); 1360: + demo_review; 1391: + 5 subscription functions; 1380: + 2; 1480: + 4 self-signup
    await createStaff('t3admin', 'admin');
  });

  const callAll = async (th: string) => {
    const out: Record<string, string> = {};
    for (const f of fns) {
      expect(f.args[0]).toBe('text');
      const rest = f.args.slice(1).map((a) => ARG[a] ?? 'NULL');
      out[f.name] = await codeOf(asStaff((q) => q(`SELECT * FROM staff.${f.name}('${th}'${rest.map((a) => `, ${a}`).join('')})`)));
    }
    return out;
  };
  const allNoSession = (o: Record<string, string>) => Object.values(o).every((c) => c === 'no_session');

  it('unknown token hash, and a malformed one', async () => {
    expect(allNoSession(await callAll(tokenHash()))).toBe(true);
    expect(allNoSession(await callAll('not-a-hash'))).toBe(true);
  });

  it('expired (7 days), idle (> 12 h), revoked, staff disabled', async () => {
    const mk = async (fix: string) => {
      const th = await login('t3admin');
      await t.db.query(`UPDATE staff.sessions SET ${fix} WHERE token_hash = $1`, [th]);
      return th;
    };
    expect(allNoSession(await callAll(await mk(`expires_at = now() - interval '1 second'`)))).toBe(true);
    expect(allNoSession(await callAll(await mk(`last_seen_at = now() - interval '12 hours 1 second'`)))).toBe(true);
    expect(allNoSession(await callAll(await mk('revoked_at = now()')))).toBe(true);
    const th = await login('t3admin');
    await t.db.query(`UPDATE staff.staff_users SET active = false WHERE email = $1`, [mail('t3admin')]);
    try {
      expect(allNoSession(await callAll(th))).toBe(true);
    } finally {
      await t.db.query(`UPDATE staff.staff_users SET active = true WHERE email = $1`, [mail('t3admin')]);
    }
  });

  it('a session lasts 7 days at most; idle 11 h 59 still answers, and each call moves last_seen_at', async () => {
    const th = await login('t3admin');
    const life = await t.db.query<{ h: number }>(`SELECT round(extract(epoch FROM expires_at - created_at) / 3600)::int AS h FROM staff.sessions WHERE token_hash = $1`, [th]);
    expect(life[0]!.h).toBe(7 * 24);
    await t.db.query(`UPDATE staff.sessions SET last_seen_at = now() - interval '11 hours 59 minutes' WHERE token_hash = $1`, [th]);
    const s = await asStaff((q) => q<{ email: string; role: string }>('SELECT email, role FROM staff.session($1)', [th]));
    expect(s[0]).toEqual({ email: mail('t3admin'), role: 'admin' });
    const seen = await t.db.query<{ fresh: boolean }>(`SELECT last_seen_at > now() - interval '1 minute' AS fresh FROM staff.sessions WHERE token_hash = $1`, [th]);
    expect(seen[0]!.fresh).toBe(true);
    // 7 days from creation, even when used every hour
    await t.db.query(`UPDATE staff.sessions SET created_at = now() - interval '7 days', expires_at = now() - interval '1 second' WHERE token_hash = $1`, [th]);
    expect(await sessionOf(th)).toBe('no_session');
  });
});

describe('T4: role and first-login gates', () => {
  it('wrong role -> forbidden_role; note_refused records it and takes nothing else', async () => {
    const lect = await createStaff('t4lect', 'lecture');
    const other = await createStaff('t4other', 'lecture');
    const th = await login('t4lect');
    expect(await codeOf(disable(th, other))).toBe('forbidden_role');
    await asStaff((q) => q(`SELECT staff.note_refused($1, 'forbidden_role')`, [th]));
    for (const what of ['forged_admin_event', 'step_up_required', 'login_ok', "Robert'); DROP", '']) {
      expect(await codeOf(asStaff((q) => q('SELECT staff.note_refused($1, $2)', [th, what])))).toBe('invalid_input');
    }
    const ev = await t.db.query<{ detail: string }>(`SELECT detail FROM staff.auth_events WHERE staff_id = $1 AND kind = 'refused'`, [lect]);
    expect(ev).toEqual([{ detail: 'forbidden_role' }]);
  });

  it('temporary password: only session / logout / password change answer until it is changed', async () => {
    await createStaff('t4new', 'admin', true);
    const th = await login('t4new');
    const s = await asStaff((q) => q<{ must_change_password: boolean }>('SELECT must_change_password FROM staff.session($1)', [th]));
    expect(s[0]!.must_change_password).toBe(true);
    expect(await codeOf(asStaff((q) => q('SELECT * FROM staff.staff_list($1)', [th])))).toBe('password_change_required');
    expect(await codeOf(asStaff((q) => q('SELECT * FROM staff.audit_list($1, $2, 1)', [th, {}])))).toBe('password_change_required');
    expect(await codeOf(asStaff((q) => q('SELECT * FROM staff.companies_list($1, NULL, NULL, 1)', [th])))).toBe('password_change_required');
    const ok = await asStaff(async (q) => {
      expect((await q<{ state: string }>('SELECT state FROM staff.begin_password_change($1)', [th]))[0]!.state).toBe('ok');
      return (await q<{ ok: boolean }>('SELECT staff.finish_password_change($1, true, $2, $3) AS ok', [th, fakeHash(), hex(16)]))[0]!.ok;
    });
    expect(ok).toBe(true);
    expect(await asStaff((q) => q('SELECT * FROM staff.staff_list($1)', [th]))).not.toHaveLength(0);
    const a = await t.db.query<{ action: string; reason: string }>(`SELECT action, reason FROM staff.audit_log WHERE action = 'staff.password_changed'`);
    expect(a).toEqual([{ action: 'staff.password_changed', reason: 'changement du mot de passe' }]);
  });
});

describe('password change: counted before compared, inside the session', () => {
  it('a forged finish (ok = true) with no counted try changes nothing', async () => {
    const id = await createStaff('pwforge', 'admin');
    const th = await login('pwforge');
    const before = await t.db.query<{ pw_hash: string }>('SELECT pw_hash FROM staff.staff_users WHERE id = $1', [id]);
    const ok = await asStaff((q) => q<{ ok: boolean }>('SELECT staff.finish_password_change($1, true, $2, $3) AS ok', [th, fakeHash(), hex(16)]));
    expect(ok[0]!.ok).toBe(false);
    const after = await t.db.query<{ pw_hash: string }>('SELECT pw_hash FROM staff.staff_users WHERE id = $1', [id]);
    expect(after[0]!.pw_hash).toBe(before[0]!.pw_hash);
  });

  it('5 wrong current passwords lock the account and end its sessions; the 6th begin hands out no hash', async () => {
    const id = await createStaff('pwlock', 'admin');
    const th = await login('pwlock');
    for (let i = 0; i < 5; i++) {
      const ok = await asStaff(async (q) => {
        const b = await q<{ state: string }>('SELECT state FROM staff.begin_password_change($1)', [th]);
        expect(b[0]!.state).toBe('ok');
        return (await q<{ ok: boolean }>('SELECT staff.finish_password_change($1, false, NULL, NULL) AS ok', [th]))[0]!.ok;
      });
      expect(ok).toBe(false);
    }
    expect(await sessionOf(th)).toBe('no_session');
    expect((await lockMinutes(id)).mins).toBe(15);
    const ev = await t.db.query(`SELECT detail FROM staff.auth_events WHERE staff_id = $1 AND kind = 'locked'`, [id]);
    expect(ev).toEqual([{ detail: 'password' }]);
    const n = await t.db.query<{ n: number }>(`SELECT count(*)::int AS n FROM staff.auth_events WHERE staff_id = $1 AND kind = 'password_failed'`, [id]);
    expect(n[0]!.n).toBe(5);
  });
});

describe('T6: login lock-out (5 wrong -> 15 min, doubling, capped at 1 h)', () => {
  it('5 failures lock new logins for 15 min; the 6th try compares nothing; even a right answer opens nothing', async () => {
    const id = await createStaff('t6lock', 'admin');
    for (let i = 0; i < 5; i++) expect((await failLogin('t6lock')).state).toBe('ok');
    expect(await failLogin('t6lock')).toEqual({ state: 'locked', pw_hash: null });
    expect(await lockMinutes(id)).toEqual({ mins: 15, lock_count: 1 });
    const ok = await asStaff(async (q) => {
      await q('SELECT * FROM staff.begin_login($1, NULL)', [mail('t6lock')]);
      return q('SELECT * FROM staff.finish_login($1, true, $2, NULL)', [mail('t6lock'), tokenHash()]);
    });
    expect(ok).toHaveLength(0);
  });

  it('doubling 15 -> 30 -> 60, then capped at 1 h; a success resets the count and the doubling', async () => {
    const id = await createStaff('t6dbl', 'admin');
    const lockAgain = async () => {
      await t.db.query(`UPDATE staff.staff_users SET locked_until = now() - interval '1 second' WHERE id = $1`, [id]);
      for (let i = 0; i < 5; i++) await failLogin('t6dbl');
      return (await lockMinutes(id)).mins;
    };
    expect(await lockAgain()).toBe(15);
    expect(await lockAgain()).toBe(30);
    expect(await lockAgain()).toBe(60);
    expect(await lockAgain()).toBe(60);
    await t.db.query(`UPDATE staff.staff_users SET lock_count = 9 WHERE id = $1`, [id]);
    expect(await lockAgain()).toBe(60);
    await t.db.query(`UPDATE staff.staff_users SET locked_until = now() - interval '1 second' WHERE id = $1`, [id]);
    await login('t6dbl');
    const u = await t.db.query(`SELECT failed_count, lock_count, locked_until FROM staff.staff_users WHERE id = $1`, [id]);
    expect(u[0]).toEqual({ failed_count: 0, lock_count: 0, locked_until: null });
  });

  it('an anonymous login lock never ends an open session: reads and writes keep working', async () => {
    const id = await createStaff('t6anon', 'admin');
    const th = await login('t6anon');
    for (let i = 0; i < 6; i++) await failLogin('t6anon');
    expect((await lockMinutes(id)).mins).toBe(15);
    expect(await sessionOf(th)).toBe('ok');
    const v = await createStaff('t6anonv', 'lecture');
    expect(await codeOf(disable(th, v))).toBe('ok');
    const ev = await t.db.query(`SELECT detail FROM staff.auth_events WHERE staff_id = $1 AND kind = 'locked'`, [id]);
    expect(ev).toEqual([{ detail: 'login' }]);
  });

  it('counted before compared: 8 begins without a finish hand out 5 hashes, then locked', async () => {
    await createStaff('t6par', 'admin');
    let hashes = 0;
    for (let i = 0; i < 8; i++) {
      const b = await asStaff((q) => q<{ pw_hash: string | null }>('SELECT pw_hash FROM staff.begin_login($1, NULL)', [mail('t6par')]));
      if (b[0]?.pw_hash) hashes++;
    }
    expect(hashes).toBe(5);
  });

  it('a forged finish_login (ok = true) with no counted try opens nothing', async () => {
    await createStaff('t6forge', 'admin');
    expect(await asStaff((q) => q('SELECT * FROM staff.finish_login($1, true, $2, NULL)', [mail('t6forge'), tokenHash()])) ).toHaveLength(0);
  });

  it('unknown or disabled e-mail: no row (the program does dummy work), a login_failed event with the e-mail tried', async () => {
    const b = await asStaff((q) => q('SELECT * FROM staff.begin_login($1, $2)', ['  Personne@Exemple.MA ', '10.9.9.9']));
    expect(b).toHaveLength(0);
    const ev = await t.db.query(`SELECT staff_id, email_tried, kind, ip FROM staff.auth_events WHERE email_tried = 'personne@exemple.ma'`);
    expect(ev).toEqual([{ staff_id: null, email_tried: 'personne@exemple.ma', kind: 'login_failed', ip: '10.9.9.9' }]);
    await createStaff('t6off', 'admin');
    await t.db.query(`SELECT staff.disable_staff($1, 'test de désactivation')`, [mail('t6off')]);
    expect(await asStaff((q) => q('SELECT * FROM staff.begin_login($1, NULL)', [mail('t6off')]))).toHaveLength(0);
  });

  it('e-mail: any case logs in; the database refuses a malformed one', async () => {
    await createStaff('t6case', 'lecture');
    const b = await asStaff((q) => q<{ email: string }>('SELECT email FROM staff.begin_login($1, NULL)', [' T6Case@Mosaid.Test ']));
    expect(b[0]!.email).toBe('t6case@mosaid.test');
    for (const bad of ['sans-arobase', 'a@b', 'a b@c.ma', `${'x'.repeat(250)}@a.ma`]) {
      expect(await codeOf(t.db.query(`SELECT staff.create_staff($1, 'X', 'admin', $2, $3)`, [bad, fakeHash(), hex(16)]))).toMatch(/check constraint/);
    }
  });

  it('one live session per staff member: a new login ends the previous one; logout ends it', async () => {
    await createStaff('t6one', 'lecture');
    const a = await login('t6one');
    const b = await login('t6one');
    expect(await sessionOf(a)).toBe('no_session');
    expect(await sessionOf(b)).toBe('ok');
    await asStaff((q) => q('SELECT staff.logout($1)', [b]));
    expect(await sessionOf(b)).toBe('no_session');
  });
});

describe('writes: reason, replay, journal (no step-up)', () => {
  let th = '';
  beforeAll(async () => {
    await createStaff('wadmin', 'admin');
    th = await login('wadmin');
  });

  it('staff_disable_once: one journal row (who, action, reason, before / after, event), sessions of the target end', async () => {
    const target = await createStaff('wtarget', 'lecture');
    const tth = await login('wtarget');
    const ev = randomUUID();
    const r = await disable(th, target, ev, 'départ du collaborateur');
    expect(r[0]!.r).toEqual({ staffId: target, active: false });
    const a = await t.db.query<Record<string, unknown>>(
      `SELECT a.actor, u.email, a.action, a.target, a.reason, a.before, a.after, a.client_event_id, a.ip
         FROM staff.audit_log a JOIN staff.staff_users u ON u.id = a.staff_id WHERE a.client_event_id = $1`,
      [ev],
    );
    expect(a).toEqual([
      { actor: 'staff', email: mail('wadmin'), action: 'staff.disable', target, reason: 'départ du collaborateur', before: { active: true }, after: { active: false }, client_event_id: ev, ip: '10.0.0.1' },
    ]);
    expect(await sessionOf(tth)).toBe('no_session');
    // replay: same id + same body -> same answer, nothing new; other body -> invalid_event
    expect((await disable(th, target, ev, 'départ du collaborateur'))[0]!.r).toEqual({ staffId: target, active: false });
    const n = await t.db.query<{ n: number }>(`SELECT count(*)::int AS n FROM staff.audit_log WHERE client_event_id = $1`, [ev]);
    expect(n[0]!.n).toBe(1);
    expect(await codeOf(disable(th, target, ev, 'une autre raison donnée'))).toBe('invalid_event');
  });

  it('reason missing or < 10 characters -> invalid_input, nothing changed; not oneself; unknown -> not_found', async () => {
    const target = await createStaff('wtarget2', 'lecture');
    expect(await codeOf(disable(th, target, randomUUID(), 'court'))).toBe('invalid_input');
    expect(await codeOf(disable(th, target, randomUUID(), null as unknown as string))).toBe('invalid_input');
    const u = await t.db.query<{ active: boolean }>('SELECT active FROM staff.staff_users WHERE id = $1', [target]);
    expect(u[0]!.active).toBe(true);
    const me = await t.db.query<{ id: string }>(`SELECT id FROM staff.staff_users WHERE email = $1`, [mail('wadmin')]);
    expect(await codeOf(disable(th, me[0]!.id))).toBe('invalid_input');
    expect(await codeOf(disable(th, randomUUID()))).toBe('not_found');
  });

  it('audit_list: newest first, filters, 50 per page; staff_list holds no hash', async () => {
    const all = await asStaff((q) => q<{ action: string; total: string }>('SELECT action, total FROM staff.audit_list($1, $2, 1)', [th, {}]));
    expect(all.length).toBeGreaterThan(3);
    const only = await asStaff((q) => q<{ action: string }>('SELECT action FROM staff.audit_list($1, $2, 1)', [th, { action: 'staff.disable' }]));
    expect(only.every((r) => r.action === 'staff.disable')).toBe(true);
    expect(await codeOf(asStaff((q) => q('SELECT * FROM staff.audit_list($1, $2, 0)', [th, {}])))).toBe('invalid_input');
    const list = await asStaff((q) => q<Record<string, unknown>>('SELECT * FROM staff.staff_list($1)', [th]));
    expect(Object.keys(list[0]!).sort()).toEqual(['active', 'created_at', 'display_name', 'email', 'id', 'last_login_at', 'locked', 'must_change_password', 'role']);
  });

  it('audit_cli writes a cli row; the CLI create / reset journal themselves', async () => {
    await t.db.query(`SELECT staff.audit_cli('plan.set', NULL, 'x', 'changement de plan par la CLI', '{"a":1}', '{"a":2}')`);
    const r = await t.db.query<{ actor: string; staff_id: string | null }>(`SELECT actor, staff_id FROM staff.audit_log WHERE action = 'plan.set'`);
    expect(r).toEqual([{ actor: 'cli', staff_id: null }]);
    expect(await codeOf(t.db.query(`SELECT staff.audit_cli('plan.set', NULL, 'x', 'court', NULL, NULL)`))).toBe('invalid_input');
    const c = await t.db.query<{ n: number }>(`SELECT count(*)::int AS n FROM staff.audit_log WHERE action = 'staff.create' AND actor = 'cli'`);
    expect(c[0]!.n).toBeGreaterThan(5);
  });

  it('reset_staff: new hash, temporary again, unlocked, sessions ended; not_found for an unknown e-mail', async () => {
    const id = await createStaff('wreset', 'admin');
    const th2 = await login('wreset');
    await t.db.query(`UPDATE staff.staff_users SET locked_until = now() + interval '1 hour', failed_count = 6, lock_count = 2 WHERE id = $1`, [id]);
    await t.db.query(`SELECT staff.reset_staff('WReset@Mosaid.Test', $1, $2)`, [fakeHash(), hex(16)]);
    const u = await t.db.query(`SELECT pw_temporary, failed_count, lock_count, locked_until, active FROM staff.staff_users WHERE id = $1`, [id]);
    expect(u[0]).toEqual({ pw_temporary: true, failed_count: 0, lock_count: 0, locked_until: null, active: true });
    expect(await sessionOf(th2)).toBe('no_session');
    expect(await codeOf(t.db.query(`SELECT staff.reset_staff('personne@a.ma', $1, $2)`, [fakeHash(), hex(16)]))).toBe('not_found');
  });

  it('reset keeps a disabled account disabled; enable_staff re-enables it with a cli journal row', async () => {
    const id = await createStaff('wgone', 'lecture');
    await t.db.query(`SELECT staff.disable_staff($1, 'départ de la société')`, [mail('wgone')]);
    await t.db.query(`SELECT staff.reset_staff($1, $2, $3)`, [mail('wgone'), fakeHash(), hex(16)]);
    const a = await t.db.query<{ active: boolean }>('SELECT active FROM staff.staff_users WHERE id = $1', [id]);
    expect(a[0]!.active).toBe(false);
    expect(await codeOf(t.db.query(`SELECT staff.enable_staff($1, 'court')`, [mail('wgone')]))).toBe('invalid_input');
    await t.db.query(`SELECT staff.enable_staff('WGone@Mosaid.Test', 'retour du collaborateur')`);
    const b = await t.db.query<{ active: boolean }>('SELECT active FROM staff.staff_users WHERE id = $1', [id]);
    expect(b[0]!.active).toBe(true);
    const j = await t.db.query(`SELECT actor, target, reason, before, after FROM staff.audit_log WHERE action = 'staff.enable'`);
    expect(j).toEqual([{ actor: 'cli', target: id, reason: 'retour du collaborateur', before: { active: false }, after: { active: true } }]);
    expect(await codeOf(t.db.query(`SELECT staff.enable_staff('personne@a.ma', 'retour du collaborateur')`))).toBe('not_found');
  });
});

describe('T16: the journal is append-only for every role', () => {
  // The trigger fires for every role; a superuser or the owner could still DISABLE it (any table's limit).
  it('UPDATE / DELETE / TRUNCATE refused for the superuser and for the owner (app_owner) while the trigger is on', async () => {
    expect(await codeOf(t.db.query(`UPDATE staff.audit_log SET reason = 'changé après coup'`))).toBe('immutable_row');
    expect(await codeOf(t.db.query(`DELETE FROM staff.audit_log`))).toBe('immutable_row');
    expect(await codeOf(t.db.query(`TRUNCATE staff.audit_log`))).toMatch(/immutable_row|cannot truncate/);
    for (const sql of [`UPDATE staff.audit_log SET reason = 'changé après coup'`, 'DELETE FROM staff.audit_log', 'TRUNCATE staff.audit_log', 'DELETE FROM staff.auth_events']) {
      const c = await codeOf(
        t.asAdmin(async (q) => {
          await q('SET LOCAL ROLE app_owner');
          return q(sql);
        }),
      );
      expect(c).toMatch(/immutable_row|cannot truncate/);
    }
    const n = await t.db.query<{ n: number }>('SELECT count(*)::int AS n FROM staff.audit_log');
    expect(n[0]!.n).toBeGreaterThan(0);
  });
});
