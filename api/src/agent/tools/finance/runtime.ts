import { isPayrollOp, isPlanReadOp, z, type OpDef, type OpOutput } from '@erp/contract';
import { isAiChannel } from '../../../ai/channel.js';
import type { BatchTx } from '../../../executor.js';
import { fingerprint } from '../../../mcp/audit.js';
import { pinOp } from '../../../mcp/run.js';
import { REGISTRY } from '../../../registry/index.js';
import { deriveOpEventId, type CommitContext, type ToolContext } from '../../types.js';
import { ToolStop, type ReadOp } from '../erp/shared.js';

export interface FinanceRuntime {
  read<T>(ctx: ToolContext, work: (tx: Pick<BatchTx, 'run'>) => Promise<T>): Promise<T>;
}

// The runtime owns the authenticated read-only session. An op name in an
// argument, a copied entry or an internal registry entry cannot select a read.
export function reader(tx: Pick<BatchTx, 'run'>, ops: readonly string[], signal: AbortSignal): ReadOp {
  return async <T extends OpDef>(op: T, input: z.input<T['input']>): Promise<OpOutput<T>> => {
    signal.throwIfAborted();
    const entry = REGISTRY.get(op.name);
    if (!entry || entry.op !== op || !ops.includes(op.name) || !isPlanReadOp(op.name)
        || isPayrollOp(op.name) || pinOp(op.name, entry) || op.name.startsWith('agent.')) {
      throw new ToolStop('op_not_allowed');
    }
    const result = await tx.run(entry, op.input.parse(input));
    signal.throwIfAborted();
    return op.output.parse(result) as OpOutput<T>;
  };
}

/** The commit route binds this approval to the current user and transaction. */
export function approval(ctx: CommitContext, tool: string, input: unknown, clientEventId: string) {
  ctx.signal.throwIfAborted();
  const binding = ctx.approved;
  if (ctx.aiChannel !== false || isAiChannel() || !binding || binding.tool !== tool ||
      !z.uuid().safeParse(binding.actionId).success || !z.uuid().safeParse(clientEventId).success ||
      binding.clientEventId !== clientEventId || binding.eventIdFor(0) !== deriveOpEventId(clientEventId, 0) ||
      fingerprint(tool, binding.stored.logicalInput) !== fingerprint(tool, input)) {
    throw new ToolStop('approval_required');
  }
  return binding;
}
