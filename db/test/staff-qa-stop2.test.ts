// QA STOP 2 (independent): attacks on the 0207 company writes, straight at the SQL functions.
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { Db } from '../src/db.js';
import { seedCompany, type SeededCompany } from '../src/seed.js';
import { createTestDb, type TestDb } from '../src/testing.js';

let t: TestDb;
const hex = (n: number) => randomBytes(n).toString('hex');
const tokenHash = () => createHash('sha256').update(randomBytes(32)).digest('hex');
const mail = (n: string) => `${n.replace(/_/g, '-')}@mosaid.test`;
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
async function createStaff(name: string, role: 'lecture' | 'exploitation' | 'admin', temporary = false): Promise<string> {
  const r = await t.db.query<{ id: string }>('SELECT staff.create_staff($1, $2, $3, $4, $5) AS id', [mail(name), `Nom ${name}`, role, `scrypt$1024$8$1$${hex(32)}`, hex(16)]);
  if (!temporary) await t.db.query('UPDATE staff.staff_users SET pw_temporary = false WHERE id = $1', [r[0]!.id]);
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

const SQL = {
  plan: 'SELECT staff.set_plan_once($1, $2, $3, $4, $5, $6) AS r',
  pack: 'SELECT staff.set_construction_pack_once($1, $2, $3, $4, $5) AS r',
  sector: 'SELECT staff.add_sector_once($1, $2, $3, $4, $5) AS r',
  ai: 'SELECT staff.set_ai_switch_once($1, $2, $3, $4, $5, $6, $7, $8, $9, false) AS r',
  budget: 'SELECT staff.set_ai_budget_once($1, $2, $3, $4, $5) AS r',
  quota: 'SELECT staff.set_storage_quota_once($1, $2, $3, $4, $5) AS r',
} as const;
type Op = keyof typeof SQL;
const ARGS: Record<Op, unknown[]> = {
  plan: ['trial', 20],
  pack: [false],
  sector: ['btp'],
  ai: ['facture', true, 'claude-sonnet-5-5', '1.0.0', null],
  budget: [5_000_000],
  quota: [2_000_000_000],
};
const w = (op: Op, th: string, ev: string, co: string, args: unknown[] = ARGS[op], reason: string | null = REASON) =>
  asStaff((q) => q<{ r: Record<string, unknown> }>(SQL[op], [th, ev, co, ...args, reason])).then((r) => r[0]!.r);

async function counts(): Promise<Map<string, number>> {
  const tabs = await t.db.query<{ n: string }>(`SELECT table_name AS n FROM information_schema.tables WHERE table_schema = 'public' AND table_type = 'BASE TABLE' ORDER BY 1`);
  const m = new Map<string, number>();
  for (const x of tabs) m.set(x.n, (await t.db.query<{ c: number }>(`SELECT count(*)::int AS c FROM public."${x.n}"`))[0]!.c);
  return m;
}
const changedTables = (a: Map<string, number>, b: Map<string, number>) => [...b.keys()].filter((k) => a.get(k) !== b.get(k)).sort();
const companyRow = async (id: string) => (await t.db.query<{ j: Record<string, unknown> }>('SELECT to_jsonb(c) AS j FROM public.companies c WHERE c.id = $1', [id]))[0]!.j;

let co: SeededCompany;
let other: SeededCompany;
let lect = '';
let expl = '';
let expl2 = '';
let adm = '';
let temp = '';

beforeAll(async () => {
  t = await createTestDb();
  co = await seedCompany(t, 'QA2 SARL');
  other = await seedCompany(t, 'QA2 Autre');
  await createStaff('q2_lect', 'lecture');
  await createStaff('q2_expl', 'exploitation');
  await createStaff('q2_expl2', 'exploitation');
  await createStaff('q2_adm', 'admin');
  await createStaff('q2_temp', 'admin', true);
  lect = await login('q2_lect');
  expl = await login('q2_expl');
  expl2 = await login('q2_expl2');
  adm = await login('q2_adm');
  temp = await login('q2_temp');
});
afterAll(async () => {
  await t.db.close();
});

describe('role wall on every write', () => {
  it('no session / garbage token / lecture / temporary password: refused, no event, no journal row', async () => {
    for (const op of Object.keys(SQL) as Op[]) {
      const ev = randomUUID();
      expect(await codeOf(w(op, 'f'.repeat(64), ev, co.companyId)), op).toBe('no_session');
      expect(await codeOf(w(op, "' OR 1=1 --", ev, co.companyId)), op).toBe('no_session');
      expect(await codeOf(w(op, lect, ev, co.companyId)), op).toBe('forbidden_role');
      expect(await codeOf(w(op, temp, ev, co.companyId)), op).toBe('password_change_required');
      expect(await t.db.query('SELECT 1 FROM staff.admin_events WHERE client_event_id = $1', [ev])).toHaveLength(0);
      expect(await t.db.query('SELECT 1 FROM staff.audit_log WHERE client_event_id = $1', [ev])).toHaveLength(0);
    }
  });

  it('exploitation: cannot lock, cannot unlock, cannot trial a locked company; a refused lock leaves no event (so the id stays free)', async () => {
    const C = await seedCompany(t, 'QA2 lock');
    const ev = randomUUID();
    expect(await codeOf(w('plan', expl, ev, C.companyId, ['locked', null]))).toBe('forbidden_role');
    expect(await t.db.query('SELECT 1 FROM staff.admin_events WHERE client_event_id = $1', [ev])).toHaveLength(0);
    // the same id by an admin then works (the refused try did not burn it)
    expect((await w('plan', adm, ev, C.companyId, ['locked', null])).planState).toBe('locked');
    for (const st of [['active', null], ['trial', 30], ['trial', null]]) {
      expect(await codeOf(w('plan', expl, randomUUID(), C.companyId, st)), JSON.stringify(st)).toBe('forbidden_role');
    }
    expect((await companyRow(C.companyId)).plan_state).toBe('locked');
    // replay of the admin's lock by the exploitation member: same id, same body, other staff -> invalid_event, not the cached answer
    expect(await codeOf(w('plan', expl, ev, C.companyId, ['locked', null]))).toBe('invalid_event');
    // admin lifts
    expect((await w('plan', adm, randomUUID(), C.companyId, ['active', null])).planState).toBe('active');
  });

  it('design check: exploitation CAN still change pack / sector / AI / budget / quota on a LOCKED company (only the plan is admin)', async () => {
    const C = await seedCompany(t, 'QA2 locked-others');
    await w('plan', adm, randomUUID(), C.companyId, ['locked', null]);
    for (const op of ['pack', 'sector', 'ai', 'budget', 'quota'] as Op[]) expect(await codeOf(w(op, expl, randomUUID(), C.companyId)), op).toBe('ok');
  });

  // FLIPPED after QA STOP 2 F2 (lead + Ali): any plan move that leaves 'active' is admin only. This test first
  // proved the finding (exploitation could do active -> trial 1 day); it now proves the fix.
  it('FIXED (F2): exploitation can NOT turn a paying (active) company into a 1-day trial; admin can', async () => {
    const C = await seedCompany(t, 'QA2 active->trial');
    await w('plan', adm, randomUUID(), C.companyId, ['active', null]);
    expect(await codeOf(w('plan', expl, randomUUID(), C.companyId, ['trial', 1]))).toBe('forbidden_role');
    expect((await companyRow(C.companyId)).plan_state).toBe('active');
    expect(await codeOf(w('plan', adm, randomUUID(), C.companyId, ['trial', 1]))).toBe('ok');
    expect((await companyRow(C.companyId)).plan_state).toBe('trial');
  });

  it('a live session whose role is lowered / account disabled is refused at once', async () => {
    await createStaff('q2_demote', 'admin');
    const th = await login('q2_demote');
    const C = await seedCompany(t, 'QA2 demote');
    await t.db.query(`UPDATE staff.staff_users SET role = 'lecture' WHERE email = $1`, [mail('q2_demote')]);
    expect(await codeOf(w('plan', th, randomUUID(), C.companyId, ['locked', null]))).toBe('forbidden_role');
    await t.db.query(`UPDATE staff.staff_users SET active = false WHERE email = $1`, [mail('q2_demote')]);
    expect(await codeOf(w('pack', th, randomUUID(), C.companyId))).toBe('no_session');
  });

  it('app_staff can execute only the intended functions (nothing starting with _ , no create / reset / disable / audit_cli)', async () => {
    const rows = await t.db.query<{ n: string }>(
      `SELECT p.proname AS n FROM pg_proc p WHERE p.pronamespace = 'staff'::regnamespace AND has_function_privilege('app_staff', p.oid, 'EXECUTE') ORDER BY 1`,
    );
    const names = rows.map((r) => r.n);
    for (const bad of ['audit_cli', 'create_staff', 'reset_staff', 'enable_staff', 'disable_staff']) expect(names, bad).not.toContain(bad);
    expect(names.filter((n) => n.startsWith('_'))).toEqual([]);
    for (const n of ['set_plan_once', 'set_construction_pack_once', 'add_sector_once', 'set_ai_switch_once', 'set_ai_budget_once', 'set_storage_quota_once']) expect(names).toContain(n);
  });
});

describe('replay / events', () => {
  it('another staff member cannot replay or read the first answer; another KIND with the same id -> invalid_event', async () => {
    const C = await seedCompany(t, 'QA2 replay');
    const ev = randomUUID();
    const first = await w('budget', expl, ev, C.companyId, [3_000_000]);
    expect(await w('budget', expl, ev, C.companyId, [3_000_000])).toEqual(first);
    expect(await codeOf(w('budget', expl2, ev, C.companyId, [3_000_000]))).toBe('invalid_event');
    expect(await codeOf(w('quota', expl, ev, C.companyId, [1_000_000_000]))).toBe('invalid_event');
    expect(await codeOf(w('budget', expl, ev, other.companyId, [3_000_000]))).toBe('invalid_event');
    expect(await codeOf(w('budget', expl, ev, C.companyId, [3_000_001]))).toBe('invalid_event');
    expect(await codeOf(w('budget', expl, ev, C.companyId, [3_000_000], REASON + ' '))).toBe('invalid_event'); // the hash is over the raw reason (the API trims first)
  });

  it('every field of the body is part of the replay hash (plan, ai switch)', async () => {
    const C = await seedCompany(t, 'QA2 hash');
    const ev = randomUUID();
    await w('ai', expl, ev, C.companyId, ['facture', true, 'claude-sonnet-5-5', '1.0.0', null]);
    const variants: unknown[][] = [
      ['devis', true, 'claude-sonnet-5-5', '1.0.0', null],
      ['facture', false, 'claude-sonnet-5-5', '1.0.0', null],
      ['facture', true, 'claude-opus-5-5', '1.0.0', null],
      ['facture', true, 'claude-sonnet-5-5', '1.0.1', null],
      ['facture', true, 'claude-sonnet-5-5', '1.0.0', 'btp'],
    ];
    for (const v of variants) expect(await codeOf(w('ai', expl, ev, C.companyId, v)), JSON.stringify(v)).toBe('invalid_event');
    expect(await codeOf(w('ai', expl, ev, C.companyId, ARGS.ai, 'une autre raison valable'))).toBe('invalid_event');
  });
});

describe('reason', () => {
  it('stored trimmed; 10 and 500 characters pass; 9 and 501 fail and roll the change back', async () => {
    const C = await seedCompany(t, 'QA2 reason');
    const e1 = randomUUID();
    await w('budget', expl, e1, C.companyId, [1_000_000], `   ${'é'.repeat(10)}   `);
    expect((await t.db.query<{ reason: string }>('SELECT reason FROM staff.audit_log WHERE client_event_id = $1', [e1]))[0]!.reason).toBe('é'.repeat(10));
    await w('budget', expl, randomUUID(), C.companyId, [1_000_001], 'ع'.repeat(500));
    for (const bad of ['é'.repeat(9), '   ' + 'x'.repeat(9) + '   ', 'x'.repeat(501), '', '          ', null]) {
      const ev = randomUUID();
      expect(await codeOf(w('budget', expl, ev, C.companyId, [9_999_999], bad)), JSON.stringify(bad)?.slice(0, 20)).toBe('invalid_input');
      expect(await t.db.query('SELECT 1 FROM staff.admin_events WHERE client_event_id = $1', [ev])).toHaveLength(0);
    }
    const lim = await t.db.query<{ m: string }>('SELECT monthly_limit_micro_usd::text AS m FROM public.ai_budgets WHERE company_id = $1', [C.companyId]);
    expect(lim[0]!.m).toBe('1000001');
  });

  // FLIPPED after QA STOP 2 F5: the database now trims tabs / new lines / zero-width marks as the API does
  // (staff._clean_reason), so 10 tabs are refused in SQL too (this test only logged them passing).
  it('DB-level: tabs / zero-width marks are trimmed, so 10 tabs or 10 U+200B are refused in SQL too', async () => {
    const C = await seedCompany(t, 'QA2 tabs');
    expect(await codeOf(w('budget', expl, randomUUID(), C.companyId, [1_000_000], '\t'.repeat(10)))).toBe('invalid_input');
    expect(await codeOf(w('budget', expl, randomUUID(), C.companyId, [1_000_000], '​'.repeat(10)))).toBe('invalid_input');
  });

  it('NUL byte in the reason: what the database answers (code recorded)', async () => {
    const C = await seedCompany(t, 'QA2 nul');
    console.log('NUL reason (SQL):', await codeOf(w('budget', expl, randomUUID(), C.companyId, [1_000_000], 'abcdefghij\u0000klm')));
  });
});

describe('bounds', () => {
  it('budget: -1, 1e12+1 refused; 0 and 1e12 ok; NULL = default; quota negative refused', async () => {
    const C = await seedCompany(t, 'QA2 bounds');
    // 0422 / 1482: active company NULL = the plan's default limit (Pro: 12 USD), pinned here
    await t.db.query(`UPDATE companies SET plan_tier = 'pro', plan_state = 'active' WHERE id = $1`, [C.companyId]);
    expect(await codeOf(w('budget', expl, randomUUID(), C.companyId, [-1]))).toBe('invalid_input');
    expect(await codeOf(w('budget', expl, randomUUID(), C.companyId, [1_000_000_000_001]))).toBe('invalid_input');
    expect(await codeOf(w('budget', expl, randomUUID(), C.companyId, [9223372036854775807n.toString()]))).toBe('invalid_input');
    expect(await codeOf(w('budget', expl, randomUUID(), C.companyId, [0]))).toBe('ok');
    expect(await codeOf(w('budget', expl, randomUUID(), C.companyId, [1_000_000_000_000]))).toBe('ok');
    expect((await w('budget', expl, randomUUID(), C.companyId, [null])).limitMicroUsd).toBe(12_000_000);
    expect(await codeOf(w('quota', expl, randomUUID(), C.companyId, [-1]))).toBe('invalid_input');
    expect(await codeOf(w('quota', expl, randomUUID(), C.companyId, [null]))).toBe('invalid_input');
    // the database has no upper bound on a quota (the API caps at 1 TB)
    console.log('quota 2^62 in SQL:', await codeOf(w('quota', expl, randomUUID(), C.companyId, [(2n ** 62n).toString()])));
  });

  it('trial days: 0, 366, -5, with active / locked refused; 1 and 365 ok; NULL = 30', async () => {
    const C = await seedCompany(t, 'QA2 days');
    for (const a of [['trial', 0], ['trial', 366], ['trial', -5], ['active', 5], ['locked', 5], ['trial', 2147483647], ['expired', null], [null, null]]) {
      expect(await codeOf(w('plan', adm, randomUUID(), C.companyId, a)), JSON.stringify(a)).toBe('invalid_input');
    }
    expect(await codeOf(w('plan', adm, randomUUID(), C.companyId, ['trial', 1]))).toBe('ok');
    expect(await codeOf(w('plan', adm, randomUUID(), C.companyId, ['trial', 365]))).toBe('ok');
    expect(await codeOf(w('plan', adm, randomUUID(), C.companyId, ['trial', null]))).toBe('ok');
  });

  it('unknown company -> not_found for every write; NULL company / event -> invalid_*', async () => {
    const id = randomUUID();
    for (const op of ['plan', 'pack', 'sector', 'budget', 'quota'] as Op[]) expect(await codeOf(w(op, expl, randomUUID(), id)), op).toBe('not_found');
    expect(await codeOf(w('ai', expl, randomUUID(), id, ['facture', true, 'claude-sonnet-5-5', '1', null]))).toBe('not_found');
    expect(await codeOf(asStaff((q) => q(SQL.pack, [expl, null, co.companyId, true, REASON])))).toBe('invalid_event');
    expect(await codeOf(asStaff((q) => q(SQL.pack, [expl, randomUUID(), null, true, REASON])))).toBe('invalid_input');
    expect(await codeOf(asStaff((q) => q(SQL.pack, [expl, randomUUID(), co.companyId, null, REASON])))).toBe('invalid_input');
  });
});

describe('AI switch (same rules as the CLI)', () => {
  const ai = (C: SeededCompany, a: unknown[]) => w('ai', expl, randomUUID(), C.companyId, a);
  it('marches_*: unpriced model refused (on, or model given when off); priced ok; trimmed; off without model ok', async () => {
    const C = await seedCompany(t, 'QA2 marches');
    expect(await codeOf(ai(C, ['marches_lecture', true, 'gpt-4', '1', null]))).toBe('invalid_input');
    expect(await codeOf(ai(C, ['marches_lecture', false, 'gpt-4', '1', null]))).toBe('invalid_input');
    expect(await codeOf(ai(C, ['marches_lecture', true, null, '1', null]))).toBe('invalid_input'); // no model at all
    expect(await codeOf(ai(C, ['marches_lecture', true, '   ', '1', null]))).toBe('invalid_input');
    expect(await codeOf(ai(C, ['marches_lecture', true, 'claude-sonnet-5-5 ', '1', null]))).toBe('ok');
    expect((await t.db.query<{ model: string }>(`SELECT model FROM public.ai_doc_switches WHERE company_id = $1`, [C.companyId]))[0]!.model).toBe('claude-sonnet-5-5');
    expect(await codeOf(ai(C, ['marches_lecture', false, null, null, null]))).toBe('ok');
    // LIKE is escaped: 'marchesX...' (no underscore) is a normal doc type
    expect(await codeOf(ai(C, ['marchesx', true, 'whatever', '1', null]))).toBe('ok');
    // an old unpriced model kept in the row cannot be re-enabled blind
    await t.db.query(`INSERT INTO public.ai_doc_switches (company_id, doc_type, enabled, model, pack_version) VALUES ($1, 'marches_old', false, 'legacy-model', '1')`, [C.companyId]);
    expect(await codeOf(ai(C, ['marches_old', true, null, null, null]))).toBe('invalid_input');
    expect(await codeOf(ai(C, ['marches_old', true, 'claude-haiku-5-5', null, null]))).toBe('ok');
  });

  it('doc type, model, pack version, sector validation', async () => {
    const C = await seedCompany(t, 'QA2 ai-shape');
    for (const a of [
      ['Facture', true, 'm', '1', null],
      ['1facture', true, 'm', '1', null],
      ['a'.repeat(65), true, 'm', '1', null],
      ["x'; drop table companies;--", true, 'm', '1', null],
      ['facture', true, 'm'.repeat(101), '1', null],
      ['facture', true, 'm', 'v'.repeat(33), null],
      ['facture', true, 'm', '1', 'bogus'],
      ['facture', true, null, '1', null],
      ['facture', true, 'm', null, null],
      ['facture', null, 'm', '1', null],
      [null, true, 'm', '1', null],
    ]) {
      expect(await codeOf(ai(C, a)), JSON.stringify(a)).toBe('invalid_input');
    }
    expect(await t.db.query('SELECT 1 FROM public.ai_doc_switches WHERE company_id = $1', [C.companyId])).toHaveLength(0);
    expect(await codeOf(ai(C, ['facture', true, 'm'.repeat(100), 'v'.repeat(32), 'commun']))).toBe('ok');
  });

  it('sector: commun / unknown / uppercase refused; idempotent add', async () => {
    const C = await seedCompany(t, 'QA2 sector');
    for (const s of ['commun', 'BTP', 'x', '', null]) expect(await codeOf(w('sector', expl, randomUUID(), C.companyId, [s])), String(s)).toBe('invalid_input');
    await w('sector', expl, randomUUID(), C.companyId, ['btp']);
    expect((await w('sector', expl, randomUUID(), C.companyId, ['btp'])).sectors).toEqual(['btp']);
  });
});

describe('a write touches only what it should', () => {
  const allowed: Record<Op, string[]> = {
    plan: ['audit_log', 'company_plan_events'],
    pack: ['audit_log'],
    sector: ['audit_log', 'company_sectors'],
    ai: ['audit_log', 'ai_doc_switches'],
    budget: ['audit_log', 'ai_budgets'],
    quota: ['audit_log', 'company_storage'],
  };
  it('row counts of every public table, the company row and the OTHER company: only the intended tables / columns move', async () => {
    const C = await seedCompany(t, 'QA2 scope');
    const changedCol: Record<Op, string[]> = { plan: ['plan_state', 'trial_ends_on'], pack: ['construction_pack'], sector: [], ai: [], budget: [], quota: [] };
    const args: Record<Op, unknown[]> = { ...ARGS, plan: ['active', null], pack: [true] };
    for (const op of Object.keys(SQL) as Op[]) {
      const before = await counts();
      const rowB = await companyRow(C.companyId);
      const otherB = await companyRow(other.companyId);
      const alsoB = await t.db.query('SELECT count(*)::int AS n FROM public.company_plan_events WHERE company_id = $1', [other.companyId]);
      await w(op, op === 'plan' ? adm : expl, randomUUID(), C.companyId, args[op]); // 1392: trial -> active needs the admin
      const after = await counts();
      const extra = changedTables(before, after).filter((x) => !allowed[op].includes(x));
      expect(extra, `${op}: tables moved`).toEqual([]);
      const rowA = await companyRow(C.companyId);
      const diff = Object.keys(rowA).filter((k) => JSON.stringify(rowA[k]) !== JSON.stringify(rowB[k]));
      expect(diff.every((k) => changedCol[op].includes(k)), `${op}: columns ${diff}`).toBe(true);
      expect(await companyRow(other.companyId)).toEqual(otherB);
      expect(await t.db.query('SELECT count(*)::int AS n FROM public.company_plan_events WHERE company_id = $1', [other.companyId])).toEqual(alsoB);
    }
  });

  it('pack off hides, never deletes: nothing deleted anywhere; the companies trigger journalled the flag change with the old and new row', async () => {
    const C = await seedCompany(t, 'QA2 pack');
    await w('pack', expl, randomUUID(), C.companyId, [true]);
    const before = await counts();
    await w('pack', expl, randomUUID(), C.companyId, [false]);
    const after = await counts();
    for (const [k, v] of before) expect(after.get(k)! >= v, `${k} lost rows`).toBe(true);
    const a = await t.db.query<{ old_row: { construction_pack: boolean }; new_row: { construction_pack: boolean } }>(
      `SELECT old_row, new_row FROM public.audit_log WHERE company_id = $1 AND table_name = 'companies' ORDER BY id DESC LIMIT 1`,
      [C.companyId],
    );
    expect(a[0]!.old_row.construction_pack).toBe(true);
    expect(a[0]!.new_row.construction_pack).toBe(false);
    // switching off again: no second trigger row (nothing changed), but still one staff journal row
    const n1 = (await t.db.query<{ n: number }>(`SELECT count(*)::int AS n FROM public.audit_log WHERE company_id = $1 AND table_name = 'companies'`, [C.companyId]))[0]!.n;
    const ev = randomUUID();
    await w('pack', expl, ev, C.companyId, [false]);
    expect((await t.db.query<{ n: number }>(`SELECT count(*)::int AS n FROM public.audit_log WHERE company_id = $1 AND table_name = 'companies'`, [C.companyId]))[0]!.n).toBe(n1);
    expect(await t.db.query('SELECT 1 FROM staff.audit_log WHERE client_event_id = $1', [ev])).toHaveLength(1);
  });

  it('journal rows hold no secret: before / after keys are whitelisted per action', async () => {
    const rows = await t.db.query<{ action: string; before: Record<string, unknown> | null; after: Record<string, unknown> | null }>(
      `SELECT action, before, after FROM staff.audit_log WHERE action LIKE 'company.%' AND actor = 'staff'`,
    );
    expect(rows.length).toBeGreaterThan(10);
    const ok: Record<string, string[]> = {
      'company.set_plan': ['planState', 'trialEndsOn'],
      'company.set_construction_pack': ['constructionPack'],
      'company.add_sector': ['sectors'],
      'company.set_ai_switch': ['enabled', 'model', 'packVersion', 'sector', 'realCompany'],
      'company.set_ai_budget': ['limitMicroUsd', 'default'],
      'company.set_storage_quota': ['quotaBytes'],
    };
    for (const r of rows) for (const side of [r.before, r.after]) for (const k of Object.keys(side ?? {})) expect(ok[r.action], `${r.action}.${k}`).toContain(k);
  });
});

describe('journal is in the same transaction', () => {
  it('a write that fails at the journal step (reason too short) leaves the change, the plan event and the replay row all rolled back', async () => {
    const C = await seedCompany(t, 'QA2 atomic');
    const before = await companyRow(C.companyId);
    const ev = randomUUID();
    expect(await codeOf(w('plan', adm, ev, C.companyId, ['locked', null], 'court'))).toBe('invalid_input');
    expect(await companyRow(C.companyId)).toEqual(before);
    expect(await t.db.query('SELECT 1 FROM public.company_plan_events WHERE company_id = $1', [C.companyId])).toHaveLength(0);
    expect(await t.db.query('SELECT 1 FROM staff.admin_events WHERE client_event_id = $1', [ev])).toHaveLength(0);
  });

  it('staff cannot write the journal or the events directly', async () => {
    for (const sql of ['INSERT INTO staff.audit_log (actor, action) VALUES (\'staff\', \'x\')', 'DELETE FROM staff.audit_log', 'UPDATE staff.audit_log SET reason = \'x\'', 'DELETE FROM staff.admin_events', 'UPDATE public.companies SET plan_state = \'locked\'']) {
      expect(await codeOf(asStaff((q) => q(sql))), sql).toMatch(/permission denied|schema/);
    }
  });
});
