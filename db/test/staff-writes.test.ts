// 0207: staff company writes — plan, construction pack, sector, AI switch, AI budget, storage quota
// (plan T20 journal row in the same transaction, T22 replay, T23 reason, T25 pack off keeps data and
// the Marches priced-model rule, roles, the wall for the new functions). Routes: api/test/admin-writes.test.ts.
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
const REASON = 'demande du client par téléphone';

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

async function createStaff(login: string, role: 'lecture' | 'exploitation' | 'admin'): Promise<string> {
  const r = await t.db.query<{ id: string }>('SELECT staff.create_staff($1, $2, $3, $4, $5) AS id', [mail(login), `Nom ${login}`, role, fakeHash(), hex(16)]);
  await t.db.query('UPDATE staff.staff_users SET pw_temporary = false WHERE id = $1', [r[0]!.id]);
  return r[0]!.id;
}

async function login(name: string): Promise<string> {
  const th = tokenHash();
  await asStaff(async (q) => {
    await q('SELECT state FROM staff.begin_login($1, $2)', [mail(name), '10.0.0.7']);
    return q('SELECT * FROM staff.finish_login($1, true, $2, $3)', [mail(name), th, '10.0.0.7']);
  });
  return th;
}

const NEW_FNS = ['set_plan_once', 'set_construction_pack_once', 'add_sector_once', 'set_ai_switch_once', 'set_ai_budget_once', 'set_storage_quota_once'];

/** One write per function, the arguments after (token, event, company) and before the reason. */
const WRITES: Record<string, { sql: string; args: unknown[] }> = {
  set_plan_once: { sql: 'SELECT staff.set_plan_once($1, $2, $3, $4, $5, $6) AS r', args: ['trial', 20] },
  set_construction_pack_once: { sql: 'SELECT staff.set_construction_pack_once($1, $2, $3, $4, $5) AS r', args: [true] },
  add_sector_once: { sql: 'SELECT staff.add_sector_once($1, $2, $3, $4, $5) AS r', args: ['negoce'] },
  set_ai_switch_once: { sql: 'SELECT staff.set_ai_switch_once($1, $2, $3, $4, $5, $6, $7, $8, $9, false) AS r', args: ['facture', true, 'claude-sonnet-5-5', '1.0.0', null] },
  set_ai_budget_once: { sql: 'SELECT staff.set_ai_budget_once($1, $2, $3, $4, $5) AS r', args: [5_000_000] },
  set_storage_quota_once: { sql: 'SELECT staff.set_storage_quota_once($1, $2, $3, $4, $5) AS r', args: [2_147_483_648] },
};

const write = (fn: string, th: string, event: string, company: string, args: unknown[] = WRITES[fn]!.args, reason: string | null = REASON) =>
  asStaff((q) => q<{ r: Record<string, unknown> }>(WRITES[fn]!.sql, [th, event, company, ...args, reason])).then((r) => r[0]!.r);

const auditRows = (event: string) =>
  t.db.query<{ actor: string; staff_id: string; at: Date; action: string; company_id: string; target: string | null; reason: string; before: unknown; after: unknown; ip: string | null }>(
    'SELECT actor, staff_id::text AS staff_id, at, action, company_id::text AS company_id, target, reason, before, after, ip FROM staff.audit_log WHERE client_event_id = $1',
    [event],
  );
const eventRows = (event: string) => t.db.query('SELECT 1 FROM staff.admin_events WHERE client_event_id = $1', [event]);
const company = (id: string) =>
  t.db
    .query<{ plan_state: string; trial_ends_on: string | null; construction_pack: boolean }>(
      'SELECT plan_state::text AS plan_state, trial_ends_on::text AS trial_ends_on, construction_pack FROM public.companies WHERE id = $1',
      [id],
    )
    .then((r) => r[0]!);
const planEvents = (id: string) => t.db.query<{ to_state: string; note: string | null }>('SELECT to_state::text AS to_state, note FROM public.company_plan_events WHERE company_id = $1 ORDER BY at, id', [id]);

