// OpenAI Chat Completions wire format at a NAMED endpoint (AI_ENDPOINTS, endpoints.ts): vLLM, SGLang, Ollama
// or a hosted OpenAI-compatible service. Plain fetch, no SDK, no new package. COSTS MONEY (or GPU time) on
// every call: never called in tests (tests use a local stub server or a fake fetch).
//
// What it sends: one system message (system + cacheable text, in that order, so a prefix cache can reuse
// it), the conversation (tool calls as assistant tool_calls, tool results as role "tool" messages), tools as
// type "function", a JSON schema as response_format json_schema (strict false: zod re-validates every answer,
// and strict mode would refuse schemas with optional fields), images as image_url data URLs built from the
// ChatDocument, max_tokens, stream false. What it reads back: the text, the tool calls (arguments parsed from
// their JSON string), the finish reason, and usage.prompt_tokens / completion_tokens /
// prompt_tokens_details.cached_tokens for metering.
//
// Engine notes (from each project's documentation, 2026-12-15):
//   - Ollama: /v1/chat/completions takes max_tokens (max_completion_tokens is not listed), tools, response_format,
//     reasoning_effort and base64 data-URL images; tool_choice is NOT supported, so it is never sent (the
//     default is the model choosing).
//   - vLLM: response_format json_schema is supported; tool calls need the server started with
//     --enable-auto-tool-choice and a --tool-call-parser. Serve the model under a plain name
//     (--served-model-name) since a route's model name cannot contain '/'.
//   - SGLang / hosted services: same request; not checked against their documentation here.
// No PDF: Chat Completions has no portable PDF input, so a request carrying one is 'unsupported' (no call).
//
// The key: read at call time from the variable the endpoint names (apiKeyEnv), sent only as the
// Authorization header, never in a URL, a log or an error. No retry (a retried call could be billed twice);
// the router's one fallback is the only second try. Every call runs inside aiChannel.
import { aiChannel } from '../../channel.js';
import { checkBaseUrl, ENDPOINT_KEY_ENV_RE, ENDPOINT_NAME_RE } from '../endpoints.js';
import { AdapterError, type ChatAdapter, type ChatAnswer, type ChatMessage, type ChatRequest, type ChatUsage, type EndpointTable, type RouteOptions, type ToolCall } from '../types.js';
import type { HttpFetch } from './google.js';

/** Default per-call timeout: the agent's per-model-call budget (25 s). */
export const OPENAI_COMPAT_TIMEOUT_MS = 25_000;
/** A route model name (routes.ts ModelName): it goes in the JSON body only. */
const MODEL_RE = /^[A-Za-z0-9._:-]{1,100}$/;
const IMAGE_MIMES: readonly string[] = ['image/jpeg', 'image/png', 'image/webp'];

type ContentPart = { type: 'text'; text: string } | { type: 'image_url'; image_url: { url: string } };
type WireMessage =
  | { role: 'system'; content: string }
  | { role: 'user'; content: string | ContentPart[] }
  | { role: 'assistant'; content: string | null; tool_calls?: { id: string; type: 'function'; function: { name: string; arguments: string } }[] }
  | { role: 'tool'; tool_call_id: string; content: string };

function wireMessages(req: ChatRequest): WireMessage[] {
  const out: WireMessage[] = [];
  const system = [req.system, req.cacheable].filter((s) => s !== '').join('\n\n');
  if (system !== '') out.push({ role: 'system', content: system });
  // Documents go in front of the first user turn that has text (same place as the google adapter).
  let docs: ContentPart[] = (req.documents ?? []).flatMap((d): ContentPart[] => [
    { type: 'text', text: `Document : ${d.title || 'document'}` },
    { type: 'image_url', image_url: { url: `data:${d.mime};base64,${d.data.toString('base64')}` } },
  ]);
  for (const m of req.messages) out.push(...(m.role === 'model' ? [assistantMessage(m)] : userMessages(m, () => {
    const d = docs;
    docs = [];
    return d;
  })));
  return out;
}

function assistantMessage(m: ChatMessage): WireMessage {
  const text = m.parts.map((p) => (p.kind === 'text' ? p.text : '')).join('');
  const calls = m.parts.flatMap((p) => (p.kind === 'toolCall' ? [p.call] : []));
  return {
    role: 'assistant',
    content: text !== '' ? text : calls.length > 0 ? null : '',
    ...(calls.length > 0 ? { tool_calls: calls.map((c) => ({ id: c.id, type: 'function' as const, function: { name: c.name, arguments: JSON.stringify(c.args) } })) } : {}),
  };
}

