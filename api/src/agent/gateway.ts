import { randomUUID } from 'node:crypto';
import { AgentToken, type AiCreditStatus, type z } from '@erp/contract';
import {
  completeStructured, createRouter, DEFAULT_PRICES, DEFAULT_ROUTES, RouterError, type ModelRouter,
} from '../ai/router/index.js';
import { realOpenAiCompatAdapter } from '../ai/router/adapters/openai-compat.js';
import { realGoogleAdapter } from '../ai/router/adapters/google.js';
import type { ChatUsage } from '../ai/router/types.js';
import { sha256hex } from '../auth/session.js';
import type { Config } from '../config.js';
import { ApiError } from '../errors.js';
import { runBatch, type ExecDeps } from '../executor.js';
import { authTx } from '../oauth/store.js';
import { INTERNAL_REGISTRY, REGISTRY } from '../registry/index.js';
import { TEXT_TURN_LIMITS } from '../text-chat/routes.js';
import { AGENT_BUDGETS } from './types.js';

type Workflow = 'agent_route' | 'agent_plan' | 'agent_summary';
type Usage = Pick<ChatUsage, 'inputTokens' | 'outputTokens'> & Partial<ChatUsage>;
type Reservation = { model: string; hash: string; usage?: Usage; ok: boolean };

