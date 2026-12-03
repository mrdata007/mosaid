// The real Gemini client (Google Gemini Interactions REST API, plain fetch: no SDK, no new package).
// COSTS MONEY on every call: built only in main.ts when INBOX_READER=gemini and GEMINI_API_KEY is set,
// never in tests (tests pass a fake fetch). Used by the inbox reader only (Gemini 4 Neon, G-doc gate
// 2026-11-20); the Marchés AI stays on Claude (PRICED_MODELS in client.ts lists Claude models only).
//
// The request is fixed: the system text as system_instruction, the pages (images inline, PDFs as
// inline documents), then the instruction; JSON schema answer; thinking level high (as measured).
// `store: false`: Google keeps no copy of the interaction for later retrieval. Fixed host: no
// environment variable can send the key elsewhere. The key goes only in the x-goog-api-key header and
// is never logged or put in an error. No retry (a retried call could be billed twice and counted once).
// Google documents no EU-only processing for this endpoint.
import { MODEL_DOCUMENT_MIMES, ModelCallError, NO_USAGE, type ModelAnswer, type ModelClient, type ModelRequest, type ModelUsage } from './client.js';
import { aiChannel } from './channel.js';

export const GEMINI_URL = 'https://generativelanguage.googleapis.com/v1beta/interactions';

/** The part of fetch used here (tests pass a fake). */
export type GeminiFetch = (
  url: string,
  init: { method: 'POST'; headers: Record<string, string>; body: string; signal: AbortSignal },
) => Promise<{ ok: boolean; status: number; json(): Promise<unknown> }>;

interface InteractionResponse {
  model?: string;
  status?: string;
  steps?: { type?: string; content?: { type?: string; text?: string }[] }[];
  usage?: { total_input_tokens?: number; total_output_tokens?: number; total_thought_tokens?: number };
}

const n = (v: unknown): number => (typeof v === 'number' && Number.isFinite(v) && v > 0 ? Math.ceil(v) : 0);

export function buildGeminiBody(req: ModelRequest): Record<string, unknown> {
  const system = [req.system, req.cacheable, req.perCall].filter((s) => s !== '').join('\n\n');
  const input: Record<string, unknown>[] = req.documents.flatMap((d): Record<string, unknown>[] =>
    d.mime === 'application/pdf'
      ? [{ type: 'document', data: d.data.toString('base64'), mime_type: d.mime }]
      : [
          { type: 'text', text: `Document : ${d.title || 'document'}` },
          { type: 'image', data: d.data.toString('base64'), mime_type: d.mime },
        ],
  );
  input.push({ type: 'text', text: req.instruction });
  return {
    model: req.model,
    store: false,
    ...(system !== '' ? { system_instruction: system } : {}),
    input,
    ...(req.jsonSchema ? { response_format: { type: 'text', mime_type: 'application/json', schema: req.jsonSchema } } : {}),
    // Thinking is billed as output and counted inside max_output_tokens.
    generation_config: { max_output_tokens: req.maxOutputTokens, thinking_level: 'high', thinking_summaries: 'none' },
  };
}

export function geminiModelClient(fetchFn: GeminiFetch, apiKey: string): ModelClient {
  return {
    complete: aiChannel(async (req: ModelRequest, signal: AbortSignal): Promise<ModelAnswer> => {
      // Only the document types the interface allows: refused before any call, nothing billed.
      if (req.documents.some((d) => !MODEL_DOCUMENT_MIMES.includes(d.mime))) throw new ModelCallError('model_error', NO_USAGE);
      let res: Awaited<ReturnType<GeminiFetch>>;
      try {
        res = await fetchFn(GEMINI_URL, {
          method: 'POST',
          headers: { 'x-goog-api-key': apiKey, 'Content-Type': 'application/json', Accept: 'application/json' },
          body: JSON.stringify(buildGeminiBody(req)),
          signal,
        });
      } catch {
        // No answer: a timeout may still be billed (the reader counts it at an estimate); a network
        // error before any answer is not.
        throw new ModelCallError(signal.aborted ? 'model_timeout' : 'model_error', NO_USAGE);
      }
      // An HTTP error (429 quota, 4xx, 5xx) carries no answer and is not billed.
      if (!res.ok) throw new ModelCallError('model_error', NO_USAGE);
      let data: InteractionResponse;
      try {
        data = (await res.json()) as InteractionResponse;
      } catch {
        // The body was cut (timeout while reading) or is not JSON: billed maybe, tokens unknown.
        throw new ModelCallError(signal.aborted ? 'model_timeout' : 'model_error', NO_USAGE);
      }
      const usage: ModelUsage = {
        inputTokens: n(data.usage?.total_input_tokens),
        // Thinking is billed as output: counted with the visible answer.
        outputTokens: n(data.usage?.total_output_tokens) + n(data.usage?.total_thought_tokens),
        cacheWriteTokens: 0,
        cacheReadTokens: 0,
      };
      if (data.status === 'failed') throw new ModelCallError('model_error', usage);
      const text = (data.steps ?? [])
        .filter((s) => s.type === 'model_output')
        .flatMap((s) => s.content ?? [])
        .filter((c) => c.type === 'text' && typeof c.text === 'string')
        .map((c) => c.text!)
        .join('');
      return {
        text,
        // 'incomplete' = the output cap was reached: the answer is cut.
        stopReason: data.status === 'incomplete' ? 'max_tokens' : data.status === 'completed' ? 'end_turn' : String(data.status ?? 'unknown'),
        model: typeof data.model === 'string' ? data.model : req.model,
        usage,
      };
    }),
  };
}

/** The real client from a key (global fetch). The key is passed explicitly, never read here. */
export function realGeminiClient(apiKey: string): ModelClient {
  // redirect 'error': the key header and the company text never follow a redirect to another host.
  return geminiModelClient((url, init) => fetch(url, { ...init, redirect: 'error' }), apiKey);
}
