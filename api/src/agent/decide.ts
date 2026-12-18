import {
  AgentPreview, agentActionDecide, agentActionGet, agentCommitBegin, agentCommitFinish,
  isPayrollOp, isPlanReadOp, mePermissions, z, type OpDef, type OpOutput,
} from '@erp/contract';
import { isAiChannel } from '../ai/channel.js';
import { ApiError } from '../errors.js';
import { runBatch, stepUpFresh, UndoLine, type BatchTx, type ExecDeps } from '../executor.js';
import { INTERNAL_REGISTRY, REGISTRY } from '../registry/index.js';
import { deriveOpEventId, opsNeedPin, type RecordRef, type ToolDef } from './types.js';

const storedInput = z.strictObject({
  logicalInput: z.record(z.string(), z.unknown()),
  sourceDigest: z.string().regex(/^[0-9a-f]{64}$/),
  lang: z.enum(['fr', 'ar']),
});
const control = new Set([
  REGISTRY.get(agentActionDecide.name)!, REGISTRY.get(agentActionGet.name)!, REGISTRY.get(mePermissions.name)!,
  INTERNAL_REGISTRY.get(agentCommitBegin.name)!, INTERNAL_REGISTRY.get(agentCommitFinish.name)!,
]);
const payOrHr = /^(?:(?:payroll|payslips?|pay_runs?|pay|salary_advances|salar(?:y|ies)|wages?|employees?|workers?|attendance|timesheets?|cnss)[._]|company\.set_payroll_enabled$|inbox\.release_from_rh$)/;

// Never delegate the approval operations themselves to a tool. The delegated
// transaction shares the approver's connection, permission checks and savepoint.
function toolTransaction(tx: BatchTx, ops: readonly string[], eventIdFor: (index: number) => string, signal: AbortSignal): BatchTx {
  let index = 0;
  return {
    session: tx.session,
    attempt: tx.attempt,
    planTier: tx.planTier,
    async run(entry, input) {
      signal.throwIfAborted();
      const name = entry.op.name;
      if (REGISTRY.get(name) !== entry || !ops.includes(name) || name.startsWith('agent.') || isPayrollOp(name) || payOrHr.test(name)) {
        throw new ApiError(403, 'forbidden_role');
      }
      if (!isPlanReadOp(name)) {
        if (!/^\s*SELECT\s+app\.[a-z0-9_]+_once\(/i.test(entry.sql)
          || (input as { clientEventId?: unknown } | null)?.clientEventId !== eventIdFor(index)) {
          throw new ApiError(400, 'invalid_event');
        }
        index++;
      }
      return tx.run(entry, input);
    },
  };
}

export async function decideAction(
  exec: ExecDeps, token: string, tools: ReadonlyMap<string, ToolDef<any>>, id: string,
  decision: 'approve' | 'reject', clientEventId: string, signal: AbortSignal,
): Promise<{state: string; resultRefs: readonly RecordRef[]}> {
  if (exec.aiChannel || isAiChannel()) throw new ApiError(403, 'forbidden_role');
  signal.throwIfAborted();
  const input = { id, decision, clientEventId };
  const allowed = new Set(control);
  return runBatch(exec, token, agentActionDecide, input, async tx => {
    async function run<T extends OpDef>(op: T, body: z.input<T['input']>): Promise<OpOutput<T>> {
      signal.throwIfAborted();
      const entry = REGISTRY.get(op.name) ?? INTERNAL_REGISTRY.get(op.name);
      if (!entry || entry.op !== op || !control.has(entry)) throw new Error('agent_control_op');
      return await tx.run(entry, body) as OpOutput<T>;
    }

    const { state } = await run(agentActionDecide, input);
    if (decision === 'reject') return { state, resultRefs: [] };

    // The decision event can replay after the user's rights or PIN have changed.
    const action = await run(agentActionGet, { id });
    if (!action) throw new ApiError(404, 'not_found');
    if (!(await run(mePermissions, {})).includes(action.requiredPermission)) throw new ApiError(403, 'forbidden_role');
    if (action.needsPin && !stepUpFresh(tx.session, exec.now())) throw new ApiError(401, 'pin_required');
    if (state === 'stale' || state === 'failed' || state === 'expired') return { state, resultRefs: [] };
    const begin = await run(agentCommitBegin, { id });
    if (begin.outcome === 'done') return { state: 'executed', resultRefs: begin.resultRefs };
    if (begin.outcome === 'busy') return { state: 'committing', resultRefs: [] };

    const finish = async (outcome: 'stale' | 'executed' | 'failed', resultRefs: readonly RecordRef[] = [], errorCode?: string) => {
      const result = await run(agentCommitFinish, { id, outcome, resultRefs: [...resultRefs], errorCode });
      return { state: result.state, resultRefs };
    };
    const tool = tools.get(begin.tool);
    const preview = AgentPreview.safeParse(action.preview);
    const stored = storedInput.safeParse(begin.input);
    if (action.expired || Date.parse(action.expiresAt) <= exec.now().getTime()) throw new ApiError(409, 'deadline_passed');
    if (!tool || tool.kind !== 'write' || tool.name !== begin.tool || action.tool !== begin.tool
      || begin.id !== action.id || tool.requiredPermission !== action.requiredPermission
      || tool.needsPin !== action.needsPin || opsNeedPin(tool.ops) !== action.needsPin
      || tool.ops.length !== begin.ops.length || tool.ops.some((name, i) => name !== begin.ops[i])
      || !stored.success || !preview.success || preview.data.needsPin !== action.needsPin) return finish('stale');
    const logical = tool.input.safeParse(stored.data.logicalInput);
    if (!logical.success) return finish('stale');
    for (const name of tool.ops) {
      const entry = REGISTRY.get(name);
      if (!entry || name.startsWith('agent.') || isPayrollOp(name) || payOrHr.test(name)) return finish('stale');
      allowed.add(entry);
    }

    const eventIdFor = (index: number) => deriveOpEventId(begin.clientEventId, index);
    const approved = {
      actionId: begin.id, tool: tool.name, clientEventId: begin.clientEventId, stored: stored.data,
      preview: preview.data, eventIdFor, tx: toolTransaction(tx, tool.ops, eventIdFor, signal),
    };
    const attempt = await tx.attempt(async () => {
      try {
        // B2 hides the private thread from a different authorized approver.
        return await tool.commit({
          approved, token, aiChannel: false, threadId: action.threadId ?? '', lang: approved.stored.lang, signal, now: exec.now,
        }, logical.data, begin.clientEventId);
      } catch (error) {
        if (error instanceof Error && 'code' in error && error.code === 'stale_proposal') throw new UndoLine('stale_proposal');
        throw error;
      }
    });
    if (!attempt.ok) {
      if (attempt.code === 'stale_proposal' || (['erp.accept_quote', 'erp.draft_receipt', 'erp.draft_inbox_bill'].includes(tool.name) && attempt.code === 'value_changed')) return finish('stale');
      return finish('failed', [], attempt.code);
    }
    return finish('executed', attempt.value.resultRefs);
  }, { commit: true, requireFullPlan: true, allowEntry: entry => allowed.has(entry) });
}
