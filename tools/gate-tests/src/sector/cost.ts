import { EST_OUTPUT_TOKENS_PER_DOC, MAX_OUTPUT_TOKENS, pageTokens, priceOf } from '../doc/cost.js';

/** Token counts of one call, as the API reports them. */
export interface Usage {
  /** Input tokens not cached (the pages, the per-call text). */
  input: number;
  /** cache_creation_input_tokens: billed at 1.25 x the input price. */
  cacheWrite: number;
  /** cache_read_input_tokens: billed at 0.1 x the input price. */
  cacheRead: number;
  output: number;
}

export const CACHE_WRITE_FACTOR = 1.25;
export const CACHE_READ_FACTOR = 0.1;

export const totalInput = (u: Usage): number => u.input + u.cacheWrite + u.cacheRead;

/** USD for one call, counting cache writes and reads. The long-prompt tier follows total input. */
export function usageCostUSD(model: string, u: Usage): number {
  const p = priceOf(model);
  const rate = p.long !== undefined && totalInput(u) > p.long.over ? p.long : p;
  return (u.input * rate.in + u.cacheWrite * rate.in * CACHE_WRITE_FACTOR + u.cacheRead * rate.in * CACHE_READ_FACTOR + u.output * rate.out) / 1_000_000;
}

/** Text tokens of the real prompt, characters / 3 rounded up (conservative for French and Arabic). */
export const promptTokens = (chars: number): number => Math.ceil(chars / 3);

export interface UnitEstimate {
  /** Page tokens + prompt tokens. */
  inputTokens: number;
  pageTokens: number;
  promptTokens: number;
  outputTokens: number;
}

export function estimateUnit(pages: { width: number; height: number }[], prompt: number): UnitEstimate {
  const pt = pages.reduce((s, p) => s + pageTokens(p.width, p.height), 0);
  return { inputTokens: pt + prompt, pageTokens: pt, promptTokens: prompt, outputTokens: EST_OUTPUT_TOKENS_PER_DOC };
}

/** Estimate for one call: pages uncached, the prompt written to the cache. */
export const estimateCallUSD = (model: string, e: UnitEstimate): number =>
  usageCostUSD(model, { input: e.pageTokens, cacheWrite: e.promptTokens, cacheRead: 0, output: e.outputTokens });

/** Worst case before a call: the whole input at cache-write price, full output cap. Used by --max-usd. */
export const worstCaseUSD = (model: string, e: UnitEstimate): number =>
  usageCostUSD(model, { input: 0, cacheWrite: e.inputTokens, cacheRead: 0, output: MAX_OUTPUT_TOKENS });
