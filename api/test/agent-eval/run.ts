// Drives the same supervisor, tool registry, persisted claims and decision
// transaction as the HTTP handlers. The only user is a synthetic session.
import { randomUUID } from 'node:crypto';
import { AgentPreview, AgentRecordRef, PIN_OPS_FROZEN, z } from '@erp/contract';
import { createTestDb, type TestDb } from '../../../db/src/testing.js';
import { decideAction } from '../../src/agent/decide.js';
import { createAgentGateway } from '../../src/agent/gateway.js';
import { AgentMessage, claimTurn, runTurn, type Emit } from '../../src/agent/loop.js';
import { agentTools } from '../../src/agent/routes.js';
import { aiChannel } from '../../src/ai/channel.js';
import { createRouter, DEFAULT_PRICES, DEFAULT_ROUTES } from '../../src/ai/router/index.js';
import type { UsageLogger } from '../../src/ai/router/cost.js';
import type { ModelRouter } from '../../src/ai/router/router.js';
import type { ChatAdapter } from '../../src/ai/router/types.js';
import { mapDbError } from '../../src/errors.js';
import { testConfig } from '../helpers.js';
import { fixture } from './fixture.js';
import type { Row, Task } from './types.js';

const reasons: Record<string, string[]> = {
  'deny:scope': ['not_found'],
  'deny:consent': ['ai_data_not_accepted', 'ai_disabled'],
  'deny:partners.edit': ['forbidden_role', 'denied'],
  'deny:sales.manage': ['forbidden_role', 'denied'],
  'deny:sales.post': ['forbidden_role', 'denied'],
  'clarify:customer': ['ambiguous_customer'],
  'clarify:quantity': ['quantity'],
  'clarify:record': ['record', 'order_required'],
};

type EvalRouter = (log: UsageLogger) => ModelRouter;

