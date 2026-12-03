// Amazon Bedrock for the router, on the bedrock-runtime endpoint of one region
// (https://bedrock-runtime.{region}.amazonaws.com). Target: Ergo-1.0 (global.amazon.ergo-1.0 everywhere,
// us.amazon.ergo-1.0 in the US; text in, text out; launched 2026-12-01).
//   - API 'converse' (default): POST /model/{modelId}/converse. Tools (toolConfig), structured output
//     (outputConfig.textFormat json_schema), explicit prompt caching (a cachePoint after the cacheable
//     text), service tier, reasoning_effort in additionalModelRequestFields.
//   - API 'chat_completions': POST /openai/v1/chat/completions (OpenAI-compatible), kept as an option.
//   - Auth 'sigv4' (default: IAM access keys AWS_ACCESS_KEY_ID / AWS_SECRET_ACCESS_KEY [/ AWS_SESSION_TOKEN],
//     signed here with node:crypto, service "bedrock") or 'bearer' (a Bedrock API key, AWS_BEARER_TOKEN_BEDROCK).
// COSTS MONEY on every call: built only with credentials and a region from the environment, never in tests
// (tests pass a fake fetch).
//
// Ergo rules: reasoning_effort is REQUIRED; 'none' (400 from Bedrock) and 'minimal' are refused here,
// before any call; the output budget is never sent below 8192 (reasoning shares it). Ergo reads text only:
// a request with documents is refused before any call.
//
// Fixed host pattern: only the region is variable and it must look like an AWS region; the model id is
// checked and URI-encoded into the path. Credentials go only into the Authorization header (the secret
// key only into the signature), never in a URL, a log or an error. No retry (a retried call could be
// billed twice).
import { aiChannel } from '../../channel.js';
import { MODEL_DOCUMENT_MIMES } from '../../client.js';
import { BEDROCK_EFFORTS, BEDROCK_MIN_COMPLETION_TOKENS, BEDROCK_REGIONS } from '../routes.js';
import { AdapterError, type ChatAdapter, type ChatAnswer, type ChatRequest, type ChatUsage, type RouteOptions, type ToolCall } from '../types.js';
import type { HttpFetch } from './google.js';
import { signV4, uriEncode, type AwsCredentials } from './sigv4.js';

export const AWS_REGION_RE = /^[a-z]{2}(?:-[a-z]+)+-\d$/;
/** A Bedrock model or inference profile id (no '/', no space). */
export const BEDROCK_MODEL_RE = /^[a-z0-9][a-z0-9.:-]{0,100}$/;
/** Models that read text only (no image / PDF input). */
const TEXT_ONLY = /(?:^|\.)amazon\.ergo-/;

export type BedrockAuth = ({ kind: 'sigv4' } & AwsCredentials) | { kind: 'bearer'; apiKey: string };
export type BedrockApi = 'converse' | 'chat_completions';

export interface BedrockConfig {
  region: string;
  auth: BedrockAuth;
  /** Default 'converse'. */
  api?: BedrockApi;
  /** The signing clock (tests fix it). */
  now?: () => Date;
}

export const bedrockHost = (region: string): string => `bedrock-runtime.${region}.amazonaws.com`;
/** The path as sent: the model id URI-encoded (':' -> %3A). */
export const conversePath = (model: string): string => `/model/${uriEncode(model)}/converse`;
export const CHAT_COMPLETIONS_PATH = '/openai/v1/chat/completions';
export const bedrockChatUrl = (region: string): string => `https://${bedrockHost(region)}${CHAT_COMPLETIONS_PATH}`;

const n = (v: unknown): number => (typeof v === 'number' && Number.isFinite(v) && v > 0 ? Math.ceil(v) : 0);
const budget = (options: RouteOptions, req: ChatRequest): number => Math.max(BEDROCK_MIN_COMPLETION_TOKENS, req.maxOutputTokens ?? options.maxOutputTokens ?? BEDROCK_MIN_COMPLETION_TOKENS);
const isObject = (v: unknown): v is Record<string, unknown> => v !== null && typeof v === 'object' && !Array.isArray(v);

// ---- Converse ----------------------------------------------------------------------------------------

