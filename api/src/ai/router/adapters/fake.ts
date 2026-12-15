// A scripted adapter for tests and the evaluation harness: no network, no key, no cost.
import { aiChannel } from '../../channel.js';
import { AdapterError, NO_CHAT_USAGE, TIERS, type ChatAdapter, type ChatAnswer, type ChatRequest, type ProviderName, type RouteOptions } from '../types.js';

export interface FakeCall {
  model: string;
  options: RouteOptions;
  req: ChatRequest;
  /** The AI_ENDPOINTS name the router passed (openai_compat routes tested on the fake), when any. */
  endpoint?: string;
}

export type FakeScript = (call: FakeCall) => Omit<ChatAnswer, 'model'> & { model?: string } | AdapterError;

/** Answers with whatever the script returns (an AdapterError is thrown). Records every call. */
export function fakeAdapter(script: FakeScript, provider: ProviderName = 'fake'): ChatAdapter & { calls: FakeCall[] } {
  const calls: FakeCall[] = [];
  return {
    provider,
    tiers: TIERS,
    calls,
    // On the AI channel like every real adapter (the scan treats adapters as model entry points).
    complete: aiChannel(async (model: string, options: RouteOptions, req: ChatRequest, _signal?: AbortSignal, endpoint?: string): Promise<ChatAnswer> => {
      const call: FakeCall = { model, options, req, ...(endpoint !== undefined ? { endpoint } : {}) };
      calls.push(call);
      const out = script(call);
      if (out instanceof AdapterError) throw out;
      return { model, ...out };
    }),
  };
}

/** A plain text answer with fixed token counts. */
export const textAnswer = (text: string, usage = { inputTokens: 100, outputTokens: 20, cachedTokens: 0, cacheWriteTokens: 0 }): Omit<ChatAnswer, 'model'> => ({
  text,
  toolCalls: [],
  stopReason: 'end_turn',
  usage: usage ?? NO_CHAT_USAGE,
});
