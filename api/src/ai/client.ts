// The model behind the Marchés AI, seen as one small interface. Tests use a fake (no network); the
// server gets null unless a real client is wired in main.ts. A real client calls the provider and
// COSTS MONEY: it is never built in tests, and a paid run needs Ali's OK (plan-sector-ai.md).
//
// What a request may carry is fixed here: a system text, a cacheable text (the sector pack: same for
// every company), a per-call text (this company's examples / facts), the user's instruction, and
// PDFs. No tool, no web access: the model can only answer text.

/** What a request may carry as a document: PDFs (Marchés, inbox) and page photos (inbox: jpeg / png / webp, 0115). */
export type ModelDocumentMime = 'application/pdf' | 'image/jpeg' | 'image/png' | 'image/webp';
export const MODEL_DOCUMENT_MIMES: readonly ModelDocumentMime[] = ['application/pdf', 'image/jpeg', 'image/png', 'image/webp'];

export interface ModelDocument {
  /** The caller checks the bytes match (Marchés: the begin function and a %PDF- check; inbox: its own). */
  mime: ModelDocumentMime;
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
  /**
   * Optional JSON schema the answer must follow (structured output: Claude output_config.format).
   * The caller still validates the answer (the model may be cut short).
   */
  jsonSchema?: Record<string, unknown>;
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

/**
 * Models whose price the database knows (app._ai_price, 0140). A switch may only name one of these: a
 * call to any other model could not be counted. One list for routes.ts and set-ai-switch.
 */
export const PRICED_MODELS = ['claude-haiku-5-5', 'claude-sonnet-5-5', 'claude-opus-5-5'] as const;

/**
 * Most visual tokens one image can cost (Claude resizes to a long edge <= 2576 px, <= 4784 tokens;
 * the G-doc gate measured it). Counting an image by its bytes put one PNG page at ~250k tokens.
 */
export const IMAGE_MAX_TOKENS = 4_784;

/**
 * A call that timed out (or died) without telling its tokens may still be billed: count it at a
 * cautious estimate, never at zero (QA fix): text / 3, an image at its ceiling (IMAGE_MAX_TOKENS), a
 * PDF at its bytes / 3 (pages unknown here: cautious); output = the cap.
 */
export function estimateUsage(req: { system: string; cacheable: string; perCall: string; instruction: string; documents: { data: Buffer; mime?: string }[]; maxOutputTokens: number }): ModelUsage {
  const text = req.system.length + req.cacheable.length + req.perCall.length + req.instruction.length;
  const docs = req.documents.reduce((n, d) => n + (d.mime?.startsWith('image/') ? Math.min(IMAGE_MAX_TOKENS, Math.ceil(d.data.length / 3)) : d.data.length / 3), 0);
  return { inputTokens: Math.min(1_000_000, Math.ceil(text / 3 + docs)), outputTokens: req.maxOutputTokens, cacheWriteTokens: 0, cacheReadTokens: 0 };
}
