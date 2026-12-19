// The model router's shared shapes (groundwork, after launch: NOT wired into any workflow yet).
// Provider-neutral: a workflow asks for "an answer" and the router picks the provider, the model and
// the options from its route (routes.ts). Adapters turn this shape into one provider's wire format.
//
// Privacy: a request carries only what the caller put in it; the router never reads the database and
// never adds data. Every adapter call runs inside aiChannel (ai/channel.ts), so a database transaction a
// caller opens while the router is working still gets app.ai_channel = '1' (the payroll / RH wall).
//
// This file is data shapes only: it imports nothing from a model client (the payroll model scan treats a
// client import as a model entry point). ChatDocument mirrors ai/client.ts ModelDocument; a compile-time
// check in adapters/model-client.ts keeps the two identical.

/** A document a request may carry (same shape and mimes as ai/client.ts ModelDocument). */
export interface ChatDocument {
  mime: 'application/pdf' | 'image/jpeg' | 'image/png' | 'image/webp';
  data: Buffer;
  title: string;
}

export const WORKFLOWS = [
  'voice_chat',
  'text_chat',
  'actions_read',
  'actions_draft',
  'actions_commit',
  'inbox_read',
  'tender_read',
  'tender_scan',
  'tender_advice',
  'notice_parse',
  'nightly_summary',
  // The agent (docs/AGENTIC_AI_ARCHITECTURE.md section 3): classify and pick the sub-agent, choose tools and
  // arguments, word the final answer; and vision extraction of an incoming document.
  'agent_route',
  'agent_plan',
  'agent_summary',
  'doc_extract',
  'capture_read',
] as const;
export type WorkflowName = (typeof WORKFLOWS)[number];

/**
 * 'off': the workflow has no model (no call is ever made).
 * 'anthropic': the existing Claude client (ai/anthropic.ts), wrapped unchanged.
 * 'google_interactions': the existing Gemini Interactions client (ai/gemini.ts, inbox reader), wrapped unchanged.
 * 'google': Gemini generateContent (any Gemini model name, thinking level, tools, JSON schema).
 * 'google_live': Gemini Live (voice). A websocket, not a completion: the router only names its model.
 * 'bedrock': Amazon Bedrock Chat Completions (Ergo-1.0).
 * 'openai_compat': OpenAI Chat Completions wire format at a NAMED endpoint (AI_ENDPOINTS: vLLM, SGLang, Ollama
 *   or a hosted compatible service). A target on it must name its endpoint; no endpoint is approved by default.
 * 'fake': tests and the evaluation harness (no network, no cost).
 */
export const PROVIDERS = ['off', 'anthropic', 'google_interactions', 'google', 'google_live', 'bedrock', 'openai_compat', 'fake'] as const;
export type ProviderName = (typeof PROVIDERS)[number];

export const TIERS = ['standard', 'flex', 'priority', 'batch'] as const;
export type Tier = (typeof TIERS)[number];

