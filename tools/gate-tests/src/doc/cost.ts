/**
 * Prices and token estimates for G-doc.
 * Prices: USD per million tokens, platform.claude.com/docs/en/about-claude/pricing, read 2026-11-18.
 * Haiku 5.5 has a higher tier for prompts over 100k tokens.
 */
export interface Price {
  in: number;
  out: number;
  /** Optional long-prompt tier: applies to the whole call when input tokens exceed `over`. */
  long?: { over: number; in: number; out: number };
}

export const PRICES: Record<string, Price> = {
  'claude-haiku-5-5': { in: 0.1, out: 0.5, long: { over: 100_000, in: 0.5, out: 2.5 } },
  'claude-sonnet-5-5': { in: 2, out: 10 },
  'claude-opus-5-5': { in: 4, out: 20 },
};

/** Cheapest first; G-doc stops at the first model that passes. */
export const LADDER = ['claude-haiku-5-5', 'claude-sonnet-5-5', 'claude-opus-5-5'] as const;

/** Vision limits for Claude 4.7+ models (high-resolution tier): long edge and visual tokens per image. */
export const MAX_LONG_EDGE = 2576;
export const MAX_VISUAL_TOKENS = 4784;
const PATCH = 28;

/** Assumed text tokens per call (instructions + schema) and output tokens per document, for the estimate. */
export const EST_PROMPT_TOKENS_PER_DOC = 1_000;
export const EST_OUTPUT_TOKENS_PER_DOC = 1_500;

/** Output cap per call; also the worst case used by the budget guard. */
export const MAX_OUTPUT_TOKENS = 8_000;

export function priceOf(model: string): Price {
  const p = PRICES[model];
  if (p === undefined) throw new Error(`Unknown model "${model}". Known: ${Object.keys(PRICES).join(', ')}`);
  return p;
}

/** USD for one call with real token counts. */
export function callCostUSD(model: string, inTok: number, outTok: number): number {
  const p = priceOf(model);
  const rate = p.long !== undefined && inTok > p.long.over ? p.long : p;
  return (inTok * rate.in + outTok * rate.out) / 1_000_000;
}

const tokensFor = (w: number, h: number): number => Math.ceil(w / PATCH) * Math.ceil(h / PATCH);

/**
 * Size an image is sent at: never upscaled, long edge <= 2576 px, <= 4784 visual tokens.
 * Sending at this size means the API does not resize again, so the token count below is what is billed.
 */
export function targetSize(width: number, height: number): { width: number; height: number } {
  let scale = Math.min(1, MAX_LONG_EDGE / Math.max(width, height));
  let w = Math.max(1, Math.floor(width * scale));
  let h = Math.max(1, Math.floor(height * scale));
  while (tokensFor(w, h) > MAX_VISUAL_TOKENS) {
    scale *= Math.min(0.99, Math.sqrt(MAX_VISUAL_TOKENS / tokensFor(w, h)));
    w = Math.max(1, Math.floor(width * scale));
    h = Math.max(1, Math.floor(height * scale));
  }
  return { width: w, height: h };
}

/** Visual tokens for one page after `targetSize`. */
export function pageTokens(width: number, height: number): number {
  const t = targetSize(width, height);
  return tokensFor(t.width, t.height);
}

export interface DocEstimate {
  inputTokens: number;
  outputTokens: number;
}

/** Estimated tokens for one document call (all pages sent + prompt). */
export function estimateDoc(pages: { width: number; height: number }[]): DocEstimate {
  return {
    inputTokens: EST_PROMPT_TOKENS_PER_DOC + pages.reduce((s, p) => s + pageTokens(p.width, p.height), 0),
    outputTokens: EST_OUTPUT_TOKENS_PER_DOC,
  };
}

/** Worst case for one call before it is made: estimated input, full output cap. Used by --max-usd. */
export function worstCaseCallUSD(model: string, est: DocEstimate): number {
  return callCostUSD(model, est.inputTokens, MAX_OUTPUT_TOKENS);
}

export interface ModelEstimate {
  model: string;
  docs: number;
  pages: number;
  inputTokens: number;
  outputTokens: number;
  usd: number;
}

export function estimateModel(model: string, docs: { pages: { width: number; height: number }[] }[]): ModelEstimate {
  let inputTokens = 0;
  let outputTokens = 0;
  let usd = 0;
  let pages = 0;
  for (const d of docs) {
    const e = estimateDoc(d.pages);
    inputTokens += e.inputTokens;
    outputTokens += e.outputTokens;
    usd += callCostUSD(model, e.inputTokens, e.outputTokens);
    pages += d.pages.length;
  }
  return { model, docs: docs.length, pages, inputTokens, outputTokens, usd };
}

export function formatUSD(usd: number): string {
  return `$${usd.toFixed(usd < 1 ? 3 : 2)}`;
}