const IMAGE_FORMAT: Record<string, string> = { 'image/jpeg': 'jpeg', 'image/png': 'png', 'image/webp': 'webp' };

export function buildConverseBody(options: RouteOptions, req: ChatRequest): Record<string, unknown> {
  const system: Record<string, unknown>[] = [];
  if (req.system !== '') system.push({ text: req.system });
  if (req.cacheable !== '') system.push({ text: req.cacheable }, { cachePoint: { type: 'default' } });
  const docs = (req.documents ?? []).flatMap((d): Record<string, unknown>[] =>
    d.mime === 'application/pdf'
      ? [{ document: { format: 'pdf', name: (d.title || 'document').replace(/[^A-Za-z0-9 ()[\]-]/g, ' ').slice(0, 100), source: { bytes: d.data.toString('base64') } } }]
      : [{ text: `Document : ${d.title || 'document'}` }, { image: { format: IMAGE_FORMAT[d.mime], source: { bytes: d.data.toString('base64') } } }],
  );
  let docsPlaced = docs.length === 0;
  const messages = req.messages.map((m) => {
    const content: Record<string, unknown>[] = m.parts.map((p) => {
      if (p.kind === 'text') return { text: p.text };
      if (p.kind === 'toolCall') return { toolUse: { toolUseId: p.call.id, name: p.call.name, input: p.call.args } };
      return { toolResult: { toolUseId: p.id, content: [{ json: p.result }] } };
    });
    if (m.role === 'user' && !docsPlaced) {
      content.unshift(...docs);
      docsPlaced = true;
    }
    return { role: m.role === 'model' ? 'assistant' : 'user', content };
  });
  const tools = req.tools ?? [];
  return {
    messages,
    ...(system.length > 0 ? { system } : {}),
    inferenceConfig: { maxTokens: budget(options, req), ...(options.temperature !== undefined ? { temperature: options.temperature } : {}) },
    ...(tools.length > 0 ? { toolConfig: { tools: tools.map((t) => ({ toolSpec: { name: t.name, description: t.description, inputSchema: { json: t.parameters } } })) } } : {}),
    ...(req.jsonSchema ? { outputConfig: { textFormat: { type: 'json_schema', structure: { jsonSchema: { schema: JSON.stringify(req.jsonSchema), name: 'answer' } } } } } : {}),
    additionalModelRequestFields: { reasoning_effort: options.reasoningEffort },
    ...(options.tier !== undefined && options.tier !== 'standard' ? { serviceTier: { type: options.tier } } : {}),
  };
}

interface ConverseResponse {
  output?: { message?: { content?: { text?: unknown; toolUse?: { toolUseId?: unknown; name?: unknown; input?: unknown } }[] } };
  stopReason?: unknown;
  usage?: { inputTokens?: unknown; outputTokens?: unknown; cacheReadInputTokens?: unknown; cacheWriteInputTokens?: unknown };
}

function parseConverse(data: ConverseResponse, model: string): ChatAnswer {
  const u = data.usage ?? {};
  const cacheRead = n(u.cacheReadInputTokens);
  const cacheWrite = n(u.cacheWriteInputTokens);
  // Converse counts cache reads / writes apart from inputTokens: the total input is their sum.
  const usage: ChatUsage = { inputTokens: n(u.inputTokens) + cacheRead + cacheWrite, outputTokens: n(u.outputTokens), cachedTokens: cacheRead, cacheWriteTokens: cacheWrite };
  const texts: string[] = [];
  const toolCalls: ToolCall[] = [];
  let badArgs = false;
  for (const b of data.output?.message?.content ?? []) {
    if (typeof b.text === 'string') texts.push(b.text);
    if (b.toolUse && typeof b.toolUse.name === 'string') {
      if (!isObject(b.toolUse.input)) badArgs = true;
      toolCalls.push({ id: typeof b.toolUse.toolUseId === 'string' ? b.toolUse.toolUseId : `call-${toolCalls.length + 1}`, name: b.toolUse.name, args: isObject(b.toolUse.input) ? b.toolUse.input : {} });
    }
  }
  const s = data.stopReason;
  const stopReason = s === 'content_filtered' || s === 'guardrail_intervened' ? 'refusal' : badArgs ? 'tool_args_invalid' : s === 'max_tokens' || s === 'model_context_window_exceeded' ? 'max_tokens' : s === 'tool_use' ? 'tool_use' : s === 'end_turn' || s === 'stop_sequence' ? 'end_turn' : String(s ?? 'unknown');
  return { text: texts.join(''), toolCalls, stopReason, model, usage };
}

