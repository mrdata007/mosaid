// 1535 (package B2): the agent state through the API.
//   - api/src/agent/types.ts: assertNoTenantFields (P1, invariant 1) and the turn budgets
//   - the registry: 4 public agent.* ops, 8 internal ones (never public), writes are one app.* call, strict outputs
//   - a full loop through the executor: open / step / propose / publish on the AI channel, decide refused there
//     (403 forbidden_role), decided by the person over HTTP, commit begin / finish exactly once, the thread read
//   - the company switch off -> 409 ai_disabled; another user of the company -> null / not in their list
import { randomUUID } from 'node:crypto';
import { agentActionPropose, AGENT_INTERNAL_OPS, AGENT_OPS, ALL_OPS, z } from '@erp/contract';
import type { FastifyInstance } from 'fastify';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { seedCompany, type SeededCompany } from '../../db/src/seed.js';
import { createTestDb, type TestDb } from '../../db/src/testing.js';
import { AGENT_BUDGETS, assertNoTenantFields, tenantFields, type Preview } from '../src/agent/types.js';
import type { DbPool } from '../src/db.js';
import { runOp, type ExecDeps } from '../src/executor.js';
import { INTERNAL_REGISTRY, REGISTRY } from '../src/registry/index.js';
import { buildServer } from '../src/server.js';
import { isRead } from './read-ops.js';
import { bearer, fakeSessions, poolFor, testConfig } from './helpers.js';

describe('assertNoTenantFields', () => {
  it('accepts a logical tool input', () => {
    const ok = z.strictObject({
      orderId: z.uuid(),
      lines: z.array(z.strictObject({ itemId: z.uuid(), qty: z.number() })).optional(),
      note: z.string().nullable().default(null),
    });
    expect(() => assertNoTenantFields(ok, 'sales.invoice_remaining')).not.toThrow();
    expect(tenantFields(ok)).toEqual([]);
  });

  it.each([
    ['company_id', z.object({ company_id: z.uuid() })],
    ['companyId', z.object({ companyId: z.uuid() })],
    ['user_id', z.object({ user_id: z.uuid() })],
    ['userId', z.object({ userId: z.uuid().optional() })],
    ['tenant', z.object({ tenant: z.string() })],
    ['tenantId', z.object({ tenantId: z.string().nullable() })],
    ['role', z.object({ role: z.enum(['owner', 'admin']) })],
    ['Company-ID', z.object({ 'Company-ID': z.string() })],
  ])('refuses %s', (key, schema) => {
    expect(() => assertNoTenantFields(schema as z.ZodType, 'x')).toThrow(/tenant_field_in_tool_schema/);
  });

  it('finds the field deep inside arrays, unions, records, defaults and pipes', () => {
    const deep = z.object({
      lines: z.array(z.object({ meta: z.object({ userId: z.uuid() }) })),
      target: z.union([z.object({ a: z.string() }), z.object({ companyId: z.uuid() })]),
      extra: z.record(z.string(), z.object({ role: z.string() })),
      opt: z.object({ tenant_id: z.string() }).optional().default({ tenant_id: 'x' }),
      piped: z.string().transform((s) => s.length).pipe(z.number()),
      lazy: z.lazy(() => z.object({ user_id: z.uuid() })),
    });
    expect(tenantFields(deep).sort()).toEqual(['extra.*.role', 'lazy.user_id', 'lines[].meta.userId', 'opt.tenant_id', 'target.companyId']);
  });

  it('every agent op input itself is tenant-free (the session is the only authority)', () => {
    for (const op of [...AGENT_OPS, ...AGENT_INTERNAL_OPS]) expect(tenantFields(op.input), op.name).toEqual([]);
  });

  it('turn budgets of section 5', () => {
    expect(AGENT_BUDGETS).toMatchObject({ maxToolCalls: 8, maxModelCalls: 4, modelCallTimeoutMs: 25_000, turnTimeoutMs: 60_000, maxActionsPerPlan: 8 });
    expect(Object.isFrozen(AGENT_BUDGETS)).toBe(true);
  });
});