function userMessages(m: ChatMessage, takeDocs: () => ContentPart[]): WireMessage[] {
  const out: WireMessage[] = [];
  // Tool results first: each answers an assistant tool call of the previous turn.
  for (const p of m.parts) if (p.kind === 'toolResult') out.push({ role: 'tool', tool_call_id: p.id, content: JSON.stringify(p.result) });
  const texts = m.parts.flatMap((p) => (p.kind === 'text' ? [p.text] : []));
  if (texts.length === 0) return out;
  const docs = takeDocs();
  if (docs.length === 0 && texts.length === 1) out.push({ role: 'user', content: texts[0]! });
  else out.push({ role: 'user', content: [...docs, ...texts.map((text) => ({ type: 'text' as const, text }))] });
  return out;
}

export function buildOpenAiCompatBody(model: string, options: RouteOptions, req: ChatRequest): Record<string, unknown> {
  const tools = req.tools ?? [];
  return {
    model,
    messages: wireMessages(req),
    ...(tools.length > 0 ? { tools: tools.map((t) => ({ type: 'function', function: { name: t.name, description: t.description, parameters: t.parameters } })) } : {}),
    ...(req.jsonSchema ? { response_format: { type: 'json_schema', json_schema: { name: 'answer', schema: req.jsonSchema, strict: false } } } : {}),
    max_tokens: req.maxOutputTokens ?? options.maxOutputTokens ?? 1024,
    ...(options.temperature !== undefined ? { temperature: options.temperature } : {}),
    ...(options.reasoningEffort !== undefined ? { reasoning_effort: options.reasoningEffort } : {}),
    stream: false,
  };
}

interface CompletionResponse {
  choices?: {
    finish_reason?: unknown;
    message?: { content?: unknown; refusal?: unknown; tool_calls?: { id?: unknown; function?: { name?: unknown; arguments?: unknown } }[] };
  }[];
  usage?: { prompt_tokens?: unknown; completion_tokens?: unknown; prompt_tokens_details?: { cached_tokens?: unknown } | null };
}

const n = (v: unknown): number => (typeof v === 'number' && Number.isFinite(v) && v > 0 ? Math.ceil(v) : 0);

function textOf(content: unknown): string {
  if (typeof content === 'string') return content;
  // Some engines answer with content parts.
  if (Array.isArray(content)) return content.map((p: unknown) => (p && typeof p === 'object' && typeof (p as { text?: unknown }).text === 'string' ? (p as { text: string }).text : '')).join('');
  return '';
}

/** Parses a Chat Completions answer (exported for tests). */
export function parseOpenAiCompatAnswer(model: string, raw: unknown): ChatAnswer {
  const data: CompletionResponse = raw && typeof raw === 'object' ? (raw as CompletionResponse) : {};
  const u = data.usage ?? {};
  // completion_tokens includes any reasoning tokens (billed as output).
  const usage: ChatUsage = { inputTokens: n(u.prompt_tokens), outputTokens: n(u.completion_tokens), cachedTokens: n(u.prompt_tokens_details?.cached_tokens), cacheWriteTokens: 0 };
  const choice = data.choices?.[0];
  const msg = choice?.message;
  const toolCalls: ToolCall[] = [];
  let badArgs = false;
  for (const c of msg?.tool_calls ?? []) {
    if (!c.function || typeof c.function.name !== 'string') continue;
    let args: unknown = {};
    if (typeof c.function.arguments === 'string' && c.function.arguments.trim() !== '') {
      try {
        args = JSON.parse(c.function.arguments);
      } catch {
        badArgs = true;
      }
    }
    if (!args || typeof args !== 'object' || Array.isArray(args)) {
      badArgs = true;
      args = {};
    }
    toolCalls.push({ id: typeof c.id === 'string' && c.id !== '' ? c.id : `call-${toolCalls.length + 1}`, name: c.function.name, args: args as Record<string, unknown> });
  }
  const finish = choice?.finish_reason;
  const refused = typeof msg?.refusal === 'string' && msg.refusal !== '';
  const stopReason = refused || finish === 'content_filter' ? 'refusal' : badArgs ? 'tool_args_invalid' : finish === 'length' ? 'max_tokens' : toolCalls.length > 0 ? 'tool_use' : finish === 'stop' ? 'end_turn' : String(finish ?? 'unknown');
  return { text: textOf(msg?.content), toolCalls, stopReason, model, usage };
}

