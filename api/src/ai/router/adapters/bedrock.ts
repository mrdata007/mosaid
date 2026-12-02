// Amazon Bedrock for the router: the OpenAI-compatible Chat Completions API on the bedrock-runtime
// endpoint (https://bedrock-runtime.{region}.amazonaws.com/openai/v1/chat/completions), with a Bedrock
// API key as Bearer token. Target: Ergo-1.0 (us.amazon.ergo-1.0 / global.amazon.ergo-1.0). Tool calling,
// structured output (response_format json_schema), service tier, reasoning_effort.
// COSTS MONEY on every call: built only with a key and a region from the environment
// (AWS_BEARER_TOKEN_BEDROCK, AWS_REGION), never in tests (tests pass a fake fetch).
//
// Ergo rules: reasoning_effort is REQUIRED and 'none' is invalid (refused here, before any call);
// max_completion_tokens is never sent below 8192 (reasoning shares that budget).
// Prompt caching: the system text and the cacheable text go first, in that order, as a stable prefix;
// cached tokens are read from usage.prompt_tokens_details.cached_tokens. (Whether Ergo needs an explicit
// cache marker on this endpoint is to be checked with real access: see the PR.)
//
// Fixed host pattern: only the region is variable and it must look like an AWS region. The key goes only
// in the Authorization header, never in a URL, a log or an error. No retry (a retried call could be
// billed twice).
import { aiChannel } from '../../channel.js';
import { MODEL_DOCUMENT_MIMES } from '../../client.js';
import { BEDROCK_MIN_COMPLETION_TOKENS } from '../routes.js';
import { AdapterError, type ChatAdapter, type ChatAnswer, type ChatRequest, type ChatUsage, type RouteOptions, type ToolCall } from '../types.js';
import type { HttpFetch } from './google.js';

export const AWS_REGION_RE = /^[a-z]{2}(?:-[a-z]+)+-\d$/;
/** A Bedrock model or inference profile id (no '/', no space). */
export const BEDROCK_MODEL_RE = /^[a-z0-9][a-z0-9.:-]{0,100}$/;

export const bedrockChatUrl = (region: string): string => `https://bedrock-runtime.${region}.amazonaws.com/openai/v1/chat/completions`;

interface ChatCompletionResponse {
  choices?: { finish_reason?: unknown; message?: { content?: unknown; refusal?: unknown; tool_calls?: { id?: unknown; function?: { name?: unknown; arguments?: unknown } }[] } }[];
  usage?: { prompt_tokens?: unknown; completion_tokens?: unknown; prompt_tokens_details?: { cached_tokens?: unknown } };
}

const n = (v: unknown): number => (typeof v === 'number' && Number.isFinite(v) && v > 0 ? Math.ceil(v) : 0);

export function buildBedrockBody(model: string, options: RouteOptions, req: ChatRequest): Record<string, unknown> {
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
  const asked = req.maxOutputTokens ?? options.maxOutputTokens ?? BEDROCK_MIN_COMPLETION_TOKENS;
  return {
    model,
    messages,
    ...(tools.length > 0 ? { tools: tools.map((t) => ({ type: 'function', function: { name: t.name, description: t.description, parameters: t.parameters } })) } : {}),
    ...(req.jsonSchema ? { response_format: { type: 'json_schema', json_schema: { name: 'answer', schema: req.jsonSchema, strict: true } } } : {}),
    reasoning_effort: options.reasoningEffort,
    max_completion_tokens: Math.max(BEDROCK_MIN_COMPLETION_TOKENS, asked),
    ...(options.temperature !== undefined ? { temperature: options.temperature } : {}),
    ...(options.tier !== undefined && options.tier !== 'standard' ? { service_tier: options.tier } : {}),
  };
}

function stopOf(finish: unknown, refused: boolean, badArgs: boolean): string {
  if (refused || finish === 'content_filter') return 'refusal';
  if (badArgs) return 'tool_args_invalid';
  if (finish === 'length') return 'max_tokens';
  if (finish === 'tool_calls') return 'tool_use';
  return finish === 'stop' ? 'end_turn' : String(finish ?? 'unknown');
}

export function bedrockAdapter(fetchFn: HttpFetch, apiKey: string, region: string): ChatAdapter {
  if (!AWS_REGION_RE.test(region)) throw new Error('config_invalid: AWS_REGION');
  const url = bedrockChatUrl(region);
  return {
    provider: 'bedrock',
    tiers: ['standard', 'flex', 'priority'],
    complete: aiChannel(async (model: string, options: RouteOptions, req: ChatRequest, signal: AbortSignal): Promise<ChatAnswer> => {
      if (!BEDROCK_MODEL_RE.test(model)) throw new AdapterError('unsupported');
      if (options.reasoningEffort === undefined || options.reasoningEffort === 'none') throw new AdapterError('unsupported');
      if (options.tier === 'batch') throw new AdapterError('unsupported');
      if ((req.documents ?? []).some((d) => !MODEL_DOCUMENT_MIMES.includes(d.mime))) throw new AdapterError('model_error');
      let res: Awaited<ReturnType<HttpFetch>>;
      try {
        res = await fetchFn(url, {
          method: 'POST',
          headers: { Authorization: `Bearer ${apiKey}`, 'Content-Type': 'application/json', Accept: 'application/json' },
          body: JSON.stringify(buildBedrockBody(model, options, req)),
          signal,
        });
      } catch {
        throw new AdapterError(signal.aborted ? 'model_timeout' : 'model_error');
      }
      // 4xx / 5xx / throttling: no answer, not billed.
      if (!res.ok) throw new AdapterError('model_error');
      let data: ChatCompletionResponse;
      try {
        data = (await res.json()) as ChatCompletionResponse;
      } catch {
        throw new AdapterError(signal.aborted ? 'model_timeout' : 'model_error');
      }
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
          if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) args = parsed as Record<string, unknown>;
          else badArgs = true;
        } catch {
          badArgs = true;
        }
        return [{ id: typeof c.id === 'string' ? c.id : `call-${i + 1}`, name: c.function.name, args }];
      });
      return {
        text: typeof choice.message?.content === 'string' ? choice.message.content : '',
        toolCalls,
        stopReason: stopOf(choice.finish_reason, typeof choice.message?.refusal === 'string' && choice.message.refusal !== '', badArgs),
        model,
        usage,
      };
    }),
  };
}

/** The real adapter (global fetch). Key and region passed explicitly, never read here. */
export function realBedrockAdapter(apiKey: string, region: string): ChatAdapter {
  return bedrockAdapter((url, init) => fetch(url, init), apiKey, region);
}
