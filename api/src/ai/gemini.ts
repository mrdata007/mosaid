// The real Gemini client (Google Gemini API, Interactions API, plain fetch: no SDK dependency).
// COSTS MONEY on every call: built only in main.ts when GEMINI_API_KEY is set, never in tests (tests
// pass a fake fetch). Same rules as anthropic.ts: one request, no tool, no web access, no automatic
// retry, no fallback to another model.
//
// Google's docs (aistudio.google.com/docs, read 2026-11-20): POST /v1beta/interactions on the fixed
// host below, key in the x-goog-api-key header, `stream: true` gives SSE events
// (interaction.created, step.start / step.delta / step.stop, interaction.completed, error, done).
// Usage comes only with interaction.completed. `store: false`: Google keeps no copy of the interaction
// for later retrieval (the abuse-monitoring log of the paid tier still applies, see the CNDP note).
//
// Counting (never under-count):
// - input = total_input_tokens - total_cached_tokens, cache read = total_cached_tokens (implicit
//   caching only: no cache write is billed by Google);
// - output = total_output_tokens + total_thought_tokens (thinking is billed as output; the docs do not
//   say whether total_output_tokens already holds it, so both are added: at worst an over-count);
// - a call cut after interaction.created is counted at the estimate (input ~ bytes / 3, output at
//   GEMINI_OUTPUT_FACTOR x the cap), since Google sends no token count before the end.
import {
  ModelCallError,
  NO_USAGE,
  estimateUsage,
  type ModelAnswer,
  type ModelClient,
  type ModelRequest,
  type ModelUsage,
} from './client.js';

/** Fixed host: no environment variable can send the key elsewhere. */
export const GEMINI_API_URL = 'https://generativelanguage.googleapis.com/v1beta/interactions';
/** The API revision the request shape was written against (sent by Google's own examples). */
export const GEMINI_API_REVISION = '2026-05-20';

/** The part of fetch used here (tests pass a fake). */
export type FetchFn = (url: string, init: { method: string; headers: Record<string, string>; body: string; signal: AbortSignal }) => Promise<{
  ok: boolean;
  status: number;
  body: ReadableStream<Uint8Array> | null;
}>;

export interface GeminiUsage {
  total_input_tokens?: number;
  total_cached_tokens?: number;
  total_output_tokens?: number;
  total_thought_tokens?: number;
}

export function buildInteraction(req: ModelRequest): Record<string, unknown> {
  // System text then the sector pack, first in the prompt: the same prefix for every company, so
  // Google's implicit cache can serve it (no explicit cache object is created).
  const system = req.cacheable !== '' ? `${req.system}\n\n${req.cacheable}` : req.system;
  const input: Record<string, unknown>[] = [];
  for (const d of req.documents) {
    input.push({ type: 'text', text: `Document : ${d.title || 'document'}` });
    input.push({ type: 'document', mime_type: d.mime, data: d.data.toString('base64') });
  }
  if (req.perCall !== '') input.push({ type: 'text', text: req.perCall });
  input.push({ type: 'text', text: req.instruction });
  return {
    model: req.model,
    system_instruction: system,
    input,
    generation_config: { max_output_tokens: req.maxOutputTokens, thinking_level: 'medium', thinking_summaries: 'none' },
    stream: true,
    store: false,
  };
}

export function usageFrom(u: GeminiUsage | undefined): ModelUsage {
  const n = (v: unknown) => (typeof v === 'number' && Number.isFinite(v) && v > 0 ? Math.ceil(v) : 0);
  const cached = n(u?.total_cached_tokens);
  return {
    inputTokens: Math.max(0, n(u?.total_input_tokens) - cached),
    outputTokens: n(u?.total_output_tokens) + n(u?.total_thought_tokens),
    cacheWriteTokens: 0,
    cacheReadTokens: cached,
  };
}

/** completed -> end_turn, incomplete -> max_tokens, a block -> refusal. Others are errors. */
export function stopReasonOf(status: unknown): string | null {
  switch (status) {
    case 'completed':
      return 'end_turn';
    case 'incomplete':
      return 'max_tokens';
    case 'blocked':
      return 'refusal';
    default:
      return null;
  }
}

