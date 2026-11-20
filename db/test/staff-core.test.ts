// 0205: Mosaid staff core — the role wall, sessions, step-up, lock, journal (plan T1–T6, T16).
// Hash and TOTP comparisons live in the admin program (api/test/admin-auth.test.ts); here the
// database is driven directly with made-up hashes and the "ok" the program would send.
import { randomBytes, randomUUID, createHash } from 'node:crypto';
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
const b64u = (n: number) => randomBytes(n).toString('base64url');
const fakeHash = () => `scrypt$1024$8$1$${hex(32)}`;
const fakeTotp = () => `v1.${b64u(12)}.${b64u(20)}.${b64u(16)}`;
const tokenHash = () => createHash('sha256').update(randomBytes(32)).digest('hex');
const step = () => Math.floor(Date.now() / 30_000);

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

async function createStaff(login: string, role: 'lecture' | 'exploitation' | 'admin', temporary = false): Promise<string> {
  const r = await t.db.query<{ id: string }>('SELECT staff.create_staff($1, $2, $3, $4, $5, $6) AS id', [login, `Nom ${login}`, role, fakeHash(), hex(16), fakeTotp()]);
  const id = r[0]!.id;
  if (!temporary) await t.db.query('UPDATE staff.staff_users SET pw_temporary = false WHERE id = $1', [id]);
  return id;
}

/** Each login / step-up needs a TOTP step never used before: the tests clear the last one. */
const clearStep = (login: string) => t.db.query('UPDATE staff.staff_users SET totp_last_step = NULL WHERE login = $1', [login]);

async function login(name: string): Promise<string> {
  await clearStep(name);
  const th = tokenHash();
  const rows = await asStaff(async (q) => {
    const b = await q<{ state: string }>('SELECT state FROM staff.begin_login($1, $2)', [name, '10.0.0.1']);
    expect(b[0]?.state).toBe('ok');
    return q('SELECT * FROM staff.finish_login($1, true, $2, $3, $4)', [name, step(), th, '10.0.0.1']);
  });
  expect(rows).toHaveLength(1);
  return th;
}

async function stepUp(name: string, th: string, single: boolean): Promise<boolean> {
  await clearStep(name);
  return asStaff(async (q) => {
    const b = await q<{ state: string }>('SELECT state FROM staff.begin_step_up($1)', [th]);
    expect(b[0]?.state).toBe('ok');
    const r = await q<{ ok: boolean }>('SELECT staff.finish_step_up($1, true, $2, $3) AS ok', [th, step(), single]);
    return r[0]!.ok;
  });
}