// ---- Chat Completions (option) ---------------------------------------------------------------------

export function buildBedrockChatBody(model: string, options: RouteOptions, req: ChatRequest): Record<string, unknown> {
  const messages: Record<string, unknown>[] = [];
  if (req.system !== '') messages.push({ role: 'system', content: req.system });
  if (req.cacheable !== '') messages.push({ role: 'system', content: req.cacheable });
  const docs = (req.documents ?? []).flatMap((d): Record<string, unknown>[] =>
    d.mime === 'application/pdf'
      ? [{ type: 'file', file: { filename: d.title || 'document.pdf', file_data: `data:${d.mime};base64,${d.data.toString('base64')}` } }]
      : [{ type: 'text', text: `Document : ${d.title || 'document'}` }, { type: 'image_url', image_url: { url: `data:${d.mime};base64,${d.data.toString('base64')}` } }],
  );
  let docsPlaced = docs.length === 0;
  for (const m of req.messages) {
    if (m.role === 'model') {
      const text = m.parts.flatMap((p) => (p.kind === 'text' ? [p.text] : [])).join('');
      const calls = m.parts.flatMap((p) => (p.kind === 'toolCall' ? [{ id: p.call.id, type: 'function', function: { name: p.call.name, arguments: JSON.stringify(p.call.args) } }] : []));
      messages.push({ role: 'assistant', content: text === '' ? null : text, ...(calls.length > 0 ? { tool_calls: calls } : {}) });
      continue;
    }
    for (const p of m.parts) if (p.kind === 'toolResult') messages.push({ role: 'tool', tool_call_id: p.id, content: JSON.stringify(p.result) });
    const content: Record<string, unknown>[] = m.parts.flatMap((p) => (p.kind === 'text' ? [{ type: 'text', text: p.text }] : []));
    if (!docsPlaced && content.length > 0) {
      content.unshift(...docs);
      docsPlaced = true;
    }
    if (content.length > 0) messages.push({ role: 'user', content });
  }
  const tools = req.tools ?? [];
  return {
    model,
    messages,
    ...(tools.length > 0 ? { tools: tools.map((t) => ({ type: 'function', function: { name: t.name, description: t.description, parameters: t.parameters } })) } : {}),
    ...(req.jsonSchema ? { response_format: { type: 'json_schema', json_schema: { name: 'answer', schema: req.jsonSchema, strict: true } } } : {}),
    reasoning_effort: options.reasoningEffort,
    max_completion_tokens: budget(options, req),
    ...(options.temperature !== undefined ? { temperature: options.temperature } : {}),
    ...(options.tier !== undefined && options.tier !== 'standard' ? { service_tier: options.tier } : {}),
  };
}

interface ChatCompletionResponse {
  choices?: { finish_reason?: unknown; message?: { content?: unknown; refusal?: unknown; tool_calls?: { id?: unknown; function?: { name?: unknown; arguments?: unknown } }[] } }[];
  usage?: { prompt_tokens?: unknown; completion_tokens?: unknown; prompt_tokens_details?: { cached_tokens?: unknown } };
}