let co: SeededCompany;
let lect = '';
let expl = '';
let adm = '';
let explId = '';

beforeAll(async () => {
  t = await createTestDb();
  co = await seedCompany(t, 'Écritures SARL');
  await createStaff('w_lect', 'lecture');
  explId = await createStaff('w_expl', 'exploitation');
  await createStaff('w_adm', 'admin');
  lect = await login('w_lect');
  expl = await login('w_expl');
  adm = await login('w_adm');
});

afterAll(async () => {
  await t.db.close();
});

describe('wall: grants, definer, _require first', () => {
  it('app_staff may EXECUTE the six writes; app_user / app_auth / PUBLIC none; definer, search_path pinned, owner app_owner', async () => {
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

  it('the two helpers: nobody may call them (app_staff included)', async () => {
    const rows = await t.db.query<{ sig: string; staff: boolean; usr: boolean; pub: number }>(`
      SELECT p.oid::regprocedure::text AS sig, has_function_privilege('app_staff', p.oid, 'EXECUTE') AS staff,
             has_function_privilege('app_user', p.oid, 'EXECUTE') AS usr,
             (SELECT count(*)::int FROM aclexplode(coalesce(p.proacl, acldefault('f', p.proowner))) a WHERE a.grantee = 0) AS pub
        FROM pg_proc p WHERE p.oid IN ('staff._sectors(uuid)'::regprocedure, 'staff._ai_switch(uuid,text)'::regprocedure)`);
    expect(rows).toHaveLength(2);
    for (const r of rows) expect(r.staff || r.usr || r.pub > 0, r.sig).toBe(false);
    expect(await codeOf(asStaff((q) => q('SELECT staff._sectors($1)', [co.companyId])))).toMatch(/permission denied/);
  });

  it('staff._require is the first thing every write does, and each writes the journal', async () => {
    const rows = await t.db.query<{ fn: string; src: string }>(
      `SELECT p.proname AS fn, p.prosrc AS src FROM pg_proc p WHERE p.pronamespace = 'staff'::regnamespace AND p.proname = ANY($1)`,
      [NEW_FNS],
    );
    expect(rows).toHaveLength(6);
    for (const r of rows) {
      expect(r.src, r.fn).toMatch(/^\s*DECLARE\s+v uuid := staff\._require\(p_token_hash, 'exploitation'\);/);
      expect(r.src, r.fn).toContain('staff._audit(');
      expect(r.src, r.fn).toContain('staff._event_begin(');
      expect(r.src, r.fn).toContain('staff._event_done(');
    }
  });

  it('app_user and app_auth cannot call the writes', async () => {
    for (const role of ['app_user', 'app_auth']) {
      const r = await codeOf(
        t.asAdmin(async (q) => {
          await q(`SET LOCAL ROLE ${role}`);
          return q('SELECT staff.set_plan_once($1, $2, $3, $4, $5, $6)', [adm, randomUUID(), co.companyId, 'locked', null, REASON]);
        }),
      );
      expect(r, role).toMatch(/permission denied/);
    }
  });

  it('no session -> no_session; role lecture -> forbidden_role (nothing changed, no journal row)', async () => {
    for (const fn of NEW_FNS) {
      for (const th of [tokenHash(), 'nope']) expect(await codeOf(write(fn, th, randomUUID(), co.companyId)), fn).toBe('no_session');
      const e = randomUUID();
      expect(await codeOf(write(fn, lect, e, co.companyId)), fn).toBe('forbidden_role');
      expect(await auditRows(e), fn).toHaveLength(0);
    }
  });
});

describe('T20: one journal row per write, same transaction', () => {
  it('each write: who / when / action / company / reason / before / after / event, and the change itself', async () => {
    const C = await seedCompany(t, 'Journal SARL');
    const id = C.companyId;
    const expected: Record<string, { action: string; target: string | null; before: unknown; after: unknown }> = {
      set_plan_once: {
        action: 'company.set_plan',
        target: null,
        before: { planState: 'trial', trialEndsOn: (await company(id)).trial_ends_on },
        after: { planState: 'trial', trialEndsOn: expect.stringMatching(/^\d{4}-\d{2}-\d{2}$/) },
      },
      set_construction_pack_once: { action: 'company.set_construction_pack', target: null, before: { constructionPack: true }, after: { constructionPack: true } },
      add_sector_once: { action: 'company.add_sector', target: 'negoce', before: { sectors: [] }, after: { sectors: ['negoce'] } },
      set_ai_switch_once: { action: 'company.set_ai_switch', target: 'facture', before: null, after: { enabled: true, model: 'claude-sonnet-5-5', packVersion: '1.0.0', sector: null } },
      set_ai_budget_once: { action: 'company.set_ai_budget', target: null, before: { limitMicroUsd: 24_000_000 }, after: { limitMicroUsd: 5_000_000, default: false } },
      set_storage_quota_once: { action: 'company.set_storage_quota', target: null, before: { quotaBytes: 1_073_741_824 }, after: { quotaBytes: 2_147_483_648 } },
    };
    for (const fn of NEW_FNS) {
      const e = randomUUID();
      const t0 = Date.now();
      await write(fn, expl, e, id);
      const rows = await auditRows(e);
      expect(rows, fn).toHaveLength(1);
      const r = rows[0]!;
      expect(r, fn).toMatchObject({ actor: 'staff', staff_id: explId, company_id: id, reason: REASON, ip: '10.0.0.7', ...expected[fn] });
      expect(Math.abs(new Date(r.at).getTime() - t0), fn).toBeLessThan(60_000);
      expect(await eventRows(e), fn).toHaveLength(1);
    }
    // the changes are there
    const after = await t.db.query<{ sectors: string[]; budget: string; quota: string; sw: boolean }>(
      `SELECT (SELECT array_agg(sector) FROM public.company_sectors WHERE company_id = $1) AS sectors,
              (SELECT monthly_limit_micro_usd::text FROM public.ai_budgets WHERE company_id = $1) AS budget,
              (SELECT quota_bytes::text FROM public.company_storage WHERE company_id = $1) AS quota,
              (SELECT enabled FROM public.ai_doc_switches WHERE company_id = $1 AND doc_type = 'facture') AS sw`,
      [id],
    );
    expect(after[0]).toEqual({ sectors: ['negoce'], budget: '5000000', quota: '2147483648', sw: true });
    // the plan note is the reason
    expect((await planEvents(id)).at(-1)).toEqual({ to_state: 'trial', note: REASON });
  });

  it('a refused reason AFTER the change (staff._audit) rolls the change back: nothing kept, no event', async () => {
    const C = await seedCompany(t, 'Raison SARL');
    const before = await company(C.companyId);
    const e = randomUUID();
    expect(await codeOf(write('set_plan_once', adm, e, C.companyId, ['active', null], 'court'))).toBe('invalid_input');
    expect(await company(C.companyId)).toEqual(before);
    expect(await planEvents(C.companyId)).toHaveLength(0);
    expect(await eventRows(e)).toHaveLength(0);
  });

  it('a journal insert that fails (forced) rolls the change back too', async () => {
    const C = await seedCompany(t, 'Panne SARL');
    const before = await company(C.companyId);
    await t.db.exec(`
      CREATE FUNCTION public.t20_fail() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION 't20_forced'; END $$;
      CREATE TRIGGER t20_fail BEFORE INSERT ON staff.audit_log FOR EACH ROW EXECUTE FUNCTION public.t20_fail();`);
    try {
      const e1 = randomUUID();
      expect(await codeOf(write('set_plan_once', adm, e1, C.companyId, ['active', null]))).toBe('t20_forced');
      const e2 = randomUUID();
      expect(await codeOf(write('set_construction_pack_once', expl, e2, C.companyId, [false]))).toBe('t20_forced');
      expect(await eventRows(e1)).toHaveLength(0);
      expect(await eventRows(e2)).toHaveLength(0);
    } finally {
      await t.db.exec('DROP TRIGGER t20_fail ON staff.audit_log; DROP FUNCTION public.t20_fail();');
    }
    expect(await company(C.companyId)).toEqual(before);
    expect(await planEvents(C.companyId)).toHaveLength(0);
  });
});

describe('T22: replay', () => {
  it('same event + same body -> the same answer, one change, one journal row; other body -> invalid_event', async () => {
    const C = await seedCompany(t, 'Rejeu SARL');
    const e = randomUUID();
    const first = await write('set_plan_once', expl, e, C.companyId, ['trial', 10]);
    expect(first).toMatchObject({ companyId: C.companyId, planState: 'trial' });
    const again = await write('set_plan_once', expl, e, C.companyId, ['trial', 10]);
    expect(again).toEqual(first);
    expect(await planEvents(C.companyId)).toHaveLength(1);
    expect(await auditRows(e)).toHaveLength(1);
    // other content, other reason, other staff member -> invalid_event, nothing more
    expect(await codeOf(write('set_plan_once', expl, e, C.companyId, ['trial', 11]))).toBe('invalid_event');
    expect(await codeOf(write('set_plan_once', expl, e, C.companyId, ['trial', 10], `${REASON} bis`))).toBe('invalid_event');
    expect(await codeOf(write('set_plan_once', adm, e, C.companyId, ['trial', 10]))).toBe('invalid_event');
    // the same id for another kind of write
    expect(await codeOf(write('set_construction_pack_once', expl, e, C.companyId, [false]))).toBe('invalid_event');
    expect(await planEvents(C.companyId)).toHaveLength(1);
    expect(await auditRows(e)).toHaveLength(1);
    expect((await company(C.companyId)).construction_pack).toBe(true);
  });

  it('every write: a replay changes nothing more', async () => {
    const C = await seedCompany(t, 'Rejeu bis SARL');
    for (const fn of NEW_FNS) {
      const e = randomUUID();
      const a = await write(fn, expl, e, C.companyId);
      expect(await write(fn, expl, e, C.companyId), fn).toEqual(a);
      expect(await auditRows(e), fn).toHaveLength(1);
    }
  });
});

describe('T23: reason', () => {
  it('missing, empty, < 10 characters (after trimming) or > 500 -> invalid_input, nothing written', async () => {
    const C = await seedCompany(t, 'Motif SARL');
    for (const fn of NEW_FNS) {
      for (const reason of [null, '', 'court', '   neuf car   ', 'x'.repeat(501)]) {
        const e = randomUUID();
        expect(await codeOf(write(fn, expl, e, C.companyId, WRITES[fn]!.args, reason)), `${fn} ${String(reason)}`).toBe('invalid_input');
        expect(await auditRows(e)).toHaveLength(0);
        expect(await eventRows(e)).toHaveLength(0);
      }
    }
    expect(await planEvents(C.companyId)).toHaveLength(0);
    const sw = await t.db.query('SELECT 1 FROM public.ai_doc_switches WHERE company_id = $1', [C.companyId]);
    expect(sw).toHaveLength(0);
  });
  it('QA STOP 2 F5: tabs, new lines, no-break and zero-width marks are trimmed as the API trims them; only visible text counts', async () => {
    const C = await seedCompany(t, 'Motif invisible SARL');
    const ZW = ['\u200b', '\u200c', '\u200d', '\u2060', '\ufeff', '\u180e'];
    for (const reason of ['\t'.repeat(10), '\n'.repeat(10), '\u00a0'.repeat(10), '\u3000'.repeat(10), ...ZW.map((z) => z.repeat(10)), `\u200b\t neuf car \u200b\t`]) {
      const e = randomUUID();
      expect(await codeOf(write('set_ai_budget_once', expl, e, C.companyId, [1_000_000], reason)), JSON.stringify(reason)).toBe('invalid_input');
      expect(await eventRows(e)).toHaveLength(0);
    }
    const e = randomUUID();
    await write('set_ai_budget_once', expl, e, C.companyId, [1_000_000], `\u200b\t ${REASON} \ufeff\n`);
    expect((await auditRows(e))[0]!.reason).toBe(REASON);
    // the table check agrees with staff._audit (a row written by the owner directly)
    expect(await codeOf(t.db.query(`INSERT INTO staff.audit_log (actor, action, reason) VALUES ('cli', 'a.b', $1)`, ['\u200b'.repeat(12)]))).toMatch(/check/i);
  });
});

describe('plan: roles for lock / unlock, the rules of app.admin_set_plan', () => {
  it('exploitation: trial extension (active is admin since 1392); NOT lock; admin: lock and unlock; exploitation cannot touch a locked company', async () => {
    const C = await seedCompany(t, 'Suspendue SARL');
    const id = C.companyId;
    await write('set_plan_once', expl, randomUUID(), id, ['trial', 60]);
    expect(await company(id)).toMatchObject({ plan_state: 'trial' });
    await write('set_plan_once', adm, randomUUID(), id, ['active', null]); // 1392: trial -> active by hand is admin only
    const lockEvent = randomUUID();
    expect(await codeOf(write('set_plan_once', expl, lockEvent, id, ['locked', null]))).toBe('forbidden_role');
    expect(await auditRows(lockEvent)).toHaveLength(0);
    expect(await company(id)).toMatchObject({ plan_state: 'active' });
    await write('set_plan_once', adm, randomUUID(), id, ['locked', null]);
    expect(await company(id)).toMatchObject({ plan_state: 'locked' });
    for (const args of [['active', null], ['trial', 30]]) {
      expect(await codeOf(write('set_plan_once', expl, randomUUID(), id, args)), String(args[0])).toBe('forbidden_role');
    }
    expect(await company(id)).toMatchObject({ plan_state: 'locked' });
    await write('set_plan_once', adm, randomUUID(), id, ['active', null]);
    expect(await company(id)).toMatchObject({ plan_state: 'active' });
    expect((await planEvents(id)).map((e) => e.to_state)).toEqual(['trial', 'active', 'locked', 'active']);
  });

  it('QA STOP 2 F2: leaving active (to trial or locked) is admin only; exploitation keeps trial -> trial; trial -> active is admin (1392)', async () => {
    const C = await seedCompany(t, 'Payante SARL');
    const id = C.companyId;
    await write('set_plan_once', expl, randomUUID(), id, ['trial', 10]);
    expect(await codeOf(write('set_plan_once', expl, randomUUID(), id, ['active', null]))).toBe('forbidden_role'); // 1392
    await write('set_plan_once', adm, randomUUID(), id, ['active', null]);
    for (const args of [['trial', 1], ['trial', null], ['locked', null]]) {
      const e = randomUUID();
      expect(await codeOf(write('set_plan_once', expl, e, id, args)), JSON.stringify(args)).toBe('forbidden_role');
      expect(await auditRows(e)).toHaveLength(0);
      expect(await eventRows(e)).toHaveLength(0);
    }
    // active -> active by exploitation: no move out of active, allowed (a no-op event)
    await write('set_plan_once', expl, randomUUID(), id, ['active', null]);
    expect(await company(id)).toMatchObject({ plan_state: 'active' });
    expect((await write('set_plan_once', adm, randomUUID(), id, ['trial', 5])).planState).toBe('trial');
    expect((await planEvents(id)).map((e) => e.to_state)).toEqual(['trial', 'active', 'active', 'trial']);
  });

  it('QA STOP 2 F3: journal and plan-event times are the moment of the row (clock_timestamp), so they follow the real order', async () => {
    const defaults = await t.db.query<{ tbl: string; d: string }>(`
      SELECT c.table_schema || '.' || c.table_name AS tbl, c.column_default AS d FROM information_schema.columns c
       WHERE c.column_name = 'at' AND (c.table_schema, c.table_name) IN (('staff', 'audit_log'), ('staff', 'admin_events'), ('public', 'company_plan_events'))
       ORDER BY 1`);
    expect(defaults).toEqual([
      { tbl: 'public.company_plan_events', d: 'clock_timestamp()' },
      { tbl: 'staff.admin_events', d: 'clock_timestamp()' },
      { tbl: 'staff.audit_log', d: 'clock_timestamp()' },
    ]);
    // two writes in ONE transaction (now() would give both the same time): the second is later
    const C = await seedCompany(t, 'Ordre SARL');
    const [e1, e2] = [randomUUID(), randomUUID()];
    await asStaff(async (q) => {
      await q(WRITES.set_plan_once!.sql, [expl, e1, C.companyId, 'trial', 40, REASON]);
      await q('SELECT pg_sleep(0.01)');
      await q(WRITES.set_plan_once!.sql, [expl, e2, C.companyId, 'trial', 41, REASON]);
    });
    const a1 = (await auditRows(e1))[0]!.at.getTime();
    const a2 = (await auditRows(e2))[0]!.at.getTime();
    expect(a2).toBeGreaterThan(a1);
    const pe = await t.db.query<{ e: string }>('SELECT trial_ends_on::text AS e FROM public.company_plan_events WHERE company_id = $1 ORDER BY at DESC', [C.companyId]);
    expect(pe).toHaveLength(2);
    expect(pe[0]!.e > pe[1]!.e).toBe(true); // newest first = the 41-day trial
  });

  it('bad values -> invalid_input; unknown company -> not_found', async () => {
    for (const args of [['suspended', null], ['active', 7], ['trial', 0], ['trial', 366]]) {
      expect(await codeOf(write('set_plan_once', adm, randomUUID(), co.companyId, args)), JSON.stringify(args)).toBe('invalid_input');
    }
    expect(await codeOf(write('set_plan_once', expl, randomUUID(), randomUUID(), ['active', null]))).toBe('not_found');
    for (const fn of NEW_FNS.filter((f) => f !== 'set_plan_once')) {
      expect(await codeOf(write(fn, expl, randomUUID(), randomUUID())), fn).toBe('not_found');
    }
  });
});

describe('sector, AI, quota rules', () => {
  it('sector: commun or unknown -> invalid_input; idempotent', async () => {
    const C = await seedCompany(t, 'Secteur SARL');
    for (const s of ['commun', 'banque', null]) expect(await codeOf(write('add_sector_once', expl, randomUUID(), C.companyId, [s])), String(s)).toBe('invalid_input');
    await write('add_sector_once', expl, randomUUID(), C.companyId, ['btp']);
    const r = await write('add_sector_once', expl, randomUUID(), C.companyId, ['btp']);
    expect(r.sectors).toEqual(['btp']);
  });

  it('T25 AI: a Marches doc type with an unpriced model -> refused; a priced one works; on without a model kept from before is checked too', async () => {
    const C = await seedCompany(t, 'Marchés IA SARL');
    const id = C.companyId;
    const sw = (docType: string, enabled: boolean, model: string | null, pack: string | null = '1.0.0') =>
      write('set_ai_switch_once', expl, randomUUID(), id, [docType, enabled, model, pack, null]);
    expect(await codeOf(sw('marches_lecture', true, 'test-model'))).toBe('invalid_input');
    expect(await codeOf(sw('marches_avis', false, 'gpt-unknown'))).toBe('invalid_input');
    expect(await t.db.query('SELECT 1 FROM public.ai_doc_switches WHERE company_id = $1', [id])).toHaveLength(0);
    expect(await sw('marches_lecture', true, 'claude-haiku-5-5')).toMatchObject({ enabled: true, model: 'claude-haiku-5-5' });
    // an old unpriced model left in the row (made by hand): turning it on without a model is refused
    await t.db.query(`INSERT INTO public.ai_doc_switches (company_id, doc_type, enabled, model, pack_version) VALUES ($1, 'marches_avis', false, 'old-model', '1')`, [id]);
    expect(await codeOf(sw('marches_avis', true, null, null))).toBe('invalid_input');
    // off keeps the model, no price check needed
    expect(await sw('marches_avis', false, null, null)).toMatchObject({ enabled: false, model: 'old-model' });
    // other doc types: any model (as the CLI)
    expect(await sw('decompte', true, 'test-model')).toMatchObject({ enabled: true, model: 'test-model' });
    // on without model or pack -> invalid_input (app.set_ai_doc_switch)
    expect(await codeOf(sw('bon_livraison', true, null, null))).toBe('invalid_input');
  });

  it('budget: default (NULL) removes the row; out of range -> invalid_input; quota < 0 -> invalid_input', async () => {
    const C = await seedCompany(t, 'Budget SARL');
    await write('set_ai_budget_once', expl, randomUUID(), C.companyId, [20_000_000]);
    const e = randomUUID();
    expect(await write('set_ai_budget_once', expl, e, C.companyId, [null])).toEqual({ companyId: C.companyId, limitMicroUsd: 24_000_000 });
    expect((await auditRows(e))[0]).toMatchObject({ before: { limitMicroUsd: 20_000_000 }, after: { limitMicroUsd: 24_000_000, default: true } });
    expect(await t.db.query('SELECT 1 FROM public.ai_budgets WHERE company_id = $1', [C.companyId])).toHaveLength(0);
    expect(await codeOf(write('set_ai_budget_once', expl, randomUUID(), C.companyId, [-1]))).toBe('invalid_input');
    expect(await codeOf(write('set_storage_quota_once', expl, randomUUID(), C.companyId, [-1]))).toBe('invalid_input');
    expect(await codeOf(write('set_storage_quota_once', expl, randomUUID(), C.companyId, [null]))).toBe('invalid_input');
    // QA STOP 2 F4: the database bounds the quota as the API does (1 TB)
    expect(await codeOf(write('set_storage_quota_once', expl, randomUUID(), C.companyId, [1_099_511_627_777]))).toBe('invalid_input');
    expect(await codeOf(write('set_storage_quota_once', expl, randomUUID(), C.companyId, ['4611686018427387904']))).toBe('invalid_input');
    expect(await write('set_storage_quota_once', expl, randomUUID(), C.companyId, [1_099_511_627_776])).toMatchObject({ quotaBytes: 1_099_511_627_776 });
  });
});

describe('T25: construction pack off by staff hides, never deletes', () => {
  it('off: the flag only; every row of the company stays; on again: as it was', async () => {
    const C = await seedCompany(t, 'Chantier SARL');
    const id = C.companyId;
    await t.db.query(`INSERT INTO public.company_sectors (company_id, sector) VALUES ($1, 'btp')`, [id]);
    const counts = () =>
      t.db
        .query<{ n: string }>(
          `SELECT ((SELECT count(*) FROM public.projects WHERE company_id = $1) + (SELECT count(*) FROM public.memberships WHERE company_id = $1)
                 + (SELECT count(*) FROM public.company_roles WHERE company_id = $1) + (SELECT count(*) FROM public.company_sectors WHERE company_id = $1))::text AS n`,
          [id],
        )
        .then((r) => r[0]!.n);
    await t.asAdmin(async (q) => {
      await q('SET LOCAL session_replication_role = replica');
      await q(`INSERT INTO public.projects (company_id, number, year, name, photo_path, created_by) VALUES ($1, 1, 2026, 'Villa Anfa', 'p.jpg', $2)`, [id, C.userIds.owner]);
    });
    const n0 = await counts();
    const off = randomUUID();
    expect(await write('set_construction_pack_once', expl, off, id, [false])).toEqual({ companyId: id, constructionPack: false });
    expect((await company(id)).construction_pack).toBe(false);
    expect(await counts()).toBe(n0);
    expect((await auditRows(off))[0]).toMatchObject({ before: { constructionPack: true }, after: { constructionPack: false } });
    await write('set_construction_pack_once', expl, randomUUID(), id, [true]);
    expect((await company(id)).construction_pack).toBe(true);
    expect(await counts()).toBe(n0);
  });
});