const disable = (th: string, target: string, event = randomUUID(), reason = 'départ du collaborateur') =>
  asStaff((q) => q<{ r: Record<string, unknown> }>('SELECT staff.staff_disable_once($1, $2, $3, $4) AS r', [th, event, target, reason]));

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
        'staff.begin_step_up(text)',
        'staff.change_password(text,text,text)',
        'staff.companies_list(text,text,text,integer)',
        'staff.company_get(text,uuid)',
        'staff.finish_login(text,boolean,bigint,text,text)',
        'staff.finish_step_up(text,boolean,bigint,boolean)',
        'staff.health(text)',
        'staff.logout(text)',
        'staff.note_refused(text,text)',
        'staff.reveal_phone_once(text,uuid,uuid,uuid,text)',
        'staff.session(text)',
        'staff.staff_disable_once(text,uuid,uuid,text)',
        'staff.staff_list(text)',
      ].sort(),
    );
    expect(rows.filter((r) => r.schema !== 'staff' || !r.definer || !r.pinned)).toEqual([]);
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
    // PUBLIC: no ACL entry with grantee 0 on the schema, a staff function or a staff table.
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
    expect(rows.map((r) => r.name)).toEqual(['admin_events', 'audit_log', 'auth_events', 'ops_heartbeats', 'server_flags', 'sessions', 'staff_users']);
    expect(rows.every((r) => r.owner === 'app_owner' && r.rls && r.forced && r.policies === 1 && r.bad_policies === 0)).toBe(true);
  });

  it('app_staff reads no table directly, and cannot call the migration-login functions', async () => {
    expect(await codeOf(asStaff((q) => q('SELECT 1 FROM staff.staff_users')))).toMatch(/permission denied/);
    expect(await codeOf(asStaff((q) => q('SELECT 1 FROM public.companies')))).toMatch(/permission denied/);
    for (const sql of [
      `SELECT staff.create_staff('x1', 'X', 'admin', 'h', 's', 'e')`,
      `SELECT staff.reset_staff('x1', 'h', 's', 'e')`,
      `SELECT staff.disable_staff('x1', 'raison suffisante')`,
      `SELECT staff.enable_staff('x1', 'raison suffisante')`,
      `SELECT staff.audit_cli('a.b', NULL, NULL, 'raison suffisante', NULL, NULL)`,
      `SELECT staff._audit('cli', NULL, 'a.b', NULL, NULL, 'raison suffisante', NULL, NULL, NULL)`,
      `SELECT staff._require('${'0'.repeat(64)}', 'lecture', 'none')`,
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
});

describe('T3: no session, no answer', () => {
  // Arguments after the token hash, by type; the session check comes first, so any value works.
  const ARG: Record<string, string> = { text: `'x'`, uuid: `'${randomUUID()}'`, integer: '1', boolean: 'false', bigint: '1', jsonb: `'{}'::jsonb` };
  let fns: { name: string; args: string[] }[] = [];
  let admin = '';

  beforeAll(async () => {
    const rows = await t.db.query<{ name: string; args: string }>(`
      SELECT p.proname AS name, pg_get_function_identity_arguments(p.oid) AS args
        FROM pg_proc p WHERE p.pronamespace = 'staff'::regnamespace AND has_function_privilege('app_staff', p.oid, 'EXECUTE')
         AND p.proname NOT IN ('begin_login', 'finish_login') ORDER BY 1`);
    fns = rows.map((r) => ({ name: r.name, args: r.args.split(',').map((a) => a.trim().split(' ').slice(-1)[0]!) }));
    // 0205: 9; 0206: + companies_list, company_get, reveal_phone_once, health
    expect(fns.length).toBe(13);
    await createStaff('t3admin', 'admin');
    admin = 't3admin';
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

  it('expired (8 h), idle (> 30 min), revoked, staff disabled', async () => {
    const mk = async (fix: string) => {
      const th = await login(admin);
      await t.db.query(`UPDATE staff.sessions SET ${fix} WHERE token_hash = $1`, [th]);
      return th;
    };
    expect(allNoSession(await callAll(await mk(`expires_at = now() - interval '1 second'`)))).toBe(true);
    expect(allNoSession(await callAll(await mk(`last_seen_at = now() - interval '30 minutes 1 second'`)))).toBe(true);
    expect(allNoSession(await callAll(await mk('revoked_at = now()')))).toBe(true);
    const th = await login(admin);
    await t.db.query(`UPDATE staff.staff_users SET active = false WHERE login = $1`, [admin]);
    try {
      expect(allNoSession(await callAll(th))).toBe(true);
    } finally {
      await t.db.query(`UPDATE staff.staff_users SET active = true WHERE login = $1`, [admin]);
    }
  });

  it('a live session answers, and each call moves last_seen_at (idle clock)', async () => {
    const th = await login(admin);
    await t.db.query(`UPDATE staff.sessions SET last_seen_at = now() - interval '29 minutes' WHERE token_hash = $1`, [th]);
    const s = await asStaff((q) => q<{ login: string; role: string; step_up_fresh: boolean }>('SELECT login, role, step_up_fresh FROM staff.session($1)', [th]));
    expect(s[0]).toEqual({ login: admin, role: 'admin', step_up_fresh: true });
    const seen = await t.db.query<{ idle: boolean }>(`SELECT last_seen_at > now() - interval '1 minute' AS idle FROM staff.sessions WHERE token_hash = $1`, [th]);
    expect(seen[0]!.idle).toBe(true);
  });
});

describe('T4: role and first-login gates', () => {
  it('wrong role -> forbidden_role; the program then records a refused event', async () => {
    const lect = await createStaff('t4lect', 'lecture');
    const other = await createStaff('t4other', 'lecture');
    const th = await login('t4lect');
    expect(await stepUp('t4lect', th, true)).toBe(true);
    expect(await codeOf(disable(th, other))).toBe('forbidden_role');
    await asStaff((q) => q(`SELECT staff.note_refused($1, 'forbidden_role')`, [th]));
    const ev = await t.db.query<{ kind: string; detail: string }>(`SELECT kind, detail FROM staff.auth_events WHERE staff_id = $1 AND kind = 'refused'`, [lect]);
    expect(ev).toEqual([{ kind: 'refused', detail: 'forbidden_role' }]);
    // F5: only the two codes the database raises; anything else is refused and writes nothing
    for (const what of ['forged_admin_event', 'login_ok', 'Robert\'); DROP', '', 'step_up_required2']) {
      expect(await codeOf(asStaff((q) => q('SELECT staff.note_refused($1, $2)', [th, what])))).toBe('invalid_input');
    }
    await asStaff((q) => q(`SELECT staff.note_refused($1, 'step_up_required')`, [th]));
    const all = await t.db.query<{ detail: string }>(`SELECT detail FROM staff.auth_events WHERE staff_id = $1 AND kind = 'refused' ORDER BY id`, [lect]);
    expect(all.map((r) => r.detail)).toEqual(['forbidden_role', 'step_up_required']);
  });

  it('temporary passphrase: only session / logout / step-up / change_password answer until it is changed', async () => {
    await createStaff('t4new', 'admin', true);
    const th = await login('t4new');
    const s = await asStaff((q) => q<{ must_change_password: boolean }>('SELECT must_change_password FROM staff.session($1)', [th]));
    expect(s[0]!.must_change_password).toBe(true);
    expect(await codeOf(asStaff((q) => q('SELECT * FROM staff.staff_list($1)', [th])))).toBe('password_change_required');
    expect(await codeOf(asStaff((q) => q('SELECT * FROM staff.audit_list($1, $2, 1)', [th, {}])))).toBe('password_change_required');
    // change_password needs a single step-up (current passphrase + code checked by the program)
    expect(await codeOf(asStaff((q) => q('SELECT staff.change_password($1, $2, $3)', [th, fakeHash(), hex(16)])))).toBe('step_up_required');
    expect(await stepUp('t4new', th, true)).toBe(true);
    await asStaff((q) => q('SELECT staff.change_password($1, $2, $3)', [th, fakeHash(), hex(16)]));
    expect(await asStaff((q) => q('SELECT * FROM staff.staff_list($1)', [th]))).not.toHaveLength(0);
    const a = await t.db.query<{ action: string }>(`SELECT action FROM staff.audit_log WHERE action = 'staff.password_changed'`);
    expect(a).toHaveLength(1);
  });
});

describe('T5: step-up enforced by the database', () => {
  let th = '';
  let victim = '';
  beforeAll(async () => {
    await createStaff('t5admin', 'admin');
    th = await login('t5admin');
  });

  it('login counts as a normal step-up, but a high write needs a code typed for it', async () => {
    victim = await createStaff('t5v1', 'lecture');
    expect(await codeOf(disable(th, victim))).toBe('step_up_required');
  });

  it('a normal (not single) step-up never opens a high write', async () => {
    expect(await stepUp('t5admin', th, false)).toBe(true);
    expect(await codeOf(disable(th, victim))).toBe('step_up_required');
  });

  it('a single step-up is consumed by one high write', async () => {
    expect(await stepUp('t5admin', th, true)).toBe(true);
    expect(await codeOf(disable(th, victim))).toBe('ok');
    const v2 = await createStaff('t5v2', 'lecture');
    expect(await codeOf(disable(th, v2))).toBe('step_up_required');
  });

  it('a single step-up older than 60 s -> refused', async () => {
    const v3 = await createStaff('t5v3', 'lecture');
    expect(await stepUp('t5admin', th, true)).toBe(true);
    await t.db.query(`UPDATE staff.sessions SET step_up_at = now() - interval '61 seconds' WHERE token_hash = $1`, [th]);
    expect(await codeOf(disable(th, v3))).toBe('step_up_required');
  });

  it("normal step-up: fresh for 5 min, refused at 5 min 1 s (session's step_up_fresh too)", async () => {
    expect(await stepUp('t5admin', th, false)).toBe(true);
    const fresh = () => asStaff((q) => q<{ f: boolean }>('SELECT step_up_fresh AS f FROM staff.session($1)', [th])).then((r) => r[0]!.f);
    await t.db.query(`UPDATE staff.sessions SET step_up_at = now() - interval '4 minutes 59 seconds' WHERE token_hash = $1`, [th]);
    expect(await fresh()).toBe(true);
    await t.db.query(`UPDATE staff.sessions SET step_up_at = now() - interval '5 minutes 1 second' WHERE token_hash = $1`, [th]);
    expect(await fresh()).toBe(false);
    // a normal-class probe: _require(..., 'normal') through the owner (no normal write exists in 0205)
    const probe = (await t.db.query<{ r: string }>(
      `SELECT staff._require($1, 'lecture', 'normal') AS r`,
      [th],
    ).then(() => 'ok').catch((e: Error) => e.message));
    expect(probe).toBe('step_up_required');
  });

  it('a failed step-up does not open anything and is recorded', async () => {
    await clearStep('t5admin');
    const ok = await asStaff(async (q) => {
      await q('SELECT state FROM staff.begin_step_up($1)', [th]);
      return (await q<{ ok: boolean }>('SELECT staff.finish_step_up($1, false, $2, true) AS ok', [th, step()]))[0]!.ok;
    });
    expect(ok).toBe(false);
    const v4 = await createStaff('t5v4', 'lecture');
    expect(await codeOf(disable(th, v4))).toBe('step_up_required');
    const ev = await t.db.query(`SELECT 1 FROM staff.auth_events e JOIN staff.staff_users u ON u.id = e.staff_id WHERE u.login = 't5admin' AND e.kind = 'step_up_failed'`);
    expect(ev.length).toBeGreaterThan(0);
  });
});

describe('T6: TOTP step once, lock, unknown login', () => {
  it('a TOTP step is accepted once (login, then the same step again)', async () => {
    await createStaff('t6once', 'admin');
    await clearStep('t6once');
    const s = step();
    const tryLogin = (st: number) =>
      asStaff(async (q) => {
        await q('SELECT * FROM staff.begin_login($1, NULL)', ['t6once']);
        return q('SELECT * FROM staff.finish_login($1, true, $2, $3, NULL)', ['t6once', st, tokenHash()]);
      });
    expect(await tryLogin(s)).toHaveLength(1);
    expect(await tryLogin(s)).toHaveLength(0);
    expect(await tryLogin(s - 1)).toHaveLength(0);
    // a step far from the database clock is refused even if the program said ok
    expect(await tryLogin(s + 10)).toHaveLength(0);
  });

  it('5 login failures lock new logins (15 min); the 6th try compares nothing; doubling; success resets', async () => {
    const id = await createStaff('t6lock', 'admin');
    const th = await login('t6lock');
    const fail = () =>
      asStaff(async (q) => {
        const b = await q<{ state: string; pw_hash: string | null }>('SELECT state, pw_hash FROM staff.begin_login($1, NULL)', ['t6lock']);
        await q('SELECT * FROM staff.finish_login($1, false, NULL, $2, NULL)', ['t6lock', tokenHash()]);
        return b[0]!;
      });
    for (let i = 0; i < 5; i++) expect((await fail()).state).toBe('ok');
    const b6 = await fail();
    expect(b6).toEqual({ state: 'locked', pw_hash: null });
    const u = await t.db.query<{ mins: number; lock_count: number }>(
      `SELECT round(extract(epoch FROM locked_until - now()) / 60)::int AS mins, lock_count FROM staff.staff_users WHERE id = $1`,
      [id],
    );
    expect(u[0]).toEqual({ mins: 15, lock_count: 1 });
    // F3: anybody knowing the login can cause this lock, so the session already open stays
    expect(await codeOf(asStaff((q) => q('SELECT * FROM staff.session($1)', [th])))).toBe('ok');
    const ev = await t.db.query<{ detail: string }>(`SELECT detail FROM staff.auth_events WHERE staff_id = $1 AND kind = 'locked'`, [id]);
    expect(ev).toEqual([{ detail: 'login' }]);
    // even a right answer while locked opens nothing
    await clearStep('t6lock');
    const ok = await asStaff(async (q) => {
      await q('SELECT * FROM staff.begin_login($1, NULL)', ['t6lock']);
      return q('SELECT * FROM staff.finish_login($1, true, $2, $3, NULL)', ['t6lock', step(), tokenHash()]);
    });
    expect(ok).toHaveLength(0);
    // lock runs out -> 5 more failures -> 30 minutes
    await t.db.query(`UPDATE staff.staff_users SET locked_until = now() - interval '1 second' WHERE id = $1`, [id]);
    for (let i = 0; i < 5; i++) expect((await fail()).state).toBe('ok');
    const u2 = await t.db.query<{ mins: number }>(`SELECT round(extract(epoch FROM locked_until - now()) / 60)::int AS mins FROM staff.staff_users WHERE id = $1`, [id]);
    expect(u2[0]!.mins).toBe(30);
    // never more than 24 h
    await t.db.query(`UPDATE staff.staff_users SET locked_until = now() - interval '1 second', lock_count = 9 WHERE id = $1`, [id]);
    for (let i = 0; i < 5; i++) await fail();
    const u3 = await t.db.query<{ h: number }>(`SELECT round(extract(epoch FROM locked_until - now()) / 3600)::int AS h FROM staff.staff_users WHERE id = $1`, [id]);
    expect(u3[0]!.h).toBe(24);
    // after it runs out, a success resets the count and the doubling
    await t.db.query(`UPDATE staff.staff_users SET locked_until = now() - interval '1 second' WHERE id = $1`, [id]);
    await login('t6lock');
    const u4 = await t.db.query(`SELECT failed_count, lock_count, locked_until FROM staff.staff_users WHERE id = $1`, [id]);
    expect(u4[0]).toEqual({ failed_count: 0, lock_count: 0, locked_until: null });
    const kinds = await t.db.query<{ n: number }>(`SELECT count(*)::int AS n FROM staff.auth_events WHERE staff_id = $1 AND kind = 'locked'`, [id]);
    expect(kinds[0]!.n).toBe(3);
  });

  it('counted before compared: 8 begins without a finish hand out 5 hashes, then locked', async () => {
    await createStaff('t6par', 'admin');
    let hashes = 0;
    for (let i = 0; i < 8; i++) {
      const b = await asStaff((q) => q<{ pw_hash: string | null }>('SELECT pw_hash FROM staff.begin_login($1, NULL)', ['t6par']));
      if (b[0]?.pw_hash) hashes++;
    }
    expect(hashes).toBe(5);
  });

  it('F3: an anonymous login lock leaves the open session usable, step-up included', async () => {
    const id = await createStaff('t6anon', 'admin');
    const th = await login('t6anon');
    for (let i = 0; i < 6; i++) {
      await asStaff(async (q) => {
        await q('SELECT * FROM staff.begin_login($1, NULL)', ['t6anon']);
        await q('SELECT * FROM staff.finish_login($1, false, NULL, $2, NULL)', ['t6anon', tokenHash()]);
      });
    }
    const u = await t.db.query<{ locked: boolean }>(`SELECT locked_until > now() AS locked FROM staff.staff_users WHERE id = $1`, [id]);
    expect(u[0]!.locked).toBe(true);
    expect(await stepUp('t6anon', th, true)).toBe(true);
    const v = await createStaff('t6anonv', 'lecture');
    expect(await codeOf(disable(th, v))).toBe('ok');
  });

  it('step-up: counted on the session before compared; 5 failures lock the account and end its sessions', async () => {
    const id = await createStaff('t6su', 'admin');
    const th = await login('t6su');
    const other = await asStaff((q) => q<{ state: string }>('SELECT state FROM staff.begin_step_up($1)', [th]));
    expect(other[0]!.state).toBe('ok');
    const tries = await t.db.query<{ n: number }>('SELECT step_up_tries AS n FROM staff.sessions WHERE token_hash = $1', [th]);
    expect(tries[0]!.n).toBe(1);
    // a forged finish with no counted try left does not count as a success
    await t.db.query('UPDATE staff.sessions SET step_up_tries = 0 WHERE token_hash = $1', [th]);
    await clearStep('t6su');
    expect((await asStaff((q) => q<{ ok: boolean }>('SELECT staff.finish_step_up($1, true, $2, true) AS ok', [th, step()])))[0]!.ok).toBe(false);
    for (let i = 0; i < 5; i++) {
      await asStaff(async (q) => {
        await q('SELECT * FROM staff.begin_step_up($1)', [th]);
        await q('SELECT staff.finish_step_up($1, false, NULL, false)', [th]);
      });
    }
    const u = await t.db.query<{ locked: boolean }>(`SELECT locked_until > now() AS locked FROM staff.staff_users WHERE id = $1`, [id]);
    expect(u[0]!.locked).toBe(true);
    expect(await codeOf(asStaff((q) => q('SELECT * FROM staff.session($1)', [th])))).toBe('no_session');
    const ev = await t.db.query<{ detail: string }>(`SELECT detail FROM staff.auth_events WHERE staff_id = $1 AND kind = 'locked'`, [id]);
    expect(ev).toEqual([{ detail: 'step_up' }]);
  });

  it('unknown or disabled login: no row (the program does dummy work), a login_failed event with the login tried', async () => {
    const b = await asStaff((q) => q('SELECT * FROM staff.begin_login($1, $2)', ['  Personne ', '10.9.9.9']));
    expect(b).toHaveLength(0);
    const ev = await t.db.query(`SELECT staff_id, login_tried, kind, ip FROM staff.auth_events WHERE login_tried = 'personne'`);
    expect(ev).toEqual([{ staff_id: null, login_tried: 'personne', kind: 'login_failed', ip: '10.9.9.9' }]);
    await createStaff('t6off', 'admin');
    await t.db.query(`SELECT staff.disable_staff('t6off', 'test de désactivation')`);
    expect(await asStaff((q) => q('SELECT * FROM staff.begin_login($1, NULL)', ['t6off']))).toHaveLength(0);
  });

  it('one live session per staff member: a new login ends the previous one', async () => {
    await createStaff('t6one', 'lecture');
    const a = await login('t6one');
    const b = await login('t6one');
    expect(await codeOf(asStaff((q) => q('SELECT * FROM staff.session($1)', [a])))).toBe('no_session');
    expect(await codeOf(asStaff((q) => q('SELECT * FROM staff.session($1)', [b])))).toBe('ok');
  });

  it('logout ends the session', async () => {
    await createStaff('t6out', 'lecture');
    const th = await login('t6out');
    await asStaff((q) => q('SELECT staff.logout($1)', [th]));
    expect(await codeOf(asStaff((q) => q('SELECT * FROM staff.session($1)', [th])))).toBe('no_session');
  });
});

describe('writes: replay, reason, journal', () => {
  let th = '';
  beforeAll(async () => {
    await createStaff('wadmin', 'admin');
    th = await login('wadmin');
  });

  it('staff_disable_once: one journal row (who, action, reason, before / after, event), sessions of the target end', async () => {
    const target = await createStaff('wtarget', 'lecture');
    const tth = await login('wtarget');
    const ev = randomUUID();
    expect(await stepUp('wadmin', th, true)).toBe(true);
    const r = await disable(th, target, ev, 'départ du collaborateur');
    expect(r[0]!.r).toEqual({ staffId: target, active: false });
    const a = await t.db.query<Record<string, unknown>>(
      `SELECT a.actor, u.login, a.action, a.target, a.reason, a.before, a.after, a.client_event_id, a.ip
         FROM staff.audit_log a JOIN staff.staff_users u ON u.id = a.staff_id WHERE a.client_event_id = $1`,
      [ev],
    );
    expect(a).toEqual([
      { actor: 'staff', login: 'wadmin', action: 'staff.disable', target, reason: 'départ du collaborateur', before: { active: true }, after: { active: false }, client_event_id: ev, ip: '10.0.0.1' },
    ]);
    expect(await codeOf(asStaff((q) => q('SELECT * FROM staff.session($1)', [tth])))).toBe('no_session');

    // replay: same id + same body -> same answer, nothing new; other body -> invalid_event
    expect(await stepUp('wadmin', th, true)).toBe(true);
    expect((await disable(th, target, ev, 'départ du collaborateur'))[0]!.r).toEqual({ staffId: target, active: false });
    const n = await t.db.query<{ n: number }>(`SELECT count(*)::int AS n FROM staff.audit_log WHERE client_event_id = $1`, [ev]);
    expect(n[0]!.n).toBe(1);
    expect(await stepUp('wadmin', th, true)).toBe(true);
    expect(await codeOf(disable(th, target, ev, 'une autre raison donnée'))).toBe('invalid_event');
  });

  it('reason missing or < 10 characters -> invalid_input, nothing changed; not oneself; unknown -> not_found', async () => {
    const target = await createStaff('wtarget2', 'lecture');
    expect(await stepUp('wadmin', th, true)).toBe(true);
    expect(await codeOf(disable(th, target, randomUUID(), 'court'))).toBe('invalid_input');
    const u = await t.db.query<{ active: boolean }>('SELECT active FROM staff.staff_users WHERE id = $1', [target]);
    expect(u[0]!.active).toBe(true);
    const me = await t.db.query<{ id: string }>(`SELECT id FROM staff.staff_users WHERE login = 'wadmin'`);
    expect(await stepUp('wadmin', th, true)).toBe(true);
    expect(await codeOf(disable(th, me[0]!.id))).toBe('invalid_input');
    expect(await stepUp('wadmin', th, true)).toBe(true);
    expect(await codeOf(disable(th, randomUUID()))).toBe('not_found');
  });

  it('audit_list: newest first, filters, 50 per page; staff_list holds no hash or secret', async () => {
    const all = await asStaff((q) => q<{ action: string; total: string }>('SELECT action, total FROM staff.audit_list($1, $2, 1)', [th, {}]));
    expect(all.length).toBeGreaterThan(3);
    const only = await asStaff((q) => q<{ action: string }>('SELECT action FROM staff.audit_list($1, $2, 1)', [th, { action: 'staff.disable' }]));
    expect(only.every((r) => r.action === 'staff.disable')).toBe(true);
    expect(await codeOf(asStaff((q) => q('SELECT * FROM staff.audit_list($1, $2, 0)', [th, {}])))).toBe('invalid_input');
    const list = await asStaff((q) => q<Record<string, unknown>>('SELECT * FROM staff.staff_list($1)', [th]));
    expect(Object.keys(list[0]!).sort()).toEqual(['active', 'created_at', 'display_name', 'id', 'last_login_at', 'locked', 'login', 'must_change_password', 'role']);
  });

  it('audit_cli writes a cli row; the CLI create / reset journal themselves', async () => {
    await t.db.query(`SELECT staff.audit_cli('plan.set', NULL, 'x', 'changement de plan par la CLI', '{"a":1}', '{"a":2}')`);
    const r = await t.db.query<{ actor: string; staff_id: string | null }>(`SELECT actor, staff_id FROM staff.audit_log WHERE action = 'plan.set'`);
    expect(r).toEqual([{ actor: 'cli', staff_id: null }]);
    expect(await codeOf(t.db.query(`SELECT staff.audit_cli('plan.set', NULL, 'x', 'court', NULL, NULL)`))).toBe('invalid_input');
    const c = await t.db.query<{ n: number }>(`SELECT count(*)::int AS n FROM staff.audit_log WHERE action IN ('staff.create', 'staff.reset') AND actor = 'cli'`);
    expect(c[0]!.n).toBeGreaterThan(5);
  });

  it('reset_staff: new secrets, temporary again, unlocked, sessions ended, step memory cleared', async () => {
    const id = await createStaff('wreset', 'admin');
    const th2 = await login('wreset');
    await t.db.query(`UPDATE staff.staff_users SET locked_until = now() + interval '1 hour', failed_count = 6, lock_count = 2 WHERE id = $1`, [id]);
    await t.db.query(`SELECT staff.reset_staff('WReset', $1, $2, $3)`, [fakeHash(), hex(16), fakeTotp()]);
    const u = await t.db.query(`SELECT pw_temporary, failed_count, lock_count, locked_until, totp_last_step, active FROM staff.staff_users WHERE id = $1`, [id]);
    expect(u[0]).toEqual({ pw_temporary: true, failed_count: 0, lock_count: 0, locked_until: null, totp_last_step: null, active: true });
    expect(await codeOf(asStaff((q) => q('SELECT * FROM staff.session($1)', [th2])))).toBe('no_session');
    expect(await codeOf(t.db.query(`SELECT staff.reset_staff('personne', $1, $2, $3)`, [fakeHash(), hex(16), fakeTotp()]))).toBe('not_found');
  });

  it('F7: reset keeps a disabled account disabled; enable_staff re-enables it with a cli journal row', async () => {
    const id = await createStaff('wgone', 'lecture');
    await t.db.query(`SELECT staff.disable_staff('wgone', 'départ de la société')`);
    await t.db.query(`SELECT staff.reset_staff('wgone', $1, $2, $3)`, [fakeHash(), hex(16), fakeTotp()]);
    const a = await t.db.query<{ active: boolean }>('SELECT active FROM staff.staff_users WHERE id = $1', [id]);
    expect(a[0]!.active).toBe(false);
    expect(await codeOf(t.db.query(`SELECT staff.enable_staff('wgone', 'court')`))).toBe('invalid_input');
    await t.db.query(`SELECT staff.enable_staff('WGone', 'retour du collaborateur')`);
    const b = await t.db.query<{ active: boolean }>('SELECT active FROM staff.staff_users WHERE id = $1', [id]);
    expect(b[0]!.active).toBe(true);
    const j = await t.db.query(`SELECT actor, target, reason, before, after FROM staff.audit_log WHERE action = 'staff.enable'`);
    expect(j).toEqual([{ actor: 'cli', target: id, reason: 'retour du collaborateur', before: { active: false }, after: { active: true } }]);
    expect(await codeOf(t.db.query(`SELECT staff.enable_staff('personne', 'retour du collaborateur')`))).toBe('not_found');
  });

  it('the database refuses a TOTP secret that is not in the encrypted format', async () => {
    expect(await codeOf(t.db.query(`SELECT staff.create_staff('wplain', 'X', 'admin', $1, $2, 'JBSWY3DPEHPK3PXPJBSWY3DPEHPK3PXP')`, [fakeHash(), hex(16)]))).toMatch(/check constraint/);
  });
});

describe('T16: the journal is append-only for every role', () => {
  // F8: the trigger fires for every role; a superuser or the owner could still DISABLE it (any table's limit).
  it('UPDATE / DELETE / TRUNCATE refused for the superuser and for the owner (app_owner) while the trigger is on', async () => {
    expect(await codeOf(t.db.query(`UPDATE staff.audit_log SET reason = 'changé après coup'`))).toBe('immutable_row');
    expect(await codeOf(t.db.query(`DELETE FROM staff.audit_log`))).toBe('immutable_row');
    expect(await codeOf(t.db.query(`TRUNCATE staff.audit_log`))).toMatch(/immutable_row|cannot truncate/);
    for (const sql of [`UPDATE staff.audit_log SET reason = 'changé après coup'`, 'DELETE FROM staff.audit_log', 'TRUNCATE staff.audit_log', 'DELETE FROM staff.auth_events']) {
      const c = await codeOf(t.asAdmin(async (q) => {
        await q('SET LOCAL ROLE app_owner');
        return q(sql);
      }));
      expect(c).toMatch(/immutable_row|cannot truncate/);
    }
    const n = await t.db.query<{ n: number }>('SELECT count(*)::int AS n FROM staff.audit_log');
    expect(n[0]!.n).toBeGreaterThan(0);
  });
});