interface FinalInteraction {
  status?: unknown;
  usage?: GeminiUsage;
  model?: unknown;
}

interface SseEvent {
  event: string;
  data: string;
}

async function* sseEvents(body: ReadableStream<Uint8Array>): AsyncGenerator<SseEvent> {
  const reader = body.getReader();
  const dec = new TextDecoder();
  let buf = '';
  let event = '';
  let data: string[] = [];
  for (;;) {
    const { value, done } = await reader.read();
    if (done) break;
    buf += dec.decode(value, { stream: true });
    let nl: number;
    while ((nl = buf.indexOf('\n')) >= 0) {
      const line = buf.slice(0, nl).replace(/\r$/, '');
      buf = buf.slice(nl + 1);
      if (line === '') {
        if (data.length > 0 || event !== '') yield { event, data: data.join('\n') };
        event = '';
        data = [];
      } else if (line.startsWith('event:')) {
        event = line.slice(6).trim();
      } else if (line.startsWith('data:')) {
        data.push(line.slice(5).replace(/^ /, ''));
      }
    }
  }
  if (data.length > 0 || event !== '') yield { event, data: data.join('\n') };
}

export function geminiModelClient(fetchFn: FetchFn, apiKey: string): ModelClient {
  return {
    async complete(req: ModelRequest, signal: AbortSignal): Promise<ModelAnswer> {
      // Set once Google has accepted the interaction (interaction.created): from then on it may be billed.
      let started = false;
      const cut = (): never => {
        const code = signal.aborted ? 'model_timeout' : 'model_error';
        throw new ModelCallError(code, started ? estimateUsage(req) : NO_USAGE);
      };
      let text = '';
      let final = null as FinalInteraction | null;
      try {
        const res = await fetchFn(GEMINI_API_URL, {
          method: 'POST',
          headers: { 'content-type': 'application/json', 'x-goog-api-key': apiKey, 'api-revision': GEMINI_API_REVISION },
          body: JSON.stringify(buildInteraction(req)),
          signal,
        });
        // An HTTP error before the stream (400 / 429 / 5xx) is refused before any answer: not billed.
        if (!res.ok || !res.body) throw new ModelCallError('model_error', NO_USAGE);
        // Steps by index: only the text of model_output steps is the answer (never thoughts).
        const kinds = new Map<number, string>();
        for await (const ev of sseEvents(res.body)) {
          if (ev.data === '[DONE]' || ev.event === 'done') break;
          let d: Record<string, unknown>;
          try {
            d = JSON.parse(ev.data) as Record<string, unknown>;
          } catch {
            continue;
          }
          const type = ev.event || (typeof d.event_type === 'string' ? d.event_type : '');
          if (type === 'interaction.created') started = true;
          else if (type === 'step.start') {
            const step = d.step as { type?: unknown } | undefined;
            kinds.set(Number(d.index), typeof step?.type === 'string' ? step.type : '');
          } else if (type === 'step.delta') {
            const delta = d.delta as { type?: unknown; text?: unknown } | undefined;
            if (kinds.get(Number(d.index)) === 'model_output' && delta?.type === 'text' && typeof delta.text === 'string') text += delta.text;
          } else if (type === 'interaction.completed') {
            started = true;
            final = (d.interaction ?? null) as FinalInteraction | null;
          } else if (type === 'error') {
            cut();
          }
        }
      } catch (e) {
        if (e instanceof ModelCallError && !started) throw e;
        cut();
      }
      if (!final) return cut();
      const usage = usageFrom(final.usage);
      const stopReason = stopReasonOf(final.status);
      // failed / cancelled / unknown: billed for what Google counted (never less than nothing).
      if (stopReason === null) throw new ModelCallError(signal.aborted ? 'model_timeout' : 'model_error', usage);
      return { text, stopReason, model: typeof final.model === 'string' ? final.model : req.model, usage };
    },
  };
}

/** The real client from a key. The key is passed explicitly and never logged. */
export function realGeminiClient(apiKey: string): ModelClient {
  return geminiModelClient((url, init) => fetch(url, init) as unknown as ReturnType<FetchFn>, apiKey);
}
