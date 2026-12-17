import { AiCreditStatus } from '@erp/contract';
import type { FastifyReply } from 'fastify';
import { runOp, type ExecDeps } from '../executor.js';
import { REGISTRY } from '../registry/index.js';

export async function creditStatus(exec: ExecDeps, token: string): Promise<AiCreditStatus> {
  const result = await runOp(exec, REGISTRY.get('ai.credits_status')!, token, {});
  return AiCreditStatus.parse(result);
}

export function exhausted(reply: FastifyReply, status: Pick<AiCreditStatus, 'upgradeOptions' | 'topupPacks'>) {
  return reply.header('cache-control', 'no-store').code(402).send({
    code: 'AI_CREDITS_EXHAUSTED', upgrade_options: status.upgradeOptions, topup_packs: status.topupPacks,
  });
}
