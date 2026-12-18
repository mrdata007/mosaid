// Gemini generateContent for the router (plain fetch: no SDK, no new package). Any Gemini model name
// (gemini-helium for Mosaid IA since 2026-12-18 with gemini-4-hydrogen as its fallback, others for the evaluation), a thinking level, tools,
// structured output, page images / PDFs. COSTS MONEY on every call: built only with a key from the
// environment, never in tests (tests pass a fake fetch).
//
// Fixed host: no environment variable can send the key elsewhere. The key goes only in the
// x-goog-api-key header, never in a URL, a log or an error. No retry (a retried call could be billed
// twice). The system text and the cacheable text go first, in that order, so Google's implicit cache
// can reuse the prefix; cachedContentTokenCount is read back as cached tokens.
import { aiChannel } from '../../channel.js';
import { MODEL_DOCUMENT_MIMES } from '../../client.js';
import { AdapterError, UPSTREAM_REASON_RE, type ChatAdapter, type ChatAnswer, type ChatMessage, type ChatRequest, type ChatUsage, type RouteOptions, type ToolCall } from '../types.js';

export const GOOGLE_GENERATE_BASE = 'https://generativelanguage.googleapis.com/v1beta/models/';

export type HttpFetch = (
  url: string,
  init: { method: 'POST'; headers: Record<string, string>; body: string; signal: AbortSignal },
) => Promise<{ ok: boolean; status: number; json(): Promise<unknown> }>;

/** A Gemini model name (it goes into the URL path). */
export const GEMINI_MODEL_RE = /^gemini-[a-z0-9][a-z0-9.-]{0,60}$/;

interface GenerateResponse {
  modelVersion?: unknown;
  candidates?: { finishReason?: unknown; content?: { parts?: { text?: unknown; thought?: unknown; thoughtSignature?: unknown; functionCall?: { id?: unknown; name?: unknown; args?: unknown } }[] } }[];
  promptFeedback?: { blockReason?: unknown };
  usageMetadata?: { promptTokenCount?: unknown; candidatesTokenCount?: unknown; thoughtsTokenCount?: unknown; cachedContentTokenCount?: unknown };
}

const n = (v: unknown): number => (typeof v === 'number' && Number.isFinite(v) && v > 0 ? Math.ceil(v) : 0);

function contents(messages: ChatMessage[], req: ChatRequest): Record<string, unknown>[] {
  const out = messages.map((m) => ({
    role: m.role,
    parts: m.parts.map((p) => {
      if (p.kind === 'text') return { text: p.text };
      // The thought signature goes back unchanged, next to its functionCall (Gemini 3 / 4 refuse a round without it).
      if (p.kind === 'toolCall') return { functionCall: { name: p.call.name, args: p.call.args }, ...(p.call.signature !== undefined ? { thoughtSignature: p.call.signature } : {}) };
      return { functionResponse: { name: p.name, response: p.result } };
    }),
  }));
  // Documents go in front of the first user turn.
  const docs = (req.documents ?? []).flatMap((d) => [{ text: `Document : ${d.title || 'document'}` }, { inlineData: { mimeType: d.mime, data: d.data.toString('base64') } }]);
  const first = out.find((m) => m.role === 'user');
  if (first && docs.length > 0) first.parts = [...docs, ...first.parts] as typeof first.parts;
  return out;
}

export function buildGoogleBody(options: RouteOptions, req: ChatRequest): Record<string, unknown> {
  const system = [req.system, req.cacheable].filter((s) => s !== '').join('\n\n');
  const generationConfig: Record<string, unknown> = {
    maxOutputTokens: req.maxOutputTokens ?? options.maxOutputTokens ?? 1024,
    ...(options.temperature !== undefined ? { temperature: options.temperature } : {}),
    ...(options.thinkingLevel !== undefined ? { thinkingConfig: { thinkingLevel: options.thinkingLevel } } : {}),
    ...(req.jsonSchema ? { responseMimeType: 'application/json', responseJsonSchema: req.jsonSchema } : {}),
  };
  const tools = req.tools ?? [];
  return {
    ...(system !== '' ? { systemInstruction: { parts: [{ text: system }] } } : {}),
    contents: contents(req.messages, req),
    ...(tools.length > 0 ? { tools: [{ functionDeclarations: tools.map((t) => ({ name: t.name, description: t.description, parameters: t.parameters })) }] } : {}),
    generationConfig,
  };
}

/**
 * Google's error.status word from an error body ({"error": {"code": 429, "status": "RESOURCE_EXHAUSTED", ...}}),
 * only when it is an upper-case word; nothing else of the body is read or kept (message, details: never).
 */
