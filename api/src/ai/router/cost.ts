// Cost estimate and the usage log line. The log line carries counts, names and codes ONLY: never a
// prompt, an answer, a tool argument, a document or a key (a test checks it).
import type { Price } from './routes.js';
import type { ChatUsage, WorkflowName } from './types.js';

/** USD for one call at the table's price; null when the model has no known price. Cached input is billed
 * at the cached price, cache writes at the write price, the rest of the input at the input price. */
export function estimateCostUsd(prices: Record<string, Price>, model: string, u: ChatUsage): number | null {
  const p = prices[model];
  if (!p) return null;
  const plainIn = Math.max(0, u.inputTokens - u.cachedTokens - u.cacheWriteTokens);
  const usd = (plainIn * p.input + u.cachedTokens * p.cachedInput + u.cacheWriteTokens * (p.cacheWrite ?? p.input) + u.outputTokens * p.output) / 1_000_000;
  return Math.round(usd * 1_000_000) / 1_000_000;
}

/** 'repair' = the one re-ask of a structured call whose answer failed validation (structured.ts). */
export type Attempt = 'primary' | 'fallback' | 'escalation' | 'repair';

/** One line per model call. Nothing here can hold company text. */
export interface UsageRecord {
  thoughtsTokens?: number;
  workflow: WorkflowName;
  provider: string;
  model: string;
  /** The AI_ENDPOINTS name (openai_compat only; absent otherwise). A name, never a URL or a key. */
  endpoint?: string;
  attempt: Attempt;
  /** 'ok' or an error code. */
  outcome: string;
  /** Why the router moved on (fallback / escalation reason code), when it did. */
  reason: string | null;
  /** A failed attempt only: the upstream HTTP status (0 = no answer, network) when the adapter knows it. */
  httpStatus?: number;
  /** A failed attempt only: the provider's status word (e.g. RESOURCE_EXHAUSTED), never any other body text. */
  upstreamReason?: string;
  inputTokens: number;
  outputTokens: number;
  cachedTokens: number;
  cacheWriteTokens: number;
  latencyMs: number;
  costUsd: number | null;
}

export type UsageLogger = (rec: UsageRecord) => void;

/** The usage line for a pino-like logger: event name + the record, nothing else. */
export function pinoUsageLogger(log: { info(obj: object, msg: string): void }): UsageLogger {
  return (rec) => log.info({ ...rec }, 'ai_router_usage');
}
