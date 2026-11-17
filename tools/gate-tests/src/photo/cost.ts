/** USD per million tokens (claude-api skill price table, cached 2026-11-03). */
export const PRICES: Record<string, { in: number; out: number }> = {
  'claude-opus-5-5': { in: 4, out: 20 },
  'claude-sonnet-5-5': { in: 2, out: 10 },
  'claude-haiku-5-5': { in: 0.1, out: 0.5 },
};

/** Assumed tokens per photo for the estimate (image + catalog prompt in, short JSON out). */
export const EST_INPUT_TOKENS_PER_PHOTO = 2_500;
export const EST_OUTPUT_TOKENS_PER_PHOTO = 400;

function priceOf(model: string): { in: number; out: number } {
  const price = PRICES[model];
  if (price === undefined) {
    throw new Error(`Unknown model "${model}". Known: ${Object.keys(PRICES).join(', ')}`);
  }
  return price;
}

/** Cost in USD for real token counts. Throws on an unknown model. */
export function actualCostUSD(model: string, inTok: number, outTok: number): number {
  const p = priceOf(model);
  return (inTok * p.in + outTok * p.out) / 1_000_000;
}

/** Estimated cost in USD before a run. Throws on an unknown model. */
export function estimateCostUSD(model: string, photoCount: number): number {
  return actualCostUSD(
    model,
    photoCount * EST_INPUT_TOKENS_PER_PHOTO,
    photoCount * EST_OUTPUT_TOKENS_PER_PHOTO,
  );
}

/** "$0.90" style. */
export function formatUSD(usd: number): string {
  return `$${usd.toFixed(2)}`;
}