export const REASONING_EFFORTS = ['none', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max'] as const;
export type ReasoningEffort = (typeof REASONING_EFFORTS)[number];

export const THINKING_LEVELS = ['minimal', 'low', 'medium', 'high', 'xhigh'] as const;
export type ThinkingLevel = (typeof THINKING_LEVELS)[number];

export interface RouteOptions {
  /** Claude output_config.effort, Bedrock reasoning_effort. */
  reasoningEffort?: ReasoningEffort;
  /** Gemini thinking level. */
  thinkingLevel?: ThinkingLevel;
  /** Service tier; an adapter refuses a tier it cannot honour (checked when the routes are loaded). */
  tier?: Tier;
  maxOutputTokens?: number;
  temperature?: number;
  /** Ask the provider to cache the stable prefix (system + cacheable text). */
  promptCache?: boolean;
}

/** One model choice: provider + model + options. */
export interface ModelTarget {
  provider: ProviderName;
  /**
   * The model name. null = chosen elsewhere at run time (a company switch, the notice reader's platform
   * switch): the caller passes it as `switchModel` and the router uses it as is.
   */
  model: string | null;
  options: RouteOptions;
  /** openai_compat only: the AI_ENDPOINTS name to call (required there, refused elsewhere). */
  endpoint?: string;
}

/** actions_commit only (configurable): when the strong model takes over from the primary. */
export interface Escalation {
  /** The strong model. */
  strong: ModelTarget;
  /** A tool-call failure (provider error, no tool call, an unknown tool, a call the caller's check refuses). */
  onToolFailure: boolean;
  /** A plan that touches MORE modules than this goes to the strong model (0 = never on that ground). */
  maxModules: number;
}

export interface Route extends ModelTarget {
  /** Where the model name comes from today (documentation + `model: null` check). */
  modelSource: 'fixed' | 'company_switch' | 'platform_switch';
  /**
   * Tried once when the primary fails with a provider error or a timeout, or (structured calls) when its
   * answer is still invalid after the one repair. Never to weaker data terms (zero retention -> not) and
   * never to a provider not approved for the workflow. null = none.
   */
  fallback: ModelTarget | null;
  escalation?: Escalation | null;
  /** The environment switch that turns the workflow on today (documentation only). */
  envSwitch?: string;
}

export type RouteTable = Record<WorkflowName, Route>;

// ---- requests and answers ------------------------------------------------------------------------

export interface ToolDeclaration {
  name: string;
  description: string;
  /** JSON schema of the arguments. */
  parameters: Record<string, unknown>;
}

export interface ToolCall {
  id: string;
  name: string;
  args: Record<string, unknown>;
  /**
   * Gemini's thoughtSignature on this functionCall part (google adapter), sent back unchanged with the call
   * on the next round: Gemini 3 / 4 reject a tool round whose first functionCall lost its signature.
   */
  signature?: string;
}

export type ChatPart =
  | { kind: 'text'; text: string }
  | { kind: 'toolCall'; call: ToolCall }
  | { kind: 'toolResult'; id: string; name: string; result: Record<string, unknown> };

export interface ChatMessage {
  role: 'user' | 'model';
  parts: ChatPart[];
}

export interface ChatRequest {
  system: string;
  /** Same for every company (sector pack, tool guide): the cacheable prefix. May be ''. */
  cacheable: string;
  messages: ChatMessage[];
  documents?: ChatDocument[];
  tools?: ToolDeclaration[];
  jsonSchema?: Record<string, unknown>;
  /** Overrides the route's maxOutputTokens (an adapter may raise it to its own floor). */
  maxOutputTokens?: number;
}

export interface ChatUsage {
  /** Included in outputTokens. Never bill these tokens twice. */
  thoughtsTokens?: number;
  inputTokens: number;
  outputTokens: number;
  /** Input tokens read from a provider cache (billed lower). */
  cachedTokens: number;
  /** Input tokens written into a provider cache (Claude). */
  cacheWriteTokens: number;
}

export const NO_CHAT_USAGE: ChatUsage = { inputTokens: 0, outputTokens: 0, cachedTokens: 0, cacheWriteTokens: 0 };

export interface ChatAnswer {
  text: string;
  toolCalls: ToolCall[];
  /** 'end_turn' | 'max_tokens' | 'tool_use' | 'refusal' | ... */
  stopReason: string;
  /** The model that answered. */
  model: string;
  usage: ChatUsage;
  /** The visible text parts as received, before they were joined into `text` (google adapter). */
  textParts?: string[];
}

export type AdapterErrorCode = 'model_error' | 'model_timeout' | 'model_refused' | 'unsupported';

/** Google's error.status word (RESOURCE_EXHAUSTED, UNAVAILABLE, ...): the only text ever kept from an error body. */
export const UPSTREAM_REASON_RE = /^[A-Z_]{3,40}$/;

/**
 * Why an upstream call failed, safe to log and report: the HTTP status number (0 = network failure, no answer)
 * and the provider's status word when it is one. Never the body, the prompt, the answer or the key.
 */
export interface AdapterErrorDetail {
  status?: number;
  reason?: string;
}

/** A failed adapter call. `usage` = what may have been billed (all zero when nothing was). */
export class AdapterError extends Error {
  readonly status?: number;
  readonly reason?: string;
  constructor(
    readonly code: AdapterErrorCode,
    readonly usage: ChatUsage = NO_CHAT_USAGE,
    detail: AdapterErrorDetail = {},
  ) {
    // The message stays the code alone: nothing else ever reaches a message.
    super(code);
    if (detail.status !== undefined && Number.isInteger(detail.status) && detail.status >= 0 && detail.status <= 999) this.status = detail.status;
    if (detail.reason !== undefined && UPSTREAM_REASON_RE.test(detail.reason)) this.reason = detail.reason;
  }
}

/** "HTTP 429 RESOURCE_EXHAUSTED", "network", or null when the error carries no status. */
export function adapterErrorDetailText(e: { status?: number; reason?: string }): string | null {
  if (e.status === undefined) return null;
  if (e.status === 0) return 'network';
  return `HTTP ${e.status}${e.reason !== undefined && UPSTREAM_REASON_RE.test(e.reason) ? ` ${e.reason}` : ''}`;
}

export interface ChatAdapter {
  readonly provider: ProviderName;
  /** Tiers this adapter can honour (a route naming another one is refused when the routes are loaded). */
  readonly tiers: readonly Tier[];
  /** `endpoint` = the target's AI_ENDPOINTS name (openai_compat); the other adapters ignore it. */
  complete(model: string, options: RouteOptions, req: ChatRequest, signal: AbortSignal, endpoint?: string): Promise<ChatAnswer>;
}

// ---- named endpoints (AI_ENDPOINTS) ----------------------------------------------------------------

export const ENDPOINT_KINDS = ['self_hosted', 'provider'] as const;
export type EndpointKind = (typeof ENDPOINT_KINDS)[number];

/** One declared OpenAI-compatible endpoint. The key itself is never here: only the NAME of its variable. */
export interface Endpoint {
  name: string;
  /** https base URL up to and including the API version path (e.g. https://llm.example/v1). */
  baseUrl: string;
  /** The environment variable holding the key, read at call time (never logged). */
  apiKeyEnv: string;
  kind: EndpointKind;
  /** The endpoint keeps nothing (no prompt or answer retention). A fallback never goes from true to false. */
  zeroRetention: boolean;
  /** Per-call timeout in ms (default 25 000: the agent's per-model-call budget). */
  timeoutMs?: number;
}

export type EndpointTable = ReadonlyMap<string, Endpoint>;
