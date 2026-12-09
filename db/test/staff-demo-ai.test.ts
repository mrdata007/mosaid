// 0208: staff demo requests (list, status, CSV export) and AI usage per company (plan T26, T27, T28,
// the wall for the new functions). The public form and the 12-month purge keep their own tests
// (db/test/demo-requests.test.ts, api/test/demo-request.test.ts); one case here checks them with the
// new columns. Routes: api/test/admin-demo-ai.test.ts.
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { Db } from '../src/db.js';
import { seedCompany, type SeededCompany } from '../src/seed.js';
import { createTestDb, type TestDb } from '../src/testing.js';

let t: TestDb;

const hex = (n: number) => randomBytes(n).toString('hex');
const fakeHash = () => `scrypt$1024$8$1$${hex(32)}`;
const tokenHash = () => createHash('sha256').update(randomBytes(32)).digest('hex');
const mail = (name: string) => `${name.replace(/_/g, '-')}@mosaid.test`;
const REASON = 'rappel fait, client intéressé';

const asStaff = <T>(fn: (q: Db['query']) => Promise<T>) =>
  t.asAdmin(async (q) => {
    await q('SET LOCAL ROLE app_staff');
    return fn(q);
  });
const asAuth = <T>(fn: (q: Db['query']) => Promise<T>) =>
  t.asAdmin(async (q) => {
    await q('SET LOCAL ROLE app_auth');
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

async function createStaff(login: string, role: 'lecture' | 'exploitation' | 'admin'): Promise<string> {
  const r = await t.db.query<{ id: string }>('SELECT staff.create_staff($1, $2, $3, $4, $5) AS id', [mail(login), `Nom ${login}`, role, fakeHash(), hex(16)]);
  await t.db.query('UPDATE staff.staff_users SET pw_temporary = false WHERE id = $1', [r[0]!.id]);
  return r[0]!.id;
}

async function login(name: string): Promise<string> {
  const th = tokenHash();
  await asStaff(async (q) => {
    await q('SELECT state FROM staff.begin_login($1, $2)', [mail(name), '10.0.0.8']);
    return q('SELECT * FROM staff.finish_login($1, true, $2, $3)', [mail(name), th, '10.0.0.8']);
  });
  return th;
}

const NEW_FNS = ['demo_list', 'demo_counts', 'demo_set_status_once', 'demo_export_once', 'ai_usage_by_company', 'ai_usage_company'];
const ROLE_OF: Record<string, string> = {
  demo_list: 'lecture',
  demo_counts: 'lecture',
  demo_set_status_once: 'exploitation',
  demo_export_once: 'admin',
  ai_usage_by_company: 'lecture',
  ai_usage_company: 'lecture',
};

/** An invented prospect (raw insert; the public form is tested on its own). */
let ice = 100_000_000_000_000;
async function prospect(first: string, createdAt = 'now()'): Promise<string> {
  ice++;
  const r = await t.db.query<{ id: string }>(
    `INSERT INTO public.demo_requests (first_name, last_name, email, company_size, company_name, ice, job_role, heard_from, created_at)
     VALUES ($1, 'Testeur', $2, '1-10', $3, $4, NULL, NULL, ${createdAt}) RETURNING id::text AS id`,
    [first, `${first.toLowerCase().replace(/[^a-z]/g, '')}${ice}@exemple.test`, `Société ${first}`, String(ice)],
  );
  return r[0]!.id;
}

type Row = Record<string, unknown>;
const list = (th: string, status: string | null = null, since: string | null = null, page: number | null = 1) =>
  asStaff((q) => q<Row>('SELECT * FROM staff.demo_list($1, $2, $3, $4)', [th, status, since, page]));
const setStatus = (th: string, event: string, id: string | null, status: string | null, reason: string | null = REASON) =>
  asStaff((q) => q<{ r: Row }>('SELECT staff.demo_set_status_once($1, $2, $3, $4, $5) AS r', [th, event, id, status, reason])).then((r) => r[0]!.r);
const exportRows = (th: string, event: string, since: string | null = null, reason: string | null = 'export pour la campagne d’appels') =>
  asStaff((q) => q<Row>('SELECT * FROM staff.demo_export_once($1, $2, $3, $4)', [th, event, since, reason]));
const auditRows = (event: string) =>
  t.db.query<{ action: string; company_id: string | null; target: string | null; reason: string; before: unknown; after: unknown; staff_id: string }>(
    'SELECT action, company_id::text AS company_id, target, reason, before, after, staff_id::text AS staff_id FROM staff.audit_log WHERE client_event_id = $1',
    [event],
  );
const eventRow = (event: string) => t.db.query<{ result: unknown }>('SELECT result FROM staff.admin_events WHERE client_event_id = $1', [event]);
const demo = (id: string) =>
  t.db
    .query<{ status: string; status_at: Date | null; status_by: string | null; status_note: string | null; company_id: string | null }>(
      'SELECT status, status_at, status_by::text AS status_by, status_note, company_id::text AS company_id FROM public.demo_requests WHERE id = $1',
      [id],
    )
    .then((r) => r[0]!);

let lect = '';
let expl = '';
let adm = '';
let explId = '';
let admId = '';

beforeAll(async () => {
  t = await createTestDb();
  await createStaff('d_lect', 'lecture');
  explId = await createStaff('d_expl', 'exploitation');
  admId = await createStaff('d_adm', 'admin');
  lect = await login('d_lect');
  expl = await login('d_expl');
  adm = await login('d_adm');
});

afterAll(async () => {
  await t.db.close();
});

describe('wall: grants, definer, _require first', () => {
  it('app_staff may EXECUTE the six functions; app_user / app_auth / PUBLIC none; definer, search_path pinned, owner app_owner', async () => {
    const rows = await t.db.query<{ fn: string; staff: boolean; usr: boolean; auth: boolean; pub: number; definer: boolean; pinned: boolean; owner: string }>(`
      SELECT p.proname AS fn, has_function_privilege('app_staff', p.oid, 'EXECUTE') AS staff,
             has_function_privilege('app_user', p.oid, 'EXECUTE') AS usr, has_function_privilege('app_auth', p.oid, 'EXECUTE') AS auth,
             (SELECT count(*)::int FROM aclexplode(coalesce(p.proacl, acldefault('f', p.proowner))) a WHERE a.grantee = 0) AS pub,
             p.prosecdef AS definer, EXISTS (SELECT 1 FROM unnest(p.proconfig) c WHERE c LIKE 'search_path=%') AS pinned,
             pg_get_userbyid(p.proowner) AS owner
        FROM pg_proc p WHERE p.pronamespace = 'staff'::regnamespace AND p.proname = ANY($1) ORDER BY 1`, [NEW_FNS]);
    expect(rows.map((r) => r.fn).sort()).toEqual([...NEW_FNS].sort());
    for (const r of rows) expect(r, r.fn).toMatchObject({ staff: true, usr: false, auth: false, pub: 0, definer: true, pinned: true, owner: 'app_owner' });
  });

  it('staff._require (with its role) is the first thing each function does; the writes keep the journal and replay steps', async () => {
    const rows = await t.db.query<{ fn: string; src: string }>(
      `SELECT p.proname AS fn, p.prosrc AS src FROM pg_proc p WHERE p.pronamespace = 'staff'::regnamespace AND p.proname = ANY($1)`,
      [NEW_FNS],
    );
    expect(rows).toHaveLength(6);
    for (const r of rows) {
      expect(r.src, r.fn).toMatch(new RegExp(`^\\s*(#variable_conflict use_column\\s+)?DECLARE\\s+v uuid := staff\\._require\\(p_token_hash, '${ROLE_OF[r.fn]}'\\);`));
      if (r.fn.endsWith('_once')) {
        for (const s of ['staff._audit(', 'staff._event_begin(', 'staff._event_done(']) expect(r.src, r.fn).toContain(s);
      }
    }
  });

  it('the month helper: nobody may call it (app_staff included)', async () => {
    const r = await t.db.query<{ staff: boolean; usr: boolean; pub: number }>(`
      SELECT has_function_privilege('app_staff', p.oid, 'EXECUTE') AS staff, has_function_privilege('app_user', p.oid, 'EXECUTE') AS usr,
             (SELECT count(*)::int FROM aclexplode(coalesce(p.proacl, acldefault('f', p.proowner))) a WHERE a.grantee = 0) AS pub
        FROM pg_proc p WHERE p.oid = 'staff._month_bounds(text)'::regprocedure`);
    expect(r[0]).toEqual({ staff: false, usr: false, pub: 0 });
  });

  it('app_user and app_auth cannot call them; demo_requests stays closed to every app role', async () => {
    for (const role of ['app_user', 'app_auth']) {
      for (const sql of [`SELECT * FROM staff.demo_list($1, NULL, NULL, 1)`, `SELECT * FROM staff.ai_usage_by_company($1, NULL)`]) {
        const r = await codeOf(
          t.asAdmin(async (q) => {
            await q(`SET LOCAL ROLE ${role}`);
            return q(sql, [adm]);
          }),
        );
        expect(r, `${role} ${sql}`).toMatch(/permission denied/);
      }
    }
    const g = await t.db.query<{ who: string; sel: boolean }>(`
      SELECT w.who, has_table_privilege(w.who, 'public.demo_requests', 'SELECT,INSERT,UPDATE,DELETE') AS sel
        FROM (VALUES ('app_user'), ('app_auth'), ('app_staff')) w(who)`);
    expect(g.every((x) => !x.sel)).toBe(true);
    const rls = await t.db.query<{ forced: boolean }>(`SELECT relforcerowsecurity AS forced FROM pg_class WHERE oid = 'public.demo_requests'::regclass`);
    expect(rls[0]!.forced).toBe(true);
  });

  it('no session -> no_session; wrong role -> forbidden_role', async () => {
    const calls: Record<string, (th: string) => Promise<unknown>> = {
      demo_list: (th) => list(th),
      demo_counts: (th) => asStaff((q) => q('SELECT staff.demo_counts($1)', [th])),
      demo_set_status_once: (th) => setStatus(th, randomUUID(), randomUUID(), 'contacted'),
      demo_export_once: (th) => exportRows(th, randomUUID()),
      ai_usage_by_company: (th) => asStaff((q) => q('SELECT * FROM staff.ai_usage_by_company($1, NULL)', [th])),
      ai_usage_company: (th) => asStaff((q) => q('SELECT staff.ai_usage_company($1, $2, NULL)', [th, randomUUID()])),
    };
    for (const fn of NEW_FNS) for (const th of [tokenHash(), 'nope']) expect(await codeOf(calls[fn]!(th)), fn).toBe('no_session');
    expect(await codeOf(calls.demo_set_status_once!(lect))).toBe('forbidden_role');
    expect(await codeOf(calls.demo_export_once!(lect))).toBe('forbidden_role');
    expect(await codeOf(calls.demo_export_once!(expl))).toBe('forbidden_role');
  });
});

describe('T26: demo list and status', () => {
  let a = '';
  let b = '';
  let old = '';

  beforeAll(async () => {
    old = await prospect('Ancien', `now() - interval '40 days'`);
    a = await prospect('Amina');
    b = await prospect('Badr');
    // Distinct times so 'newest first' never depends on two rows landing in the same millisecond (fast CI).
    await t.db.query(`UPDATE public.demo_requests SET created_at = now() - interval '2 minutes' WHERE id = $1`, [a]);
    await t.db.query(`UPDATE public.demo_requests SET created_at = now() - interval '1 minute' WHERE id = $1`, [b]);
  });

  it('a new request (raw or through the public form) starts as new, no status fields', async () => {
    expect(await demo(a)).toEqual({ status: 'new', status_at: null, status_by: null, status_note: null, company_id: null });
    const sent = await asAuth((q) =>
      q<{ r: string }>('SELECT auth.submit_demo_request($1, $2, $3, $4, $5, $6, $7, $8) AS r', ['Yasmine', 'Formulaire', 'yasmine@exemple.test', '11-50', 'Formulaire SARL', '000000000000777', null, null]),
    );
    expect(sent[0]!.r).toBe('received');
    const row = await t.db.query<{ status: string }>(`SELECT status FROM public.demo_requests WHERE ice = '000000000000777'`);
    expect(row[0]!.status).toBe('new');
  });

  it('list: newest first, every role from lecture, filters by status and since day, total', async () => {
    const all = await list(lect);
    expect(all.map((r) => r.first_name).slice(0, 2)).toEqual(['Yasmine', 'Badr']);
    expect(Number(all[0]!.total)).toBe(all.length);
    expect(Object.keys(all[0]!).sort()).toEqual(
      ['id', 'created_at', 'first_name', 'last_name', 'email', 'company_size', 'company_name', 'ice', 'job_role', 'heard_from', 'status', 'status_at', 'status_by_name', 'status_note', 'company_id', 'total',
        // 1360: the rest of the file
        'city', 'trade', 'charges_vat', 'phone', 'lang', 'start_mode', 'import_from', 'setup_self', 'setup_name', 'setup_phone', 'requester_is_owner'].sort(),
    );
    const since = new Date(Date.now() - 10 * 86_400_000).toISOString().slice(0, 10);
    expect((await list(lect, null, since)).map((r) => r.id)).not.toContain(old);
    expect((await list(lect, null, null)).map((r) => r.id)).toContain(old);
    expect((await list(lect, 'contacted')).length).toBe(0);
    for (const [s, p] of [['nouveau', 1], [null, 0], [null, 10001]] as const) expect(await codeOf(list(lect, s, null, p)), `${s} ${p}`).toBe('invalid_input');
  });

  it('status change: the row, one journal row with the status only (no person), the event; counts follow', async () => {
    const e = randomUUID();
    const t0 = Date.now();
    const r = await setStatus(expl, e, a, 'contacted');
    expect(r).toMatchObject({ id: a, status: 'contacted' });
    const d = await demo(a);
    expect(d).toMatchObject({ status: 'contacted', status_by: explId, status_note: REASON, company_id: null });
    expect(Math.abs(new Date(d.status_at!).getTime() - t0)).toBeLessThan(60_000);
    const j = await auditRows(e);
    expect(j).toEqual([{ action: 'demo.set_status', company_id: null, target: a, reason: REASON, before: { status: 'new' }, after: { status: 'contacted' }, staff_id: explId }]);
    expect(JSON.stringify(j)).not.toMatch(/Amina|exemple\.test|Société/);
    expect(await eventRow(e)).toHaveLength(1);
    const listed = (await list(lect, 'contacted')).find((x) => x.id === a)!;
    expect(listed).toMatchObject({ status: 'contacted', status_by_name: 'Nom d_expl', status_note: REASON });
    const counts = await asStaff((q) => q<{ c: Record<string, number> }>('SELECT staff.demo_counts($1) AS c', [lect]));
    expect(counts[0]!.c).toEqual({ new: 3, contacted: 1, converted: 0, rejected: 0 });
  });

  it('replay: same event + same body -> same answer, one change, one journal row; other body -> invalid_event', async () => {
    const e = randomUUID();
    const first = await setStatus(expl, e, b, 'rejected');
    await t.db.query(`UPDATE public.demo_requests SET status = 'new' WHERE id = $1`, [b]);
    expect(await setStatus(expl, e, b, 'rejected')).toEqual(first);
    expect((await demo(b)).status).toBe('new'); // the replay changed nothing
    expect(await auditRows(e)).toHaveLength(1);
    expect(await codeOf(setStatus(expl, e, b, 'contacted'))).toBe('invalid_event');
    expect(await codeOf(setStatus(expl, e, b, 'rejected', `${REASON} bis`))).toBe('invalid_event');
    expect(await codeOf(setStatus(adm, e, b, 'rejected'))).toBe('invalid_event');
    expect(await auditRows(e)).toHaveLength(1);
  });

  it('reason: missing, short or > 500 -> invalid_input, nothing changed; the note keeps 300 characters at most', async () => {
    for (const reason of [null, '', 'court', '   neuf car   ', 'x'.repeat(501)]) {
      const e = randomUUID();
      expect(await codeOf(setStatus(expl, e, b, 'contacted', reason)), String(reason)).toBe('invalid_input');
      expect(await auditRows(e)).toHaveLength(0);
      expect(await eventRow(e)).toHaveLength(0);
    }
    expect((await demo(b)).status).toBe('new');
    const long = `${'motif long '.repeat(40)}fin`.slice(0, 450);
    await setStatus(adm, randomUUID(), b, 'contacted', long);
    expect((await demo(b)).status_note).toBe(long.trim().slice(0, 300));
  });

  it('bad status -> invalid_input; unknown request -> not_found; a row linked to a company stays converted', async () => {
    for (const s of ['nouveau', null]) expect(await codeOf(setStatus(expl, randomUUID(), a, s))).toBe('invalid_input');
    expect(await codeOf(setStatus(expl, randomUUID(), randomUUID(), 'contacted'))).toBe('not_found');
    const co: SeededCompany = await seedCompany(t, 'Convertie SARL');
    await setStatus(expl, randomUUID(), a, 'converted');
    await t.db.query('UPDATE public.demo_requests SET company_id = $2 WHERE id = $1', [a, co.companyId]);
    expect(await codeOf(setStatus(expl, randomUUID(), a, 'rejected'))).toBe('invalid_input');
    expect((await demo(a)).status).toBe('converted');
    // the table refuses a company on a row that is not converted
    expect(await codeOf(t.db.query(`UPDATE public.demo_requests SET company_id = $2 WHERE id = $1`, [b, co.companyId]))).toMatch(/demo_requests_company_converted/);
  });

  it('the 12-month purge and the CLI list still work with the new columns', async () => {
    const gone = await prospect('Périmé', `now() - interval '13 months'`);
    await setStatus(expl, randomUUID(), gone, 'rejected');
    const cli = await t.db.query<Row>('SELECT * FROM app.admin_list_demo_requests(NULL)');
    expect(Object.keys(cli[0]!).sort()).toEqual(['company_name', 'company_size', 'created_at', 'email', 'first_name', 'heard_from', 'ice', 'job_role', 'last_name'].sort());
    expect(cli.some((r) => r.first_name === 'Périmé')).toBe(true);
    const n = await t.db.query<{ n: number }>('SELECT app.purge_demo_requests(false, now()) AS n');
    expect(n[0]!.n).toBe(1);
    expect(await t.db.query('SELECT 1 FROM public.demo_requests WHERE id = $1', [gone])).toHaveLength(0);
  });
});

describe('T27: CSV export rows (admin), journal holds the count only', () => {
  it('admin: the rows (CLI columns); one journal row with count + since; admin_events holds no person', async () => {
    const e = randomUUID();
    const rows = await exportRows(adm, e);
    const total = await t.db.query<{ n: number }>('SELECT count(*)::int AS n FROM public.demo_requests');
    expect(rows).toHaveLength(total[0]!.n);
    expect(Object.keys(rows[0]!).sort()).toEqual(['company_name', 'company_size', 'created_at', 'email', 'first_name', 'heard_from', 'ice', 'job_role', 'last_name'].sort());
    const j = await auditRows(e);
    expect(j).toEqual([{ action: 'demo.export', company_id: null, target: null, reason: 'export pour la campagne d’appels', before: null, after: { count: rows.length, since: null }, staff_id: admId }]);
    const ev = await eventRow(e);
    expect(ev[0]!.result).toEqual({ count: rows.length, since: null, upto: expect.any(String) });
    const stored = JSON.stringify([j, ev]);
    for (const r of rows) {
      expect(stored).not.toContain(String(r.email));
      expect(stored).not.toContain(String(r.ice));
    }
  });

  it('since: only the requests from that day on; the count says so', async () => {
    const e = randomUUID();
    const since = new Date(Date.now() - 10 * 86_400_000).toISOString().slice(0, 10);
    const rows = await exportRows(adm, e, since);
    expect(rows.some((r) => r.first_name === 'Ancien')).toBe(false);
    expect((await auditRows(e))[0]!.after).toEqual({ count: rows.length, since });
  });

  it('replay: the rows again, no second journal row; other content -> invalid_event', async () => {
    const e = randomUUID();
    const first = await exportRows(adm, e);
    expect(await exportRows(adm, e)).toEqual(first);
    expect(await auditRows(e)).toHaveLength(1);
    expect(await codeOf(exportRows(adm, e, '2026-01-01'))).toBe('invalid_event');
  });

  it('replay never returns a request received after the first export (QA STOP 3 S3-2)', async () => {
    const e = randomUUID();
    const first = await exportRows(adm, e);
    await prospect('Tardif', 'clock_timestamp()');
    const again = await exportRows(adm, e);
    expect(again).toEqual(first);
    expect(again.some((r) => r.first_name === 'Tardif')).toBe(false);
    expect(await auditRows(e)).toHaveLength(1);
    // a new export (new event, its own journal row) does see it
    expect((await exportRows(adm, randomUUID())).some((r) => r.first_name === 'Tardif')).toBe(true);
  });

  it('reason refused -> invalid_input, no journal, no event (the rows never leave the database)', async () => {
    for (const reason of [null, 'court', 'x'.repeat(501)]) {
      const e = randomUUID();
      expect(await codeOf(exportRows(adm, e, null, reason))).toBe('invalid_input');
      expect(await auditRows(e)).toHaveLength(0);
      expect(await eventRow(e)).toHaveLength(0);
    }
  });

  it('lecture and exploitation are refused', async () => {
    for (const th of [lect, expl]) {
      const e = randomUUID();
      expect(await codeOf(exportRows(th, e))).toBe('forbidden_role');
      expect(await auditRows(e)).toHaveLength(0);
    }
  });
});

describe('T28: AI usage per company — numbers only, never proposal_id / user_id', () => {
  let A: SeededCompany;
  let B: SeededCompany;
  const PROPOSAL = randomUUID();

  async function usage(co: SeededCompany, task: string, model: string, cost: number, outcome: 'ok' | 'echec', at = 'now()') {
    // a proposal id that exists nowhere (foreign keys off for the seed only): it must never come out
    await t.asAdmin(async (q) => {
      await q('SET LOCAL session_replication_role = replica');
      await q(
        `INSERT INTO public.ai_usage (company_id, task, proposal_id, model, input_tokens, output_tokens, cache_write_tokens, cache_read_tokens, cost_micro_usd, outcome, user_id, created_at)
         VALUES ($1, $2, $3, $4, 1000, 200, 10, 5, $5, $6, $7, ${at})`,
        [co.companyId, task, PROPOSAL, model, cost, outcome, co.userIds.owner],
      );
    });
  }

  beforeAll(async () => {
    A = await seedCompany(t, 'IA Alpha SARL');
    B = await seedCompany(t, 'IA Beta SARL');
    // 0422 / 1482: active company with no budget row uses its plan's limit (Pro: 12 USD); pinned, the by-company test counts on it
    await t.db.query(`UPDATE companies SET plan_tier = 'pro', plan_state = 'active' WHERE id = $1`, [B.companyId]);
    await usage(A, 'tender_read', 'claude-sonnet-5-5', 2_000_000, 'ok');
    await usage(A, 'tender_read', 'claude-sonnet-5-5', 1_000_000, 'echec');
    await usage(A, 'tender_go', 'claude-haiku-5-5', 500_000, 'ok');
    await usage(A, 'tender_go', 'claude-haiku-5-5', 9_000_000, 'ok', `now() - interval '70 days'`);
    await usage(B, 'tender_go', 'claude-haiku-5-5', 100_000, 'ok');
    await t.db.query('INSERT INTO public.ai_budgets (company_id, monthly_limit_micro_usd) VALUES ($1, 5000000)', [A.companyId]);
  });

  const ids = () => [A.companyId, B.companyId];
  /** bigint / numeric come back as strings on node-pg, numbers on PGlite. */
  const NUMS = ['input_tokens', 'output_tokens', 'cache_write_tokens', 'cache_read_tokens', 'cost_micro_usd', 'limit_micro_usd', 'pct_used'];
  const norm = (r: Row | undefined) => (r ? Object.fromEntries(Object.entries(r).map(([k, v]) => [k, NUMS.includes(k) && v !== null ? Number(v) : v])) : r);

  it('by company: this month, calls / ok / failed / tokens / cost / limit / % used; no id of a proposal or a user', async () => {
    const rows = await asStaff((q) => q<Row>('SELECT * FROM staff.ai_usage_by_company($1, NULL)', [lect]));
    const mine = rows.filter((r) => ids().includes(String(r.company_id)));
    expect(mine.map((r) => r.company_name)).toEqual(['IA Alpha SARL', 'IA Beta SARL']);
    const a = mine[0]!;
    expect(norm(a)).toMatchObject({
      calls: 3, ok_calls: 2, failed_calls: 1, input_tokens: 3000, output_tokens: 600, cache_write_tokens: 30, cache_read_tokens: 15,
      cost_micro_usd: 3_500_000, limit_micro_usd: 5_000_000, pct_used: 70,
    });
    expect(Object.keys(a).sort()).toEqual(
      ['month', 'company_id', 'company_name', 'calls', 'ok_calls', 'failed_calls', 'input_tokens', 'output_tokens', 'cache_write_tokens', 'cache_read_tokens', 'cost_micro_usd', 'limit_micro_usd', 'pct_used'].sort(),
    );
    expect(Number(mine[1]!.limit_micro_usd)).toBe(12_000_000);
    const json = JSON.stringify(rows);
    expect(json).not.toMatch(/proposal|user/i);
    expect(json).not.toContain(A.userIds.owner);
    expect(json).not.toContain(PROPOSAL);
  });

  it('another month: that month only; a company with a switch on and no call shows zeros; bad month -> invalid_input', async () => {
    // the month of the seeded old row, in the database's own (Casablanca) calendar, not the machine clock's
    const pastMonth = (await t.asAdmin((q) => q<{ m: string }>(
      `SELECT to_char(created_at AT TIME ZONE 'Africa/Casablanca', 'YYYY-MM') AS m FROM public.ai_usage WHERE company_id = $1 AND cost_micro_usd = 9000000`, [A.companyId],
    )))[0]!.m;
    const rows = await asStaff((q) => q<Row>('SELECT * FROM staff.ai_usage_by_company($1, $2)', [lect, pastMonth]));
    const a = rows.find((r) => r.company_id === A.companyId);
    expect(norm(a)).toMatchObject({ month: pastMonth, calls: 1, cost_micro_usd: 9_000_000 });
    expect(rows.find((r) => r.company_id === B.companyId)).toBeUndefined();
    const C = await seedCompany(t, 'IA Zéro SARL');
    await t.db.query(`INSERT INTO public.ai_doc_switches (company_id, doc_type, enabled, model, pack_version) VALUES ($1, 'facture', true, 'claude-haiku-5-5', '1')`, [C.companyId]);
    const now = await asStaff((q) => q<Row>('SELECT * FROM staff.ai_usage_by_company($1, NULL)', [lect]));
    expect(norm(now.find((r) => r.company_id === C.companyId))).toMatchObject({ calls: 0, cost_micro_usd: 0, pct_used: 0 });
    for (const m of ['2026-13', '26-01', 'x', '2026-1', '1999-01']) {
      expect(await codeOf(asStaff((q) => q('SELECT * FROM staff.ai_usage_by_company($1, $2)', [lect, m]))), m).toBe('invalid_input');
    }
  });

  it('one company: per task + model and per day; totals; unknown company -> not_found; no proposal / user', async () => {
    const r = (await asStaff((q) => q<{ r: Record<string, unknown> }>('SELECT staff.ai_usage_company($1, $2, NULL) AS r', [lect, A.companyId])))[0]!.r;
    expect(r).toMatchObject({ companyId: A.companyId, companyName: 'IA Alpha SARL', limitMicroUsd: 5_000_000, costMicroUsd: 3_500_000 });
    expect(r.byTaskModel).toEqual([
      { task: 'tender_read', model: 'claude-sonnet-5-5', calls: 2, okCalls: 1, failedCalls: 1, inputTokens: 2000, outputTokens: 400, cacheWriteTokens: 20, cacheReadTokens: 10, costMicroUsd: 3_000_000 },
      { task: 'tender_go', model: 'claude-haiku-5-5', calls: 1, okCalls: 1, failedCalls: 0, inputTokens: 1000, outputTokens: 200, cacheWriteTokens: 10, cacheReadTokens: 5, costMicroUsd: 500_000 },
    ]);
    const days = r.byDay as Row[];
    expect(days).toHaveLength(2);
    for (const d of days) expect(d.day).toMatch(/^\d{4}-\d{2}-\d{2}$/);
    expect(Object.keys(r).sort()).toEqual(['byDay', 'byTaskModel', 'companyId', 'companyName', 'costMicroUsd', 'limitMicroUsd', 'month'].sort());
    expect(JSON.stringify(r)).not.toMatch(/proposal|user/i);
    expect(JSON.stringify(r)).not.toContain(PROPOSAL);
    expect(JSON.stringify(r)).not.toContain(A.userIds.owner);
    expect(await codeOf(asStaff((q) => q('SELECT staff.ai_usage_company($1, $2, NULL)', [lect, randomUUID()])))).toBe('not_found');
    expect(await codeOf(asStaff((q) => q('SELECT staff.ai_usage_company($1, $2, $3)', [lect, A.companyId, 'mois'])))).toBe('invalid_input');
  });
});
