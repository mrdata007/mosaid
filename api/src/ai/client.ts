// The model behind the Marchés AI, seen as one small interface. Tests use a fake (no network); the
// server gets null unless a real client is wired in main.ts. A real client calls the provider and
// COSTS MONEY: it is never built in tests, and a paid run needs Ali's OK (plan-sector-ai.md).
//
// What a request may carry is fixed here: a system text, a cacheable text (the sector pack: same for
// every company), a per-call text (this company's examples / facts), the user's instruction, and
// PDFs. No tool, no web access: the model can only answer text.

/** What a request may carry as a document: PDFs (Marchés, inbox) and page photos (inbox). */
export type ModelDocumentMime = 'application/pdf' | 'image/jpeg' | 'image/png';
export const MODEL_DOCUMENT_MIMES: readonly ModelDocumentMime[] = ['application/pdf', 'image/jpeg', 'image/png'];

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
   * Optional JSON schema the answer must follow (structured output): Claude output_config.format,
   * Gemini response_format. The caller still validates the answer (the model may be cut short).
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
 * Models whose price the database knows (app._ai_price, 0140 restated by 0189). A switch may only name
 * one of these: a call to any other model could not be counted. The provider is read from the name.
 */
export const PRICED_MODELS = ['claude-haiku-5-5', 'claude-sonnet-5-5', 'claude-opus-5-5', 'gemini-4-neon'] as const;
export type Provider = 'anthropic' | 'gemini';
export function providerOf(model: string): Provider | null {
  if (!(PRICED_MODELS as readonly string[]).includes(model)) return null;
  return model.startsWith('gemini-') ? 'gemini' : 'anthropic';
}

/**
 * Gemini thinking tokens are billed as output and may come on top of max_output_tokens (Google's docs do
 * not say the cap includes them). Every worst case for a Gemini model counts output at this many times
 * the cap (same factor as app._ai_worst_case in 0189).
 */
export const GEMINI_OUTPUT_FACTOR = 3;

/**
 * A call that timed out (or died) without telling its tokens may still be billed: count it at a
 * cautious estimate (input ~ text + PDF bytes / 3, output = the cap), never at zero (QA fix).
 */
export function estimateUsage(req: { model?: string; system: string; cacheable: string; perCall: string; instruction: string; documents: { data: Buffer }[]; maxOutputTokens: number }): ModelUsage {
  const text = req.system.length + req.cacheable.length + req.perCall.length + req.instruction.length;
  const bytes = req.documents.reduce((n, d) => n + d.data.length, 0);
  const factor = req.model !== undefined && providerOf(req.model) === 'gemini' ? GEMINI_OUTPUT_FACTOR : 1;
  return { inputTokens: Math.min(1_000_000, Math.ceil(text / 3 + bytes / 3)), outputTokens: req.maxOutputTokens * factor, cacheWriteTokens: 0, cacheReadTokens: 0 };
}

/** One client per provider; a model whose provider has no key here fails before any call (not billed). */
export function routedModelClient(byProvider: Partial<Record<Provider, ModelClient>>): ModelClient {
  return {
    async complete(req, signal) {
      const p = providerOf(req.model);
      const c = p ? byProvider[p] : undefined;
      if (!c) throw new ModelCallError('model_error', NO_USAGE);
      return c.complete(req, signal);
    },
  };
}
