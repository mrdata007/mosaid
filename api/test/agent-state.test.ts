// 1535 (package B2): the agent state through the API.
//   - api/src/agent/types.ts: assertNoTenantFields (P1, invariant 1) and the turn budgets
//   - the registry: 4 public agent.* ops, 8 internal ones (never public), writes are one app.* call, strict outputs
//   - a full loop through the executor: open / step / propose / publish on the AI channel, decide refused there
//     (403 forbidden_role), decided by the person over HTTP, commit begin / finish exactly once, the thread read
//   - the company switch off -> 409 ai_disabled; another user of the company -> null / not in their list
import { randomUUID } from 'node:crypto';
import { agentActionPropose, AGENT_INTERNAL_OPS, AGENT_OPS, ALL_OPS, isPayrollOp, z } from '@erp/contract';
import type { FastifyInstance } from 'fastify';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { seedCompany, type SeededCompany } from '../../db/src/seed.js';
import { createTestDb, type TestDb } from '../../db/src/testing.js';
import {
  AGENT_API_OBLIGATIONS,
  AGENT_BUDGETS,
  assertNoTenantFields,
  defineTool,
  deriveOpEventId,
  opsNeedPin,
  tenantFields,
  type Preview,
} from '../src/agent/types.js';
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

describe('deriveOpEventId, defineTool and the API obligations', () => {
  const ev = '0f8e1a2b-3c4d-8e5f-a061-728394a5b6c7';
  const V8 = /^[0-9a-f]{8}-[0-9a-f]{4}-8[0-9a-f]{3}-a[0-9a-f]{3}-[0-9a-f]{12}$/;

  it('deriveOpEventId: pure, deterministic, a valid v8 UUID, different per index and per action', () => {
    const a0 = deriveOpEventId(ev, 0);
    expect(a0).toMatch(V8);
    expect(z.uuid().safeParse(a0).success).toBe(true);
    expect(deriveOpEventId(ev, 0)).toBe(a0);
    expect(deriveOpEventId(ev.toUpperCase(), 0)).toBe(a0);
    // a fixed vector: the derivation never changes silently (a change would re-run committed ops)
    expect(a0).toBe('1bfee998-cd17-895c-afa1-49ed5626a445');
    const all = new Set([0, 1, 2, 3, 19].map((i) => deriveOpEventId(ev, i)));
    expect(all.size).toBe(5);
    expect(deriveOpEventId(randomUUID(), 0)).not.toBe(a0);
    expect(() => deriveOpEventId('not-a-uuid', 0)).toThrow('invalid_event');
    expect(() => deriveOpEventId(ev, -1)).toThrow('invalid_index');
    expect(() => deriveOpEventId(ev, 1.5)).toThrow('invalid_index');
  });

  it('defineTool: needsPin is derived from the ops and cannot be passed; ops must exist; no tenant field', () => {
    const input = z.strictObject({ invoiceId: z.uuid() });
    const base = { name: 'sales.post_invoice', agent: 'accounting_clerk' as const, kind: 'write' as const, input, requiredPermission: 'sales.post',
      propose: async () => ({ preview: {} as Preview }), commit: async () => ({ resultRefs: [] }) };
    // ledger.post_manual asks a PIN (KEEP), invoices.post no longer does (DROP, still on the frozen list: counted)
    expect(defineTool({ ...base, ops: ['ledger.post_manual'] }).needsPin).toBe(true);
    expect(opsNeedPin(['invoices.post'])).toBe(true);
    expect(opsNeedPin(['quotes.create'])).toBe(false);
    expect(defineTool({ ...base, ops: ['quotes.create'] }).needsPin).toBe(false);
    expect(() => defineTool({ ...base, ops: ['quotes.create'], needsPin: false } as never)).toThrow('tool_needs_pin_is_derived');
    expect(() => defineTool({ ...base, ops: ['no.such_op'] })).toThrow('tool_unknown_ops');
    expect(() => defineTool({ ...base, ops: ['agent._commit_begin'] })).toThrow('tool_unknown_ops');
    expect(() => defineTool({ ...base, ops: ['quotes.create'], input: z.strictObject({ companyId: z.uuid() }) })).toThrow(/tenant_field/);
    const read = defineTool({ name: 'invoices.find', agent: 'accounting_clerk', kind: 'read', input, ops: ['invoices.list'] });
    expect(read.kind).toBe('read');
  });

  it('the five API obligations are written down for the next builder', () => {
    expect(AGENT_API_OBLIGATIONS).toHaveLength(5);
    expect(AGENT_API_OBLIGATIONS.join(' ')).toMatch(/never taken from model output[\s\S]*preview is built by server code[\s\S]*own session[\s\S]*deriveOpEventId[\s\S]*\*_once/);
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

  it('no internal agent op is in ALL_OPS or reachable through POST /v1/op/:name (404 unknown_op)', async () => {
    const pub = new Set(ALL_OPS.map((o) => o.name));
    for (const o of AGENT_INTERNAL_OPS) {
      expect(o.name.startsWith('agent._'), o.name).toBe(true);
      expect(pub.has(o.name), o.name).toBe(false);
      expect(REGISTRY.has(o.name), o.name).toBe(false);
      expect(await http(o.name, 'owner', {}), o.name).toEqual({ status: 404, body: { code: 'unknown_op' } });
    }
    expect([...REGISTRY.keys()].filter((k) => k.startsWith('agent._'))).toEqual([]);
  });

  it('pay / HR wall: every op guarded by a pay or HR permission, every payroll op and every such permission is refused', async () => {
    const PAY_HR = /^(payroll|wages|employees|attendance|timesheets)\./;
    const guardCodes = (g: unknown): string[] =>
      typeof g === 'string' ? [] : 'permission' in (g as object) ? [(g as { permission: string }).permission]
        : [...((g as { anyOf?: string[] }).anyOf ?? []), ...((g as { allOf?: string[] }).allOf ?? [])];
    const ops = [...REGISTRY.values(), ...INTERNAL_REGISTRY.values()]
      // a shop-safe read open to production / task roles too (employees.faces) is guarded by anyOf with non-HR codes:
      // only ops whose every code is pay / HR, or any allOf / single code that is, count
      .filter((e) => isPayrollOp(e.op.name) || (() => {
        const g = e.guard as { anyOf?: string[] };
        const codes = guardCodes(e.guard);
        return g && typeof g === 'object' && 'anyOf' in g ? codes.length > 0 && codes.every((c) => PAY_HR.test(c)) : codes.some((c) => PAY_HR.test(c));
      })())
      .map((e) => e.op.name);
    expect(ops).toEqual(expect.arrayContaining(['employees.set_wage', 'employees.save', 'workers.save', 'attendance.day_correct', 'timesheets.validate', 'inbox.release_from_rh']));
    const perms = (await t.asAdmin((q) => q<{ code: string }>(`SELECT code FROM permissions WHERE code ~ '^(payroll|wages|employees|attendance|timesheets)[.]'`))).map((r) => r.code);
    expect(perms).toEqual(expect.arrayContaining(['payroll.post', 'wages.edit', 'employees.edit', 'attendance.approve', 'timesheets.approve']));
    const names = [...ops, ...perms, 'company.set_payroll_enabled', 'payslips.generate', 'pay_runs.post', 'payroll_transfer', 'salary_advances.give'];
    const walled = await t.asAdmin((q) => q<{ n: string; w: boolean }>('SELECT n, app._agent_pay_hr(n) AS w FROM unnest($1::text[]) n', [names]));
    expect(walled.filter((r) => !r.w).map((r) => r.n)).toEqual([]);
    // and ordinary money / sales codes are not caught by it
    const open = await t.asAdmin((q) => q<{ n: string; w: boolean }>('SELECT n, app._agent_pay_hr(n) AS w FROM unnest($1::text[]) n',
      [['payments.record', 'payments.view', 'supplier_payments.record', 'sales.manage', 'invoices.create_from_order', 'expenses.confirm', 'people.list']]));
    expect(open.filter((r) => r.w).map((r) => r.n)).toEqual([]);
    // through the op: employees.set_wage under wages.edit is refused (403 forbidden_role), nothing stored
    const thread = await run<{ id: string }>(ai, 'agent._thread_open', 'owner', { clientEventId: randomUUID() });
    await expect(run(ai, 'agent._action_propose', 'owner', {
      clientEventId: randomUUID(), threadId: thread.id, tool: 'hr.set_wage', input: {}, preview, ops: ['employees.set_wage'], requiredPermission: 'wages.edit', needsPin: true,
    })).rejects.toThrow('forbidden_role');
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
