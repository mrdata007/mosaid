// 1535: the agent runtime state (docs/AGENTIC_AI_ARCHITECTURE.md, package B2).
//   - the gates: company switch agent_actions, text_chat, the 'ai_data' wall; connector refused
//   - RLS / isolation: two companies, two users of one company (threads, steps, actions)
//   - the approval state machine: every legal move, every illegal one, terminal rows frozen
//   - decide: refused under app.ai_channel, refused without the action's permission, expired, decided twice
//   - commit: begin / finish exactly once (a second begin answers done, never run), busy while running, retry
//   - expiry sweep, stale marking, training capture writes nothing today, grants and table privileges
import { createHash, randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { seedCompany, type Role, type SeededCompany } from '../src/seed.js';
import type { Db } from '../src/db.js';
import { createTestDb, type TestDb, type UserCtx } from '../src/testing.js';

type Q = Db['query'];
let t: TestDb;
let A: SeededCompany;
let B: SeededCompany;
let W: SeededCompany; // switch on, 'ai_data' wall closed
let seller: Role; // a role of A that holds sales.manage (not the owner)
let outsider: Role; // a role of A without sales.manage

const PERM = 'sales.manage';
const sha = (s: string) => createHash('sha256').update(s).digest('hex');
const ctx = (co: SeededCompany, role: Role): UserCtx => ({ userId: co.userIds[role], companyId: co.companyId, deviceId: co.deviceId });
const as = <T>(c: UserCtx, fn: (q: Q) => Promise<T>, ai = false) =>
  t.asUser(c, async (q) => {
    if (ai) await q("SET LOCAL app.ai_channel = '1'");
    return fn(q);
  });
const one = async <T>(c: UserCtx, sql: string, params: unknown[] = [], ai = false): Promise<T> =>
  (await as(c, (q) => q<{ v: T }>(sql, params), ai))[0]!.v;

async function switchOn(co: SeededCompany, agent = true, chat = true): Promise<void> {
  await t.asAdmin((q) =>
    q(`UPDATE companies SET agent_actions = $2, text_chat = $3, text_chat_notice = '2026-11-28' WHERE id = $1`, [co.companyId, agent, chat]));
}

const openThread = (c: UserCtx, ai = true) =>
  one<string>(c, `SELECT app.agent_thread_open_once($1, 'supervisor', 'Factures du mois')::text AS v`, [randomUUID()], ai);

const appendStep = (c: UserCtx, thread: string, kind = 'tool_read', ai = true) =>
  one<string>(c, `SELECT app.agent_step_append_once($1, $2, $3, 'invoices.list', $4, 'ok', $5::jsonb, 1200, 80, 340, 'gemini-4-hydrogen', 'google', NULL, 'tool_read')::text AS v`,
    [randomUUID(), thread, kind, sha('{"month":"2026-12"}'), JSON.stringify([{ type: 'invoice', id: randomUUID() }])], ai);

interface Proposal { action: string; event: string }
async function propose(c: UserCtx, thread: string, opts: { perm?: string; pin?: boolean; ops?: string[]; event?: string; orderId?: string } = {}): Promise<Proposal> {
  const event = opts.event ?? randomUUID();
  const action = await one<string>(c,
    `SELECT app.agent_action_propose_once($1, $2, NULL, 'sales.invoice_remaining', $3::jsonb, $4::jsonb, $5::text[], $6, $7)::text AS v`,
    [event, thread, JSON.stringify({ orderId: opts.orderId ?? randomUUID() }), JSON.stringify({ title: 'Facturer le reste', totalCentimes: 120000 }),
      opts.ops ?? ['invoices.create_from_order'], opts.perm ?? PERM, opts.pin ?? false], true);
  return { action, event };
}
const publish = (c: UserCtx, action: string) => one<string>(c, `SELECT app.agent_action_publish($1) AS v`, [action], true);
const decide = (c: UserCtx, action: string, decision: 'approve' | 'reject', opts: { ai?: boolean; event?: string } = {}) =>
  one<string>(c, `SELECT app.agent_action_decide_once($1, $2, $3, 'ok') AS v`, [opts.event ?? randomUUID(), action, decision], opts.ai ?? false);
const begin = (c: UserCtx, action: string, ai = false) =>
  one<{ outcome: string; clientEventId: string; resultRefs: unknown[] }>(c, `SELECT app.agent_action_commit_begin($1) AS v`, [action], ai);
const finish = (c: UserCtx, action: string, outcome: string, refs: unknown[] = [], err: string | null = null) =>
  one<string>(c, `SELECT app.agent_action_commit_finish($1, $2, $3::jsonb, $4) AS v`, [action, outcome, JSON.stringify(refs), err]);
const stateOf = async (action: string): Promise<string> =>
  (await t.asAdmin((q) => q<{ s: string }>('SELECT state AS s FROM agent_pending_actions WHERE id = $1', [action])))[0]!.s;

/** An action already awaiting the user (owner of A by default). */
async function awaiting(c: UserCtx = ctx(A, 'owner'), opts: { perm?: string; pin?: boolean } = {}): Promise<Proposal & { thread: string }> {
  const thread = await openThread(c);
  const p = await propose(c, thread, opts);
  await publish(c, p.action);
  return { ...p, thread };
}

/** Test only: moves an action's proposal and expiry into the past (triggers off for this statement). */
const backdate = (action: string, hours: number) =>
  t.asAdmin(async (q) => {
    await q('SET LOCAL session_replication_role = replica');
    await q(`UPDATE agent_pending_actions SET proposed_at = now() - make_interval(hours => $2), expires_at = now() - make_interval(hours => $2) + interval '24 hours' WHERE id = $1`, [action, hours]);
  });

beforeAll(async () => {
  t = await createTestDb();
  A = await seedCompany(t, 'Agent Atelier A');
  B = await seedCompany(t, 'Agent Atelier B');
  W = await seedCompany(t, 'Agent sans mur IA', { acceptAiData: false });
  await switchOn(A);
  await switchOn(B);
  await switchOn(W);
  const holders = await t.asAdmin((q) => q<{ role: string; has: boolean }>(
    `SELECT r.template_key AS role, (r.is_owner OR EXISTS (SELECT 1 FROM role_permissions rp WHERE rp.company_id = r.company_id AND rp.role_id = r.id AND rp.permission_code = $2)) AS has
       FROM company_roles r WHERE r.company_id = $1 AND r.template_key IS NOT NULL`, [A.companyId, PERM]));
  seller = holders.find((h) => h.has && h.role !== 'owner' && h.role in A.userIds)!.role as Role;
  outsider = holders.find((h) => !h.has && h.role in A.userIds)!.role as Role;
}, 400_000);

afterAll(async () => {
  await t?.db.close();
});

describe('gates', () => {
  it('the switch is off by default on a new company and every agent function refuses then', async () => {
    const fresh = await seedCompany(t, 'Agent hors service');
    const off = await t.asAdmin((q) => q<{ on: boolean }>('SELECT agent_actions AS on FROM companies WHERE id = $1', [fresh.companyId]));
    expect(off[0]!.on).toBe(false);
    await expect(openThread(ctx(fresh, 'owner'))).rejects.toThrow('ai_disabled');
    await expect(one(ctx(fresh, 'owner'), 'SELECT app.agent_threads_list(10) AS v')).rejects.toThrow('ai_disabled');
    await switchOn(fresh, true, false);
    await expect(openThread(ctx(fresh, 'owner'))).rejects.toThrow('text_chat_off');
  });

  it('the AI data wall closed: refused (ai_data_not_accepted), reads included', async () => {
    await expect(openThread(ctx(W, 'owner'))).rejects.toThrow('ai_data_not_accepted');
    await expect(one(ctx(W, 'owner'), 'SELECT app.agent_action_get($1) AS v', [randomUUID()])).rejects.toThrow('ai_data_not_accepted');
  });

  it('a switch turned off after a proposal: deciding it is refused too', async () => {
    const p = await awaiting();
    await switchOn(A, false);
    try {
      await expect(decide(ctx(A, 'owner'), p.action, 'approve')).rejects.toThrow('ai_disabled');
    } finally {
      await switchOn(A);
    }
    expect(await stateOf(p.action)).toBe('awaiting_user_approval');
  });

  it('a connector device is refused everywhere', async () => {
    const dev = await t.asAdmin((q) => q<{ id: string }>(
      `INSERT INTO enrolled_devices (company_id, label, user_id, enrolled_by, kind) VALUES ($1, 'Claude — x', $2, $2, 'connector') RETURNING id::text AS id`,
      [A.companyId, A.userIds.owner]));
    const c = { ...ctx(A, 'owner'), deviceId: dev[0]!.id };
    await expect(openThread(c, false)).rejects.toThrow('forbidden_role');
  });
});

describe('isolation: two companies, two users of one company', () => {
  it('app_user has no privilege on the four tables (definer functions only)', async () => {
    const rows = await t.asAdmin((q) => q<{ t: string; any: boolean }>(
      `SELECT x AS t, has_table_privilege('app_user', ('public.' || x)::regclass, 'SELECT,INSERT,UPDATE,DELETE') AS any
         FROM unnest(ARRAY['agent_threads', 'agent_steps', 'agent_pending_actions', 'agent_training_traces']) x ORDER BY 1`));
    expect(rows.every((r) => !r.any)).toBe(true);
    await expect(as(ctx(A, 'owner'), (q) => q('SELECT * FROM agent_threads'))).rejects.toThrow(/permission denied/);
  });

  it("another user of the same company never sees the thread, its steps or a proposal outside their right", async () => {
    const owner = ctx(A, 'owner');
    const p = await awaiting(owner);
    await appendStep(owner, p.thread);
    const mine = await one<{ steps: unknown[]; actions: unknown[] } | null>(owner, 'SELECT app.agent_thread_get($1) AS v', [p.thread]);
    expect(mine!.steps.length).toBeGreaterThan(0);
    expect(mine!.actions).toHaveLength(1);
    for (const role of [seller, outsider]) {
      expect(await one(ctx(A, role), 'SELECT app.agent_thread_get($1) AS v', [p.thread])).toBeNull();
      const list = await one<{ id: string }[]>(ctx(A, role), 'SELECT app.agent_threads_list(50) AS v');
      expect(list.map((x) => x.id)).not.toContain(p.thread);
      await expect(appendStep(ctx(A, role), p.thread)).rejects.toThrow('not_found');
      await expect(propose(ctx(A, role), p.thread)).rejects.toThrow('not_found');
    }
    // the outsider (no sales.manage) cannot even see the action; the seller (holds it) sees it without its thread id
    expect(await one(ctx(A, outsider), 'SELECT app.agent_action_get($1) AS v', [p.action])).toBeNull();
    const seen = await one<{ threadId: string | null; canDecide: boolean }>(ctx(A, seller), 'SELECT app.agent_action_get($1) AS v', [p.action]);
    expect(seen).toMatchObject({ threadId: null, canDecide: true });
    await expect(decide(ctx(A, outsider), p.action, 'approve')).rejects.toThrow('not_found');
    await expect(decide(ctx(A, outsider), p.action, 'reject')).rejects.toThrow('not_found');
  });

  it('company B sees nothing of A and cannot decide, commit, publish or mark it', async () => {
    const p = await awaiting();
    const b = ctx(B, 'owner');
    expect(await one(b, 'SELECT app.agent_thread_get($1) AS v', [p.thread])).toBeNull();
    expect(await one(b, 'SELECT app.agent_action_get($1) AS v', [p.action])).toBeNull();
    await expect(decide(b, p.action, 'approve')).rejects.toThrow('not_found');
    await expect(begin(b, p.action)).rejects.toThrow('not_found');
    await expect(publish(b, p.action)).rejects.toThrow('not_found');
    await expect(one(b, `SELECT app.agent_action_mark_stale($1, NULL) AS v`, [p.action], true)).rejects.toThrow('not_found');
    await expect(appendStep(b, p.thread)).rejects.toThrow('not_found');
    expect(await stateOf(p.action)).toBe('awaiting_user_approval');
  });
});

describe('the loop writes (allowed under app.ai_channel)', () => {
  it('open / append / propose replay on their clientEventId; ordinals follow; a step stores no free text', async () => {
    const owner = ctx(A, 'owner');
    const ev = randomUUID();
    const t1 = await one<string>(owner, `SELECT app.agent_thread_open_once($1, 'document', NULL)::text AS v`, [ev], true);
    expect(await one<string>(owner, `SELECT app.agent_thread_open_once($1, 'document', NULL)::text AS v`, [ev], true)).toBe(t1);
    await expect(one(owner, `SELECT app.agent_thread_open_once($1, 'treasury_forecast', NULL)::text AS v`, [ev], true)).rejects.toThrow('invalid_event');
    await appendStep(owner, t1, 'route');
    await appendStep(owner, t1, 'model');
    const orderId = randomUUID();
    const p = await propose(owner, t1, { orderId });
    expect((await propose(owner, t1, { event: p.event, orderId })).action).toBe(p.action);
    await expect(propose(owner, t1, { event: p.event })).rejects.toThrow('invalid_event');
    const g = await one<{ steps: { ordinal: number; kind: string }[]; runState: string }>(owner, 'SELECT app.agent_thread_get($1) AS v', [t1]);
    expect(g.steps.map((s) => [s.ordinal, s.kind])).toEqual([[1, 'route'], [2, 'model']]);
    expect(g.runState).toBe('tool_read');
    // a sentence as outcome, a name as a ref type, an approval step from the loop: refused
    await expect(one(owner, `SELECT app.agent_step_append_once($1, $2, 'model', NULL, NULL, 'Le client Ahmed doit 1200', '[]', NULL, NULL, NULL, NULL, NULL, NULL, NULL)::text AS v`, [randomUUID(), t1], true)).rejects.toThrow('invalid_input');
    await expect(one(owner, `SELECT app.agent_step_append_once($1, $2, 'model', NULL, NULL, 'ok', '[{"type":"invoice","id":"x","name":"Ahmed"}]', NULL, NULL, NULL, NULL, NULL, NULL, NULL)::text AS v`, [randomUUID(), t1], true)).rejects.toThrow('invalid_input');
    await expect(appendStep(owner, t1, 'approval')).rejects.toThrow('invalid_input');
    const cols = await t.asAdmin((q) => q<{ c: string; ty: string }>(
      `SELECT column_name AS c, data_type AS ty FROM information_schema.columns WHERE table_schema = 'public' AND table_name = 'agent_steps' ORDER BY 1`));
    // every text column is a CHECKed code (no prompt / answer / document column exists)
    expect(cols.filter((c) => c.ty === 'text').map((c) => c.c).sort()).toEqual(['args_sha256', 'endpoint', 'kind', 'model', 'outcome', 'provider', 'tool']);
  });

  it('a proposal: the proposer must hold the permission, never payroll, at most 8 open per thread', async () => {
    const owner = ctx(A, 'owner');
    const th = await openThread(ctx(A, outsider));
    await expect(propose(ctx(A, outsider), th)).rejects.toThrow('forbidden_role');
    const t2 = await openThread(owner);
    // the pay / HR wall (app._agent_pay_hr), for the permission and for every op, before anything else
    for (const perm of ['payroll.post', 'payroll.view', 'wages.edit', 'wages.view', 'employees.edit', 'employees.view', 'attendance.approve', 'attendance.draft', 'timesheets.approve', 'timesheets.log']) {
      await expect(propose(owner, t2, { perm }), perm).rejects.toThrow('forbidden_role');
    }
    for (const op of ['payroll.run_post', 'payroll_transfer', 'employees.set_wage', 'employees.save', 'workers.save', 'payslips.generate', 'pay_runs.post',
      'salary_advances.give', 'attendance.day_correct', 'timesheets.validate', 'company.set_payroll_enabled', 'inbox.release_from_rh']) {
      await expect(propose(owner, t2, { ops: ['invoices.create_from_order', op] }), op).rejects.toThrow('forbidden_role');
    }
    // the reviewer's case: employees.set_wage under wages.edit
    await expect(propose(owner, t2, { perm: 'wages.edit', ops: ['employees.set_wage'] })).rejects.toThrow('forbidden_role');
    await expect(propose(owner, t2, { perm: 'no.such_code' })).rejects.toThrow('invalid_input');
    for (let i = 0; i < 8; i++) await propose(owner, t2);
    await expect(propose(owner, t2)).rejects.toThrow('too_many');
  });
});

describe('the approval state machine', () => {
  const ALL = ['draft_proposal', 'awaiting_user_approval', 'approved', 'committing', 'executed', 'rejected', 'expired', 'stale', 'failed'];
  const LEGAL = new Set([
    'draft_proposal>awaiting_user_approval', 'draft_proposal>expired', 'draft_proposal>stale',
    'awaiting_user_approval>approved', 'awaiting_user_approval>rejected', 'awaiting_user_approval>expired', 'awaiting_user_approval>stale',
    'approved>committing', 'approved>expired', 'approved>stale',
    'committing>executed', 'committing>failed', 'committing>stale', 'committing>approved',
  ]);
  const TERMINAL = new Set(['executed', 'rejected', 'expired', 'stale', 'failed']);

  it('the database accepts exactly the legal moves, whoever writes; a terminal row never changes', async () => {
    const owner = ctx(A, 'owner');
    const th = await openThread(owner);
    const p = await propose(owner, th);
    const decider = A.userIds.owner;
    const results: string[] = [];
    for (const from of ALL) {
      for (const to of ALL) {
        if (from === to) continue;
        const outcome = await t.asAdmin(async (q) => {
          await q('SAVEPOINT s');
          // put the row in `from` with the trigger off, then try the move with it on
          await q('SET LOCAL session_replication_role = replica');
          await q(`UPDATE agent_pending_actions SET state = $2, decided_by = $3, decided_at = now(), finished_at = now(), error_code = 'x' WHERE id = $1`, [p.action, from, decider]);
          await q('SET LOCAL session_replication_role = origin');
          try {
            await q('UPDATE agent_pending_actions SET state = $2 WHERE id = $1', [p.action, to]);
            await q('ROLLBACK TO SAVEPOINT s');
            return 'ok';
          } catch (err) {
            await q('ROLLBACK TO SAVEPOINT s');
            return /immutable_row|invalid_transition/.exec(String((err as Error).message))?.[0] ?? String(err);
          }
        });
        results.push(`${from}>${to}:${outcome}`);
      }
    }
    const want = ALL.flatMap((from) => ALL.filter((to) => to !== from).map((to) =>
      `${from}>${to}:${LEGAL.has(`${from}>${to}`) ? 'ok' : TERMINAL.has(from) ? 'immutable_row' : 'invalid_transition'}`));
    expect(results).toEqual(want);
    expect(await stateOf(p.action)).toBe('draft_proposal');
  });

  it('a new row starts as draft_proposal; the proposal fields never change, a terminal note neither', async () => {
    const owner = ctx(A, 'owner');
    const th = await openThread(owner);
    const p = await propose(owner, th);
    await expect(t.asAdmin((q) => q(`UPDATE agent_pending_actions SET input = '{"orderId":"other"}' WHERE id = $1`, [p.action]))).rejects.toThrow('immutable_row');
    await expect(t.asAdmin((q) => q(`UPDATE agent_pending_actions SET client_event_id = gen_random_uuid() WHERE id = $1`, [p.action]))).rejects.toThrow('immutable_row');
    await expect(t.asAdmin((q) => q(`UPDATE agent_pending_actions SET expires_at = expires_at - interval '1 hour' WHERE id = $1`, [p.action]))).rejects.toThrow('immutable_row');
    await expect(t.asAdmin((q) => q(
      `INSERT INTO agent_pending_actions (company_id, thread_id, tool, input, preview, ops, client_event_id, state, needs_pin, required_permission, proposed_by, decided_by, decided_at)
       VALUES ($1, $2, 'x', '{}', '{}', ARRAY['x.y'], gen_random_uuid(), 'approved', false, 'sales.manage', $3, $3, now())`, [A.companyId, th, A.userIds.owner]))).rejects.toThrow('invalid_transition');
    await publish(owner, p.action);
    await decide(owner, p.action, 'reject');
    await expect(t.asAdmin((q) => q(`UPDATE agent_pending_actions SET decision_note = 'changed' WHERE id = $1`, [p.action]))).rejects.toThrow('immutable_row');
  });

  it('a draft cannot be decided; publish is idempotent', async () => {
    const owner = ctx(A, 'owner');
    const th = await openThread(owner);
    const p = await propose(owner, th);
    await expect(decide(owner, p.action, 'approve')).rejects.toThrow('invalid_transition');
    expect(await publish(owner, p.action)).toBe('awaiting_user_approval');
    expect(await publish(owner, p.action)).toBe('awaiting_user_approval');
  });
});

describe('decide', () => {
  it('refused under app.ai_channel (a model path never approves, nor rejects)', async () => {
    const p = await awaiting();
    await expect(decide(ctx(A, 'owner'), p.action, 'approve', { ai: true })).rejects.toThrow('forbidden_role');
    await expect(decide(ctx(A, 'owner'), p.action, 'reject', { ai: true })).rejects.toThrow('forbidden_role');
    await expect(begin(ctx(A, 'owner'), p.action, true)).rejects.toThrow('forbidden_role');
    expect(await stateOf(p.action)).toBe('awaiting_user_approval');
  });

  it("the thread's user without the action's permission may reject but not approve; a holder may approve", async () => {
    // a proposal made by the owner, then the owner loses nothing: test the outsider path on a seller-made proposal
    const s = ctx(A, seller);
    const p = await awaiting(s);
    // the seller's right removed after proposing: approve refused, reject (own thread) allowed
    const roleId = A.roleIds[seller];
    await t.asAdmin((q) => q('DELETE FROM role_permissions WHERE company_id = $1 AND role_id = $2 AND permission_code = $3', [A.companyId, roleId, PERM]));
    try {
      await expect(decide(s, p.action, 'approve')).rejects.toThrow('forbidden_role');
      // another holder (the owner) may approve it
      expect(await decide(ctx(A, 'owner'), p.action, 'approve')).toBe('approved');
    } finally {
      await t.asAdmin((q) => q('INSERT INTO role_permissions (company_id, role_id, permission_code) VALUES ($1, $2, $3) ON CONFLICT DO NOTHING', [A.companyId, roleId, PERM]));
    }
    const p2 = await awaiting(s);
    await t.asAdmin((q) => q('DELETE FROM role_permissions WHERE company_id = $1 AND role_id = $2 AND permission_code = $3', [A.companyId, roleId, PERM]));
    try {
      expect(await decide(s, p2.action, 'reject')).toBe('rejected');
    } finally {
      await t.asAdmin((q) => q('INSERT INTO role_permissions (company_id, role_id, permission_code) VALUES ($1, $2, $3) ON CONFLICT DO NOTHING', [A.companyId, roleId, PERM]));
    }
  });

  it('decided twice: the same event replays the answer, another event -> already_decided', async () => {
    const p = await awaiting();
    const ev = randomUUID();
    expect(await decide(ctx(A, 'owner'), p.action, 'approve', { event: ev })).toBe('approved');
    expect(await decide(ctx(A, 'owner'), p.action, 'approve', { event: ev })).toBe('approved');
    await expect(decide(ctx(A, 'owner'), p.action, 'reject')).rejects.toThrow('already_decided');
    await expect(decide(ctx(A, 'owner'), p.action, 'approve')).rejects.toThrow('already_decided');
    await expect(one(ctx(A, 'owner'), `SELECT app.agent_action_decide_once($1, $2, 'reject', 'ok') AS v`, [ev, p.action])).rejects.toThrow('invalid_event');
    // an approval step and an audit row naming the person who decided
    const audit = await t.asAdmin((q) => q<{ u: string; s: string; input: unknown }>(
      `SELECT user_id::text AS u, new_row ->> 'state' AS s, new_row -> 'input' AS input FROM audit_log
        WHERE table_name = 'agent_pending_actions' AND row_id = $1 AND action = 'update' ORDER BY id`, [p.action]));
    expect(audit.at(-1)).toMatchObject({ u: A.userIds.owner, s: 'approved' });
    expect(JSON.stringify(audit.at(-1)!.input)).not.toContain('orderId');
  });

  it('expired: refused (deadline_passed) until the sweep marks it, then already_decided; the sweep needs no company', async () => {
    const p = await awaiting();
    await backdate(p.action, 25);
    await expect(decide(ctx(A, 'owner'), p.action, 'approve')).rejects.toThrow('deadline_passed');
    const viewed = await one<{ expired: boolean; canDecide: boolean }>(ctx(A, 'owner'), 'SELECT app.agent_action_get($1) AS v', [p.action]);
    expect(viewed).toMatchObject({ expired: true, canDecide: false });
    const fresh = await awaiting();
    const n = await t.asAdmin((q) => q<{ n: number }>('SELECT app.agent_actions_expire(1000) AS n'));
    expect(n[0]!.n).toBeGreaterThanOrEqual(1);
    expect(await stateOf(p.action)).toBe('expired');
    expect(await stateOf(fresh.action)).toBe('awaiting_user_approval');
    await expect(decide(ctx(A, 'owner'), p.action, 'approve')).rejects.toThrow('already_decided');
    // an approved action not committed in time expires too; app_user cannot run the sweep
    const q2 = await awaiting();
    await decide(ctx(A, 'owner'), q2.action, 'approve');
    await backdate(q2.action, 30);
    await expect(begin(ctx(A, 'owner'), q2.action)).rejects.toThrow('deadline_passed');
    await t.asAdmin((q) => q('SELECT app.agent_actions_expire(1000)'));
    expect(await stateOf(q2.action)).toBe('expired');
    await expect(as(ctx(A, 'owner'), (q) => q('SELECT app.agent_actions_expire(10)'))).rejects.toThrow(/permission denied/);
  });

  it('needs_pin: the approval goes through the PIN gate (pin_required without a fresh PIN session)', async () => {
    const p = await awaiting(ctx(A, 'owner'), { pin: true });
    const noPin = { ...ctx(A, 'owner'), pinSessionHash: '' };
    await expect(decide(noPin, p.action, 'approve')).rejects.toThrow('pin_required');
    // a rejection needs no PIN
    expect(await decide(noPin, p.action, 'reject')).toBe('rejected');
  });
});

describe('commit exactly once', () => {
  it('begin -> run with the stored clientEventId; finish executed; begin again -> done, finish again -> same answer', async () => {
    const p = await awaiting();
    const owner = ctx(A, 'owner');
    await decide(owner, p.action, 'approve');
    const stored = (await t.asAdmin((q) => q<{ e: string }>('SELECT client_event_id::text AS e FROM agent_pending_actions WHERE id = $1', [p.action])))[0]!.e;
    // a version-8 UUID (RFC 9562) derived from the proposal's own event: a valid clientEventId for the registry ops
    expect(stored).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-8[0-9a-f]{3}-a[0-9a-f]{3}-[0-9a-f]{12}$/);
    const b1 = await begin(owner, p.action);
    expect(b1).toMatchObject({ outcome: 'run', clientEventId: stored });
    // a second begin while the first runs: busy, nothing to run
    expect((await begin(owner, p.action)).outcome).toBe('busy');
    const refs = [{ type: 'invoice', id: randomUUID() }];
    expect(await finish(owner, p.action, 'executed', refs)).toBe('executed');
    const b2 = await begin(owner, p.action);
    expect(b2).toMatchObject({ outcome: 'done', clientEventId: stored, resultRefs: refs });
    expect(await finish(owner, p.action, 'executed', refs)).toBe('executed');
    await expect(finish(owner, p.action, 'executed', [{ type: 'invoice', id: randomUUID() }])).rejects.toThrow('already_decided');
    await expect(finish(owner, p.action, 'failed', [], 'boom')).rejects.toThrow('already_decided');
    const attempts = await t.asAdmin((q) => q<{ n: number }>('SELECT commit_attempts AS n FROM agent_pending_actions WHERE id = $1', [p.action]));
    expect(attempts[0]!.n).toBe(1);
  });

  it('a run left committing for more than 2 minutes is resumed with the SAME clientEventId', async () => {
    const p = await awaiting();
    const owner = ctx(A, 'owner');
    await decide(owner, p.action, 'approve');
    const b1 = await begin(owner, p.action);
    await t.asAdmin((q) => q(`UPDATE agent_pending_actions SET commit_started_at = now() - interval '3 minutes' WHERE id = $1`, [p.action]));
    const b2 = await begin(owner, p.action);
    expect(b2).toMatchObject({ outcome: 'run', clientEventId: b1.clientEventId });
  });

  it('only the person who approved commits; not before approval; retry goes back to approved; failed and stale are final', async () => {
    const owner = ctx(A, 'owner');
    const p = await awaiting();
    await expect(begin(owner, p.action)).rejects.toThrow('invalid_transition');
    await decide(owner, p.action, 'approve');
    await expect(begin(ctx(A, seller), p.action)).rejects.toThrow('forbidden_role');
    await begin(owner, p.action);
    await expect(finish(ctx(A, seller), p.action, 'executed')).rejects.toThrow('forbidden_role');
    await expect(finish(owner, p.action, 'retry')).rejects.toThrow('invalid_input');
    // result refs are shape-checked as step refs are: exactly {type, id}, a uuid id, a short code type
    for (const bad of [[{ type: 'invoice' }], [{ type: 'invoice', id: 'x' }], [{ type: 'Facture Alami', id: randomUUID() }],
      [{ type: 'invoice', id: randomUUID(), label: 'F-2026-001' }], ['invoice']]) {
      await expect(finish(owner, p.action, 'executed', bad as never[]), JSON.stringify(bad)).rejects.toThrow('invalid_input');
    }
    await expect(one(owner, `SELECT app.agent_action_commit_finish($1, 'executed', '{"type":"invoice"}'::jsonb, NULL) AS v`, [p.action])).rejects.toThrow('invalid_input');
    expect(await finish(owner, p.action, 'retry', [], 'pin_required')).toBe('approved');
    expect((await begin(owner, p.action)).outcome).toBe('run');
    expect(await finish(owner, p.action, 'failed', [], 'insufficient_stock')).toBe('failed');
    await expect(begin(owner, p.action)).rejects.toThrow('already_decided');

    const s = await awaiting();
    await decide(owner, s.action, 'approve');
    await begin(owner, s.action);
    await expect(one(owner, `SELECT app.agent_action_mark_stale($1, NULL) AS v`, [s.action])).rejects.toThrow('invalid_transition');
    expect(await finish(owner, s.action, 'stale', [], 'stale_proposal')).toBe('stale');
    await expect(begin(owner, s.action)).rejects.toThrow('already_decided');
  });

  it('stale marking (the caller reports changed data) before approval or after it, then nothing moves', async () => {
    const owner = ctx(A, 'owner');
    const p = await awaiting();
    expect(await one<string>(owner, `SELECT app.agent_action_mark_stale($1, 'stale_proposal') AS v`, [p.action], true)).toBe('stale');
    expect(await one<string>(owner, `SELECT app.agent_action_mark_stale($1, NULL) AS v`, [p.action], true)).toBe('stale');
    await expect(decide(owner, p.action, 'approve')).rejects.toThrow('already_decided');
    const q2 = await awaiting();
    await decide(owner, q2.action, 'approve');
    expect(await one<string>(owner, `SELECT app.agent_action_mark_stale($1, NULL) AS v`, [q2.action])).toBe('stale');
    await expect(begin(owner, q2.action)).rejects.toThrow('already_decided');
  });
});