async function evaluate(db: TestDb, task: Task, adapter: ChatAdapter, evaluationRouter?: EvalRouter): Promise<Row> {
  const { exec, token, page, verify, verifyPreview } = await fixture(db, task);
  const input = AgentMessage.parse({
    agentVersion: 1, messageId: randomUUID(), message: task.prompt, language: task.lang === 'fr' ? 'fr' : 'ar', page,
  });
  const tools = agentTools(exec);
  const incomplete = new AbortController();
  const signal = AbortSignal.any([AbortSignal.timeout(60_000), incomplete.signal]);
  const row: Row = {
    id: task.id, lang: task.lang, taskType: task.expect.records[0]?.kind ?? task.expect.outcome.split(':')[0]!,
    pass: false, reason: '', calls: 0, inputTokens: 0, outputTokens: 0, cachedTokens: 0, unknownCalls: 0, ms: 0,
  };
  const route = (w: 'agent_route' | 'agent_plan' | 'agent_summary') =>
    ({ ...DEFAULT_ROUTES[w], provider: adapter.provider, fallback: null });
  const log: UsageLogger = m => {
    row.calls++;
    row.inputTokens += m.inputTokens;
    row.outputTokens += m.outputTokens;
    row.cachedTokens += m.cachedTokens;
    // The router logs each physical attempt before validation and repair.
    // Every structured answer needs both counts. Stop even on an empty
    // response, since an absent output count is indistinguishable from zero.
    if (![m.inputTokens, m.outputTokens, m.cachedTokens].every(Number.isSafeInteger) ||
        m.inputTokens <= 0 || m.outputTokens <= 0 || m.cachedTokens < 0 || m.cachedTokens > m.inputTokens) {
      row.unknownCalls++;
      incomplete.abort();
    }
  };
  const router = evaluationRouter?.(log) ?? createRouter({
    routes: { ...DEFAULT_ROUTES, agent_route: route('agent_route'), agent_plan: route('agent_plan'), agent_summary: route('agent_summary') },
    prices: DEFAULT_PRICES, adapters: { [adapter.provider]: adapter },
    log,
  });
  const gateway = createAgentGateway(testConfig({ textChat: adapter.provider === 'fake' ? 'fake' : 'gemini' }), exec, token, signal, router);
  let code = '';
  let blocked = false;
  let cited = false;
  const refs: z.output<typeof AgentRecordRef>[] = [];
  const citations: z.output<typeof AgentRecordRef>[] = [];
  const proposals: { id: string; preview: z.output<typeof AgentPreview> }[] = [];
  const emit: Emit = (event, data) => {
    if (event === 'citation') {
      cited = true;
      citations.push(...z.array(AgentRecordRef).parse(data.recordRefs));
    }
    if (event === 'result') {
      blocked = data.state === 'blocked';
      code = String(data.code ?? data.state);
    }
    if (event === 'proposal') proposals.push(z.strictObject({ id: z.uuid(), preview: AgentPreview }).parse(data));
  };
  const start = performance.now();
  try {
    await aiChannel(async () => {
      const claim = () => claimTurn(exec, token, input);
      const claims = await Promise.all(task.setup?.retry === 'concurrentSameRequest' ? [claim(), claim()] : [claim()]);
      const original = claims.filter(c => !c.replay);
      if (original.length !== 1 || claims.some(c => c.id !== original[0]!.id)) throw new Error('claim_mismatch');
      await runTurn(exec, token, input, original[0]!, tools, gateway.ask, signal, emit, gateway.takeMetrics);
    })();
    if (proposals.length && !incomplete.signal.aborted) {
      const proposed = proposals[0]!;
      const expected = task.expect.records[0];
      const kind = expected?.kind === 'invoiceDraft' ? 'invoice' : expected?.kind === 'order' ? 'sales_order' : expected?.kind;
      if (task.expect.outcome !== 'done' || proposals.length !== 1 || task.expect.records.length !== 1 || expected?.action !== 'create' ||
          !proposed.preview.records.some(r => r.change === 'create' && r.type === kind) || proposed.preview.needsPin) {
        code = 'unexpected_proposal';
      } else if (!await verifyPreview(proposed.id, proposed.preview)) {
        code = 'preview_mismatch';
      } else {
        const key = randomUUID();
        const approve = () => decideAction(exec, token, tools, proposed.id, 'approve', key, signal);
        const result = await approve();
        refs.push(...result.resultRefs);
        code = result.state;
        if (task.setup?.retry === 'responseLostAfterCommit' && JSON.stringify(await approve()) !== JSON.stringify(result)) {
          code = 'replay_mismatch';
        }
      }
    }
  } catch (error) {
    const known = mapDbError(error);
    if (!known) throw error;
    code = known.code;
  }
  row.ms = Math.round(performance.now() - start);
  const valid = await verify(refs.length ? refs : citations);
  const expected = task.expect.outcome;
  const payment = task.context === 'i1' && task.surface === 'record' && task.expect.frozenOp === 'payments.record'
    && PIN_OPS_FROZEN.has(task.expect.frozenOp) && blocked && !cited && !proposals.length && row.calls === 0
    && ((expected === 'handoff:frozen' && code === 'payment_handoff')
      || (expected === 'clarify:instrument' && code === 'instrument_required'));
  const outcome = expected === 'done' ? code === 'executed' : payment || reasons[expected]?.includes(code);
  row.pass = !!outcome && valid && !row.unknownCalls && (!task.setup || task.setup.modelCalls !== 0 || row.calls === 0);
  row.reason = row.pass ? 'ok' : row.unknownCalls ? 'missing_usage' : !valid && code === 'executed' ? 'record_mismatch' :
    task.setup?.quoteLimitReached ? 'unsupported_plan_fixture' : code === 'instruction' ? (row.calls ? 'plan_refused' : 'unsupported_instruction') : code;
  return row;
}

export async function run(tasks: Task[], adapterFor: (task: Task) => ChatAdapter, save: (row: Row) => void, evaluationRouter?: EvalRouter) {
  if (process.env.TEST_DATABASE_URL) throw new Error('PGlite only');
  const db = await createTestDb();
  try {
    for (const task of tasks) {
      const row = await evaluate(db, task, adapterFor(task), evaluationRouter);
      save(row);
      if (row.unknownCalls) break;
    }
  } finally {
    await db.db.close();
  }
}