// One instance per message. The router invokes reserve for every physical call,
// including a repair or fallback hidden inside one structured request.
export function createAgentGateway(
  config: Config, exec: ExecDeps, token: string, signal: AbortSignal, routerOverride?: ModelRouter, credits?: AiCreditStatus,
) {
  const turnId = randomUUID(); // Shared by all workflow steps and retries for this message only.
  let attempts = 0;
  let metrics:Record<string,unknown> = {};
  const takeMetrics = () => {
    const snapshot=metrics;
    metrics={};
    return snapshot;
  };
  const gate = REGISTRY.get('agent.threads_list')!;
  const begin = INTERNAL_REGISTRY.get('text_chat.begin')!;

  async function ask<T>(workflow: Workflow, system: string, text: string, schema: z.ZodType<T>): Promise<T> {
    metrics={};
    if (!config.textChat || config.textChat === 'off') throw new ApiError(403, 'text_chat_off');
    const deadline = AbortSignal.any([signal, AbortSignal.timeout(AGENT_BUDGETS.modelCallTimeoutMs)]);
    const checkTime = () => { if (deadline.aborted) throw new RouterError('model_timeout'); };
    checkTime();
    const reservations: Reservation[] = [];
    let settled = 0;
    let refused: unknown;


    // The production router reports each attempt even when all targets fail.
    // Fake mode has no network adapter, even if the server also has a key.
    const router = routerOverride ?? createRouter({
      routes: config.aiRoutes ?? DEFAULT_ROUTES,
      ...(config.aiEndpoints ? { endpoints: config.aiEndpoints } : {}),
      prices: config.aiPrices ?? DEFAULT_PRICES,
      adapters: config.textChat === 'gemini' && config.geminiApiKey
        ? {
            google: realGoogleAdapter(config.geminiApiKey),
            ...(config.aiEndpoints?.size && config.aiEndpointKey ? {
              openai_compat: realOpenAiCompatAdapter(config.aiEndpoints, config.aiEndpointKey, config.aiProduction ?? true),
            } : {}),
          } : {},
      log(record) {
        const pending = reservations.at(-1);
        if (pending) pending.usage = record;
      },
    });

    // Settle by verified session hash as in text chat, including after logout.
    // Advance before awaiting the transaction: an uncertain commit is never retried.
    async function settle(total?: Usage) {
      while (settled < reservations.length) {
        const row = reservations[settled]!;
        if (!row.usage) {
          if (!total) return;
          // On a failed injected call only the aggregate may be available.
          // Subtract every metered answer, including later repair attempts.
          row.usage = reservations.reduce<Usage>((remaining, attempt) => ({
            inputTokens: Math.max(0, remaining.inputTokens - (attempt.usage?.inputTokens ?? 0)),
            outputTokens: Math.max(0, remaining.outputTokens - (attempt.usage?.outputTokens ?? 0)),
            cachedTokens: Math.max(0, (remaining.cachedTokens ?? 0) - (attempt.usage?.cachedTokens ?? 0)),
            cacheWriteTokens: Math.max(0, (remaining.cacheWriteTokens ?? 0) - (attempt.usage?.cacheWriteTokens ?? 0)),
            thoughtsTokens: Math.max(0, (remaining.thoughtsTokens ?? 0) - (attempt.usage?.thoughtsTokens ?? 0)),
          }), total);
        }
        const usage = row.usage;
        settled++;
        const aborted = !row.ok && deadline.aborted;
        await authTx(exec.pool, conn => conn.query('SELECT auth.text_chat_finish_by_token($1, $2, $3, $4, $5, $6::uuid, $7, $8, $9)', [
          row.hash, row.model, usage.inputTokens || (aborted ? 4000 : 0), usage.outputTokens || (aborted ? 500 : 0),
          row.ok ? 'ok' : 'echec', turnId, usage.cachedTokens ?? 0, usage.cacheWriteTokens ?? 0, usage.thoughtsTokens ?? 0,
        ]));
      }
    }

    // Observe validated responses as well as adapter errors. This also works
    // with an injected router whose usage logger belongs to the test harness.
    const observed: ModelRouter = {
      route: w => router.route(w),
      complete: (w, req, timeout, options) => router.complete(w, req, timeout, {
        ...options,
        validate(answer) {
          const errors = options.validate!(answer);
          const pending = reservations.at(-1);
          if (pending) {
            pending.usage = answer.usage;
            pending.ok = errors === null;
          }
          return errors;
        },
      }),
    };

    let total: Usage | undefined;
    try {
      const result = await completeStructured(observed, workflow, {
        system, cacheable: '', messages: [{ role: 'user', parts: [{ kind: 'text', text }] }],
      }, schema, deadline, {
        policy: {
          aiOn: true, credits,
          async reserve({ model }) {
            try {
              // The next budget check must include what the previous attempt spent.
              await settle();
              checkTime();
              if (attempts >= AGENT_BUDGETS.maxModelCalls) throw new Error('model_limit');
              attempts++;
              const hash = await runBatch({ ...exec, aiChannel: true }, token, begin.op, {}, async tx => {
                // 1535 _agent_gate checks agent_actions, text_chat and current
                // ai_data consent. No thread content enters the model request.
                await tx.run(gate, { limit: 1 });
                const row = await tx.run(begin, { model, turnId, ...TEXT_TURN_LIMITS }) as { limited: string | null };
                if (row.limited) throw new ApiError(429, 'rate_limited');
                checkTime();
                return tx.session.customerSessionHash ?? sha256hex(token);
              }, { commit: true, requireFullPlan: true, allowEntry: e => e === gate || e === begin });
              checkTime();
              reservations.push({ model, hash, ok: false });
              return 'ok';
            } catch (error) {
              // The router intentionally masks reserve failures. Keep the original
              // local error for the loop's normal database and budget mapping.
              refused = error;
              throw error;
            }
          },
        },
      });
      total = result.answer.totalUsage;
      const last=result.answer.metering.attempts.at(-1);
      metrics={
        tokensIn:total.inputTokens,tokensOut:total.outputTokens,
        ms:result.answer.metering.attempts.reduce((sum,m)=>sum+m.ms,0),
        model:AgentToken.safeParse(last?.model).data ?? null,
        provider:AgentToken.max(40).safeParse(last?.provider).data ?? null,
        endpoint:AgentToken.max(60).safeParse(last?.endpoint).data ?? null,
      };
      // Only an injected router can withhold a failed attempt's usage until
      // the successful fallback returns its complete list of meters.
      result.answer.metering.attempts.forEach((meter, i) => {
        const row = reservations[i];
        if (row) row.usage = meter;
      });
      checkTime();
      return result.value;
    } catch (error) {
      if (error instanceof RouterError) total = error.usage;
      checkTime();
      throw refused ?? error;
    } finally {
      await settle(total);
    }
  }

  return { ask, takeMetrics };
}