export async function upstreamReason(res: { json(): Promise<unknown> }): Promise<{ reason?: string }> {
  try {
    const body = (await res.json()) as { error?: { status?: unknown } } | null;
    const s = body && typeof body === 'object' ? body.error?.status : undefined;
    return typeof s === 'string' && UPSTREAM_REASON_RE.test(s) ? { reason: s } : {};
  } catch {
    return {};
  }
}

function stopOf(finish: unknown, blocked: boolean, hasCalls: boolean): string {
  if (blocked) return 'refusal';
  if (finish === 'MAX_TOKENS') return 'max_tokens';
  if (finish === 'SAFETY' || finish === 'PROHIBITED_CONTENT' || finish === 'BLOCKLIST' || finish === 'SPII') return 'refusal';
  if (finish === 'MALFORMED_FUNCTION_CALL') return 'tool_args_invalid';
  if (hasCalls) return 'tool_use';
  return finish === 'STOP' ? 'end_turn' : String(finish ?? 'unknown');
}

export function googleAdapter(fetchFn: HttpFetch, apiKey: string): ChatAdapter {
  return {
    provider: 'google',
    tiers: ['standard'],
    complete: aiChannel(async (model: string, options: RouteOptions, req: ChatRequest, signal: AbortSignal): Promise<ChatAnswer> => {
      if (!GEMINI_MODEL_RE.test(model)) throw new AdapterError('unsupported');
      if (options.tier !== undefined && options.tier !== 'standard') throw new AdapterError('unsupported');
      if ((req.documents ?? []).some((d) => !MODEL_DOCUMENT_MIMES.includes(d.mime))) throw new AdapterError('model_error');
      let res: Awaited<ReturnType<HttpFetch>>;
      try {
        res = await fetchFn(`${GOOGLE_GENERATE_BASE}${model}:generateContent`, {
          method: 'POST',
          headers: { 'x-goog-api-key': apiKey, 'Content-Type': 'application/json', Accept: 'application/json' },
          body: JSON.stringify(buildGoogleBody(options, req)),
          signal,
        });
      } catch {
        // No answer at all: a timeout (our abort) or a network failure (status 0).
        if (signal.aborted) throw new AdapterError('model_timeout');
        throw new AdapterError('model_error', undefined, { status: 0 });
      }
      if (!res.ok) throw new AdapterError('model_error', undefined, { status: res.status, ...(await upstreamReason(res)) });
      let data: GenerateResponse;
      try {
        data = (await res.json()) as GenerateResponse;
      } catch {
        throw new AdapterError(signal.aborted ? 'model_timeout' : 'model_error');
      }
      const um = data.usageMetadata ?? {};
      const usage: ChatUsage = {
        inputTokens: n(um.promptTokenCount),
        ...(n(um.thoughtsTokenCount) ? { thoughtsTokens: n(um.thoughtsTokenCount) } : {}),
        // Thinking is billed as output.
        outputTokens: n(um.candidatesTokenCount) + n(um.thoughtsTokenCount),
        cachedTokens: n(um.cachedContentTokenCount),
        cacheWriteTokens: 0,
      };
      const cand = data.candidates?.[0];
      const texts: string[] = [];
      const toolCalls: ToolCall[] = [];
      for (const p of cand?.content?.parts ?? []) {
        if (typeof p.text === 'string' && p.thought !== true) texts.push(p.text);
        if (p.functionCall && typeof p.functionCall.name === 'string') {
          const a = p.functionCall.args;
          const signature = typeof p.thoughtSignature === 'string' && p.thoughtSignature !== '' ? p.thoughtSignature : undefined;
          toolCalls.push({
            id: typeof p.functionCall.id === 'string' ? p.functionCall.id : `call-${toolCalls.length + 1}`,
            name: p.functionCall.name,
            args: a && typeof a === 'object' && !Array.isArray(a) ? (a as Record<string, unknown>) : {},
            ...(signature !== undefined ? { signature } : {}),
          });
        }
      }
      const blocked = data.promptFeedback?.blockReason !== undefined && cand === undefined;
      return {
        text: texts.join(''),
        textParts: texts,
        toolCalls,
        stopReason: stopOf(cand?.finishReason, blocked, toolCalls.length > 0),
        // The asked name (a dated modelVersion would miss the price table).
        model,
        usage,
      };
    }),
  };
}

/** The real adapter (global fetch). The key is passed explicitly, never read here. */
export function realGoogleAdapter(apiKey: string): ChatAdapter {
  return googleAdapter((url, init) => fetch(url, { ...init, redirect: 'error' }), apiKey);
}