describe('training capture (built switched off)', () => {
  const clean = { stepKinds: ['route', 'tool_read', 'proposal'], tools: ['invoices.list'], outcomes: ['ok'], argsFingerprints: [sha('x')], tokens: [1200], ms: [340] };
  const capture = (trace: object, ai = true) =>
    one<boolean>(ctx(A, 'owner'), `SELECT app.agent_training_capture('accounting_clerk', 'approved', $1::jsonb) AS v`, [JSON.stringify(trace)], ai);
  const count = async () => (await t.asAdmin((q) => q<{ n: number }>('SELECT count(*)::int AS n FROM agent_training_traces')))[0]!.n;

  it('writes nothing today, even with the platform switch on: no ai_training text exists or can be published', async () => {
    expect(await capture(clean)).toBe(false);
    await t.asAdmin((q) => q(`UPDATE app.agent_platform_settings SET enabled = true WHERE key = 'training_capture'`));
    try {
      expect(await capture(clean)).toBe(false);
      expect(await capture(clean, false)).toBe(false);
    } finally {
      await t.asAdmin((q) => q(`UPDATE app.agent_platform_settings SET enabled = false WHERE key = 'training_capture'`));
    }
    expect(await count()).toBe(0);
    const ok = await t.asAdmin((q) => q<{ v: boolean }>('SELECT app._terms_ai_training_ok($1) AS v', [A.companyId]));
    expect(ok[0]!.v).toBe(false);
    await expect(t.asAdmin((q) => q(`SELECT app.admin_publish_terms('ai_training', 1, 'owner', true, '{}'::jsonb, '{}'::jsonb)`))).rejects.toThrow();
  });

  it('the sanitizer keeps structure only: names, ids, amounts and free text are refused', async () => {
    const check = async (v: unknown) =>
      (await t.asAdmin((q) => q<{ v: boolean }>('SELECT app._agent_training_clean($1::jsonb) AS v', [JSON.stringify(v)])))[0]!.v;
    expect(await check(clean)).toBe(true);
    expect(await check({ tools: ['Ahmed Benali'] })).toBe(false);
    expect(await check({ tools: [randomUUID()] })).toBe(false);
    expect(await check({ editedFields: ['ice_001234567000089'] })).toBe(false);
    expect(await check({ prompt: ['ok'] })).toBe(false);
    expect(await check({ tokens: ['12'] })).toBe(false);
    // even a direct insert of an unsanitized row is refused by the table
    await expect(t.asAdmin((q) => q(
      `INSERT INTO agent_training_traces (company_id, agent, outcome, trace) VALUES ($1, 'document', 'approved', '{"tools":["Facture de M. Alami"]}')`, [A.companyId]))).rejects.toThrow();
  });
});

