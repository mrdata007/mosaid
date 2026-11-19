// The model behind the Marchés AI, seen as one small interface. Tests use a fake (no network); the
// server gets null unless a real client is wired in main.ts. A real client calls the provider and
// COSTS MONEY: it is never built in tests, and a paid run needs Ali's OK (plan-sector-ai.md).
//
// What a request may carry is fixed here: a system text, a cacheable text (the sector pack: same for
// every company), a per-call text (this company's examples / facts), the user's instruction, and
// PDFs. No tool, no web access: the model can only answer text.

export interface ModelDocument {
  /** Only PDFs are sent (the begin function checks the Drive file type). */
  mime: 'application/pdf';
  data: Buffer;
  title: string;
}

export interface ModelRequest {
  model: string;
  system: string;
  /** Same for every company (sector pack): sent with cache_control. */
  cacheable: string;
  /** This company's part (examples of corrections, or the facts of the advice). May be ''. */
  perCall: string;
  instruction: string;
  documents: ModelDocument[];
  maxOutputTokens: number;
}

export interface ModelUsage {
  inputTokens: number;
  outputTokens: number;
  cacheWriteTokens: number;
  cacheReadTokens: number;
}

export interface ModelAnswer {
  text: string;
  /** 'end_turn' | 'max_tokens' | 'refusal' | ...: as the provider says it. */
  stopReason: string;
  /** The model that answered (a provider fallback may change it). */
  model: string;
  usage: ModelUsage;
}

/** A failed call that may still have been billed (tokens known), or not (all zero). */
export class ModelCallError extends Error {
  constructor(
    readonly code: 'model_error' | 'model_timeout' | 'model_refused',
    readonly usage: ModelUsage = { inputTokens: 0, outputTokens: 0, cacheWriteTokens: 0, cacheReadTokens: 0 },
  ) {
    super(code);
  }
}

export interface ModelClient {
  complete(req: ModelRequest, signal: AbortSignal): Promise<ModelAnswer>;
}

export const NO_USAGE: ModelUsage = { inputTokens: 0, outputTokens: 0, cacheWriteTokens: 0, cacheReadTokens: 0 };
