// The two existing single-shot clients wrapped UNCHANGED for the router: Claude (ai/anthropic.ts) and
// the Gemini Interactions reader (ai/gemini.ts). Their requests are fixed (Claude effort medium, Gemini
// thinking high, no tool): a route asking for anything else is answered 'unsupported' before any call,
// so nothing is billed and nothing behaves differently from today.
//
// Every call runs inside aiChannel here too (not only in the router), so the wrapped client keeps the
// payroll / RH wall whoever calls the adapter (the evaluation harness calls adapters directly).
import { aiChannel } from '../../channel.js';
import { ModelCallError, type ModelClient, type ModelDocument, type ModelUsage } from '../../client.js';
import { AdapterError, NO_CHAT_USAGE, type ChatAdapter, type ChatAnswer, type ChatDocument, type ChatRequest, type ChatUsage, type ProviderName, type RouteOptions } from '../types.js';

// Compile-time: the router's document shape and the clients' are the same, both ways.
type Same<A, B> = [A] extends [B] ? ([B] extends [A] ? true : false) : false;
const documentShapesMatch: Same<ChatDocument, ModelDocument> = true;
void documentShapesMatch;

const fromModelUsage = (u: ModelUsage): ChatUsage => ({
  inputTokens: u.inputTokens + u.cacheReadTokens + u.cacheWriteTokens,
  outputTokens: u.outputTokens,
  cachedTokens: u.cacheReadTokens,
  cacheWriteTokens: u.cacheWriteTokens,
});

/** What the wrapped client does on its own and cannot change. */
interface Fixed {
  reasoningEffort?: RouteOptions['reasoningEffort'];
  thinkingLevel?: RouteOptions['thinkingLevel'];
  defaultMaxOutputTokens: number;
}

/** One user turn with text only: the shape the single-shot clients understand. */
function instructionOf(req: ChatRequest): string | null {
  if (req.messages.length !== 1 || req.messages[0]!.role !== 'user') return null;
  const parts = req.messages[0]!.parts;
  if (parts.some((p) => p.kind !== 'text')) return null;
  return parts.map((p) => (p.kind === 'text' ? p.text : '')).join('\n\n');
}

export function modelClientAdapter(provider: Extract<ProviderName, 'anthropic' | 'google_interactions'>, client: ModelClient, fixed: Fixed): ChatAdapter {
  return {
    provider,
    tiers: ['standard'],
    complete: aiChannel(async (model: string, options: RouteOptions, req: ChatRequest, signal: AbortSignal): Promise<ChatAnswer> => {
      const instruction = instructionOf(req);
      const unsupported =
        instruction === null ||
        (req.tools ?? []).length > 0 ||
        (options.tier !== undefined && options.tier !== 'standard') ||
        (options.reasoningEffort !== undefined && options.reasoningEffort !== fixed.reasoningEffort) ||
        (options.thinkingLevel !== undefined && options.thinkingLevel !== fixed.thinkingLevel);
      if (unsupported) throw new AdapterError('unsupported', NO_CHAT_USAGE);
      try {
        const a = await client.complete(
          {
            model,
            system: req.system,
            cacheable: req.cacheable,
            perCall: '',
            instruction,
            documents: req.documents ?? [],
            maxOutputTokens: req.maxOutputTokens ?? options.maxOutputTokens ?? fixed.defaultMaxOutputTokens,
            ...(req.jsonSchema ? { jsonSchema: req.jsonSchema } : {}),
          },
          signal,
        );
        return { text: a.text, toolCalls: [], stopReason: a.stopReason, model: a.model, usage: fromModelUsage(a.usage) };
      } catch (e) {
        if (e instanceof ModelCallError) throw new AdapterError(e.code, fromModelUsage(e.usage));
        throw new AdapterError(signal.aborted ? 'model_timeout' : 'model_error');
      }
    }),
  };
}

/** Claude as today (ai/anthropic.ts: effort medium, structured output, cached sector pack). */
export const anthropicAdapter = (client: ModelClient): ChatAdapter => modelClientAdapter('anthropic', client, { reasoningEffort: 'medium', defaultMaxOutputTokens: 4_000 });

/** The inbox reader's Gemini as today (ai/gemini.ts: Interactions API, thinking high, store false). */
export const googleInteractionsAdapter = (client: ModelClient): ChatAdapter =>
  modelClientAdapter('google_interactions', client, { thinkingLevel: 'high', defaultMaxOutputTokens: 16_000 });