describe('registry', () => {
  it('public: the 4 agent ops; internal: the 8 loop ops, never public; the reads are listed as reads', () => {
    const pub = [...REGISTRY.keys()].filter((k) => k.startsWith('agent.')).sort();
    expect(pub).toEqual(['agent.action_decide', 'agent.action_get', 'agent.thread_get', 'agent.threads_list']);
    const internal = [...INTERNAL_REGISTRY.keys()].filter((k) => k.startsWith('agent.')).sort();
    expect(internal).toEqual(AGENT_INTERNAL_OPS.map((o) => o.name).sort());
    for (const o of AGENT_INTERNAL_OPS) expect(ALL_OPS.map((x) => x.name)).not.toContain(o.name);
    expect(pub.filter(isRead)).toEqual(['agent.action_get', 'agent.thread_get', 'agent.threads_list']);
    expect(internal.filter(isRead)).toEqual([]);
    for (const name of [...pub, ...internal]) {
      const e = REGISTRY.get(name) ?? INTERNAL_REGISTRY.get(name)!;
      expect(e.sql, name).toMatch(/^\s*select\s+app\.agent_[a-z_]+\(/i);
      expect(e.op.stepUp, name).toBe(false);
    }
  });

  it('a proposal preview is strict: amounts in integer centimes, no unknown key', () => {
    const preview: Preview = {
      title: 'Facturer le reste de la commande', summary: ['2 lignes'], diff: [], needsPin: false, reversible: true,
      amounts: [{ label: 'Total TTC', centimes: 120000, currency: 'MAD' }],
      records: [{ type: 'invoice', id: null, label: 'Nouvelle facture', route: '/ventes/factures', change: 'create' }],
    };
    const base = { clientEventId: randomUUID(), threadId: randomUUID(), tool: 'sales.invoice_remaining', input: {}, ops: ['invoices.create'], requiredPermission: 'sales.manage', needsPin: false };
    expect(agentActionPropose.input.safeParse({ ...base, preview }).success).toBe(true);
    expect(agentActionPropose.input.safeParse({ ...base, preview: { ...preview, amounts: [{ label: 'x', centimes: 12.5, currency: 'MAD' }] } }).success).toBe(false);
    expect(agentActionPropose.input.safeParse({ ...base, preview: { ...preview, prompt: 'hello' } }).success).toBe(false);
    expect(agentActionPropose.input.safeParse({ ...base, preview, companyId: randomUUID() }).success).toBe(false);
  });
});

describe('the loop through the executor', () => {
  let t: TestDb;
  let A: SeededCompany;
  let pool: DbPool;
  let web: ExecDeps;
  let ai: ExecDeps;
  let app: FastifyInstance;

  const run = async <T>(deps: ExecDeps, name: string, token: string, input: unknown): Promise<T> => {
    const e = REGISTRY.get(name) ?? INTERNAL_REGISTRY.get(name)!;
    return (await runOp(deps, e, token, e.op.input.parse(input))) as T;
  };
  const http = async (name: string, token: string, payload: object) => {
    const res = await app.inject({ method: 'POST', url: `/v1/op/${name}`, headers: bearer(token), payload });
    return { status: res.statusCode, body: res.json() as { data?: unknown; code?: string } };
  };
  const preview: Preview = {
    title: 'Facturer le reste', summary: ['1 ligne'], diff: [{ field: 'status', label: 'Statut', before: 'Confirmée', after: 'Facturée' }],
    amounts: [{ label: 'Total TTC', centimes: 120000, currency: 'MAD' }], records: [], needsPin: false, reversible: false,
  };
  const switchOn = (on: boolean) =>
    t.asAdmin((q) => q(`UPDATE companies SET agent_actions = $2, text_chat = true, text_chat_notice = '2026-11-28' WHERE id = $1`, [A.companyId, on]));

  beforeAll(async () => {
    t = await createTestDb();
    A = await seedCompany(t, 'Agent API (test)');
    await switchOn(true);
    pool = poolFor(t, 2);
    const sessions = fakeSessions({
      owner: { userId: A.userIds.owner, companyId: A.companyId, deviceId: A.deviceId, pinVerifiedAt: new Date() },
      ventes: { userId: A.userIds.ventes, companyId: A.companyId, deviceId: A.deviceId, pinVerifiedAt: new Date() },
    });
    web = { pool, sessions, now: () => new Date() };
    ai = { ...web, aiChannel: true };
    app = buildServer({ db: pool, config: testConfig(), sessions });
    await app.ready();
  }, 300_000);

  afterAll(async () => {
    await app?.close();
    await pool?.end();
    await t?.db.close();
  });

  it('propose on the AI channel, decide refused there, decided by the person, committed once', async () => {
    const thread = await run<{ id: string }>(ai, 'agent._thread_open', 'owner', { clientEventId: randomUUID(), title: 'Facturation' });
    const step = await run<{ id: string }>(ai, 'agent._step_append', 'owner', {
      clientEventId: randomUUID(), threadId: thread.id, kind: 'tool_read', tool: 'orders.get', argsSha256: 'a'.repeat(64), outcome: 'ok',
      recordRefs: [{ type: 'sales_order', id: randomUUID() }], tokensIn: 900, tokensOut: 40, ms: 210, model: 'gemini-4-hydrogen', provider: 'google', runState: 'proposing',
    });
    const action = await run<{ id: string }>(ai, 'agent._action_propose', 'owner', {
      clientEventId: randomUUID(), threadId: thread.id, stepId: step.id, tool: 'sales.invoice_remaining', input: { orderId: randomUUID() },
      preview, ops: ['invoices.create_from_order'], requiredPermission: 'sales.manage', needsPin: false,
    });
    expect(await run(ai, 'agent._action_publish', 'owner', { id: action.id })).toEqual({ state: 'awaiting_user_approval' });

    // a model path never decides (invariant 3)
    await expect(run(ai, 'agent.action_decide', 'owner', { clientEventId: randomUUID(), id: action.id, decision: 'approve' })).rejects.toThrow('forbidden_role');
    await expect(run(ai, 'agent._commit_begin', 'owner', { id: action.id })).rejects.toThrow('forbidden_role');

    // the other user of the company: no thread, but sees the action (holds sales.manage) without its thread
    expect(await http('agent.thread_get', 'ventes', { id: thread.id })).toEqual({ status: 200, body: { data: null } });
    expect(((await http('agent.threads_list', 'ventes', {})).body.data as unknown[]).length).toBe(0);
    expect((await http('agent.action_get', 'ventes', { id: action.id })).body.data).toMatchObject({ threadId: null, state: 'awaiting_user_approval' });

    const ev = randomUUID();
    expect(await http('agent.action_decide', 'owner', { clientEventId: ev, id: action.id, decision: 'approve' })).toEqual({ status: 200, body: { data: { state: 'approved' } } });
    expect(await http('agent.action_decide', 'owner', { clientEventId: ev, id: action.id, decision: 'approve' })).toEqual({ status: 200, body: { data: { state: 'approved' } } });
    expect(await http('agent.action_decide', 'owner', { clientEventId: randomUUID(), id: action.id, decision: 'reject' })).toEqual({ status: 409, body: { code: 'already_decided' } });

    const b1 = await run<{ outcome: string; clientEventId: string }>(web, 'agent._commit_begin', 'owner', { id: action.id });
    expect(b1.outcome).toBe('run');
    const refs = [{ type: 'invoice', id: randomUUID() }];
    expect(await run(web, 'agent._commit_finish', 'owner', { id: action.id, outcome: 'executed', resultRefs: refs })).toEqual({ state: 'executed' });
    expect(await run(web, 'agent._commit_begin', 'owner', { id: action.id })).toMatchObject({ outcome: 'done', clientEventId: b1.clientEventId, resultRefs: refs });

    const got = (await http('agent.thread_get', 'owner', { id: thread.id })).body.data as { steps: { kind: string }[]; actions: { state: string; preview: unknown }[]; runState: string };
    expect(got.steps.map((s) => s.kind)).toEqual(['tool_read', 'approval', 'commit']);
    expect(got.actions).toMatchObject([{ state: 'executed', preview }]);
    expect(got.runState).toBe('proposing');
    expect(await run(ai, 'agent._training_capture', 'owner', { agent: 'accounting_clerk', outcome: 'approved', trace: { tools: ['orders.get'] } })).toEqual({ captured: false });
  });

  it('switch off: 409 ai_disabled on every agent op', async () => {
    await switchOn(false);
    try {
      expect(await http('agent.threads_list', 'owner', {})).toEqual({ status: 409, body: { code: 'ai_disabled' } });
      expect(await http('agent.action_decide', 'owner', { clientEventId: randomUUID(), id: randomUUID(), decision: 'approve' })).toEqual({ status: 409, body: { code: 'ai_disabled' } });
    } finally {
      await switchOn(true);
    }
  });

  it('a tenant field in the input is refused by the strict op schema', async () => {
    const r = await http('agent.action_decide', 'owner', { clientEventId: randomUUID(), id: randomUUID(), decision: 'approve', companyId: randomUUID() });
    expect(r.status).toBe(400);
  });
});