export interface OpenAiCompatDeps {
  endpoints: EndpointTable;
  /** The real factory passes the server mode explicitly. Local stubs may use loopback HTTP. */
  production?: boolean;
  fetchFn: HttpFetch;
  /** Reads the endpoint's key variable at call time. */
  readKey: (envName: string) => string | undefined;
}

export function openAiCompatAdapter(deps: OpenAiCompatDeps): ChatAdapter {
  return {
    provider: 'openai_compat',
    tiers: ['standard'],
    complete: aiChannel(async (model: string, options: RouteOptions, req: ChatRequest, signal: AbortSignal, endpoint?: string): Promise<ChatAnswer> => {
      const ep = endpoint !== undefined ? deps.endpoints.get(endpoint) : undefined;
      // Recheck the named destination before accessing the credential, even for an
      // endpoint table built by a caller instead of the configuration loader.
      if (!ep || ep.name !== endpoint || !ENDPOINT_NAME_RE.test(ep.name) || !ENDPOINT_KEY_ENV_RE.test(ep.apiKeyEnv)) {
        throw new AdapterError('unsupported');
      }
      const base = checkBaseUrl(ep.baseUrl, { production: deps.production });
      // The two verified account IDs are JSON body values only. Server routes
      // retain the plain-name rule and cannot select these synthetic targets.
      const trial = process.env.NODE_ENV === 'test' && !process.env.TEST_DATABASE_URL &&
        base === 'https://inference.hetzner.com/v1' && ep.name === 'hetzner' &&
        ep.apiKeyEnv === 'AI_ENDPOINT_HETZNER_KEY' && ep.zeroRetention === true &&
        (model === 'Qwen/Qwen4-35B-A3B' || model === 'zai-org/GLM-5.3-Flash');
      if (base === null || (!MODEL_RE.test(model) && !trial)) throw new AdapterError('unsupported');
      if ((options.tier !== undefined && options.tier !== 'standard') || options.thinkingLevel !== undefined) throw new AdapterError('unsupported');
      if ((req.documents ?? []).some((d) => !IMAGE_MIMES.includes(d.mime))) throw new AdapterError('unsupported');
      if (signal.aborted) throw new AdapterError('model_timeout');
      let key: string | undefined;
      try {
        key = deps.readKey(ep.apiKeyEnv)?.trim();
      } catch {
        // A custom configuration reader's error may contain the credential.
        throw new AdapterError('unsupported');
      }
      if (!key || /[\r\n]/.test(key)) throw new AdapterError('unsupported');
      const timeout = AbortSignal.timeout(ep.timeoutMs ?? OPENAI_COMPAT_TIMEOUT_MS);
      const both = AbortSignal.any([signal, timeout]);
      const failed = (): AdapterError => new AdapterError(signal.aborted || timeout.aborted ? 'model_timeout' : 'model_error');
      let res: Awaited<ReturnType<HttpFetch>>;
      try {
        res = await deps.fetchFn(`${base}/chat/completions`, {
          method: 'POST',
          headers: { Authorization: `Bearer ${key}`, 'Content-Type': 'application/json', Accept: 'application/json' },
          body: JSON.stringify(buildOpenAiCompatBody(model, options, req)),
          signal: both,
        });
      } catch {
        throw failed();
      }
      if (!res.ok) throw new AdapterError('model_error');
      let data: unknown;
      try {
        data = await res.json();
      } catch {
        throw failed();
      }
      if (!data || typeof data !== 'object') throw new AdapterError('model_error');
      // The asked name (an engine may answer with a path or a dated name that would miss the price table).
      return parseOpenAiCompatAnswer(model, data);
    }),
  };
}

/** Workflow approval remains in the router. Never redirect prompts or credentials. */
export function realOpenAiCompatAdapter(
  endpoints: EndpointTable, env: Record<string, string | undefined> | OpenAiCompatDeps['readKey'], production: boolean,
  meter?: (send: HttpFetch) => HttpFetch,
): ChatAdapter {
  const send: HttpFetch = (url, init) => fetch(url, { ...init, redirect: 'error' });
  return openAiCompatAdapter({
    endpoints,
    production: production !== false,
    readKey: typeof env === 'function' ? env : name => Object.hasOwn(env, name) ? env[name] : undefined,
    fetchFn: meter ? meter(send) : send,
  });
}