describe('grants', () => {
  it('app_user executes the public functions only; helpers and the sweep are private; all owned by app_owner, definer', async () => {
    const rows = await t.asAdmin((q) => q<{ name: string; exec: boolean; owner: string; definer: boolean }>(
      `SELECT p.proname AS name, has_function_privilege('app_user', p.oid, 'EXECUTE') AS exec, pg_get_userbyid(p.proowner) AS owner, p.prosecdef AS definer
         FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
        WHERE n.nspname = 'app' AND (p.proname LIKE 'agent\\_%' OR p.proname LIKE '\\_agent\\_%' OR p.proname = '_terms_ai_training_ok')
        ORDER BY 1`));
    const exec = rows.filter((r) => r.exec).map((r) => r.name);
    expect(exec).toEqual(['agent_action_commit_begin', 'agent_action_commit_finish', 'agent_action_decide_once', 'agent_action_get',
      'agent_action_mark_stale', 'agent_action_propose_once', 'agent_action_publish', 'agent_step_append_once', 'agent_thread_get',
      'agent_thread_open_once', 'agent_threads_list', 'agent_training_capture']);
    expect(rows.every((r) => r.owner === 'app_owner')).toBe(true);
    expect(rows.filter((r) => r.name.startsWith('agent_')).every((r) => r.definer)).toBe(true);
    const settings = await t.asAdmin((q) => q<{ any: boolean }>(`SELECT has_table_privilege('app_user', 'app.agent_platform_settings', 'SELECT,INSERT,UPDATE,DELETE') AS any`));
    expect(settings[0]!.any).toBe(false);
  });
});