function parseChat(data: ChatCompletionResponse, model: string): ChatAnswer {
  const usage: ChatUsage = {
    inputTokens: n(data.usage?.prompt_tokens),
    // completion_tokens includes the reasoning tokens (billed as output).
    outputTokens: n(data.usage?.completion_tokens),
    cachedTokens: n(data.usage?.prompt_tokens_details?.cached_tokens),
    cacheWriteTokens: 0,
  };
  const choice = data.choices?.[0];
  if (!choice) throw new AdapterError('model_error', usage);
  let badArgs = false;
  const toolCalls: ToolCall[] = (choice.message?.tool_calls ?? []).flatMap((c, i) => {
    if (typeof c.function?.name !== 'string') return [];
    let args: Record<string, unknown> = {};
    try {
      const parsed: unknown = typeof c.function.arguments === 'string' && c.function.arguments !== '' ? JSON.parse(c.function.arguments) : {};
      if (isObject(parsed)) args = parsed;
      else badArgs = true;
    } catch {
      badArgs = true;
    }
    return [{ id: typeof c.id === 'string' ? c.id : `call-${i + 1}`, name: c.function.name, args }];
  });
  const f = choice.finish_reason;
  const refused = (typeof choice.message?.refusal === 'string' && choice.message.refusal !== '') || f === 'content_filter';
  const stopReason = refused ? 'refusal' : badArgs ? 'tool_args_invalid' : f === 'length' ? 'max_tokens' : f === 'tool_calls' ? 'tool_use' : f === 'stop' ? 'end_turn' : String(f ?? 'unknown');
  return { text: typeof choice.message?.content === 'string' ? choice.message.content : '', toolCalls, stopReason, model, usage };
}

// ---- the adapter -------------------------------------------------------------------------------------

export function bedrockAdapter(fetchFn: HttpFetch, cfg: BedrockConfig): ChatAdapter {
  // EU regions only (BEDROCK_REGIONS): refused here when the adapter is built, and again on every call.
  if (!AWS_REGION_RE.test(cfg.region) || !BEDROCK_REGIONS.includes(cfg.region)) throw new Error('config_invalid: AWS_REGION');
  const api = cfg.api ?? 'converse';
  const host = bedrockHost(cfg.region);
  const now = cfg.now ?? (() => new Date());
  return {
    provider: 'bedrock',
    tiers: ['standard', 'flex', 'priority'],
    complete: aiChannel(async (model: string, options: RouteOptions, req: ChatRequest, signal: AbortSignal): Promise<ChatAnswer> => {
      if (!BEDROCK_REGIONS.includes(cfg.region)) throw new AdapterError('unsupported');
      if (!BEDROCK_MODEL_RE.test(model)) throw new AdapterError('unsupported');
      if (options.reasoningEffort === undefined || !BEDROCK_EFFORTS.includes(options.reasoningEffort)) throw new AdapterError('unsupported');
      // Batch is an asynchronous job on Bedrock, not a call: not done here.
      if (options.tier === 'batch') throw new AdapterError('unsupported');
      const docs = req.documents ?? [];
      if (docs.some((d) => !MODEL_DOCUMENT_MIMES.includes(d.mime))) throw new AdapterError('model_error');
      if (docs.length > 0 && TEXT_ONLY.test(model)) throw new AdapterError('unsupported');
      const path = api === 'converse' ? conversePath(model) : CHAT_COMPLETIONS_PATH;
      const body = JSON.stringify(api === 'converse' ? buildConverseBody(options, req) : buildBedrockChatBody(model, options, req));
      const plain = { 'Content-Type': 'application/json', Accept: 'application/json' };
      const headers =
        cfg.auth.kind === 'bearer'
          ? { ...plain, Authorization: `Bearer ${cfg.auth.apiKey}` }
          : signV4({ method: 'POST', host, path, headers: plain, body, region: cfg.region, service: 'bedrock', credentials: cfg.auth, now: now() });
      let res: Awaited<ReturnType<HttpFetch>>;
      try {
        res = await fetchFn(`https://${host}${path}`, { method: 'POST', headers, body, signal });
      } catch {
        throw new AdapterError(signal.aborted ? 'model_timeout' : 'model_error');
      }
      // 4xx / 5xx / throttling: no answer, not billed. The error body is never read into a message.
      if (!res.ok) throw new AdapterError('model_error');
      let data: unknown;
      try {
        data = await res.json();
      } catch {
        throw new AdapterError(signal.aborted ? 'model_timeout' : 'model_error');
      }
      return api === 'converse' ? parseConverse(data as ConverseResponse, model) : parseChat(data as ChatCompletionResponse, model);
    }),
  };
}

/** The real adapter (global fetch). Credentials and region passed explicitly, never read here. */
export function realBedrockAdapter(cfg: BedrockConfig): ChatAdapter {
  return bedrockAdapter((url, init) => fetch(url, { ...init, redirect: 'error' }), cfg);
}
