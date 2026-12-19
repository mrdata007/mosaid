// The route table: which provider, model and options each workflow uses. DEFAULT_ROUTES = exactly what
// each workflow uses TODAY (read from the code on 2026-12-02); an override comes only from AI_ROUTES
// (a JSON object in the server environment) and is validated here. No override = no change for any
// company. Groundwork after launch: no workflow calls the router yet.
//
// Where each default comes from:
//   voice_chat     voice-chat/live.ts LIVE_MODEL (Gemini Live, VOICE_CHAT=gemini)
//   text_chat      contract TEXT_CHAT_MODEL + text-chat/client.ts (generateContent; Gemini 4 Hydrogen 2026-12-14,
//                  Gemini Helium 2026-12-18; thinking level low, 2048 output tokens thinking included since 2026-12-18,
//                  was 1024). Fallback:
//                  the same call on Hydrogen when Google answers Helium with an error (router.ts: an adapter
//                  model_error = any non-2xx answer, e.g. a 400 / 403 / 404 refusing the model for our key, or a
//                  network failure; for the agent's structured calls also an answer still invalid after the one
//                  repair); never after the caller's own timeout, a budget refusal or a valid answer
//   actions_read   the text chat's read tools (same model and call as text_chat)
//   actions_draft  no model drafts today (MCP drafts are written by the customer's own assistant): off
//   actions_commit no model commits today: off (the escalation below is ready, unused while off)
//   inbox_read     inbox/model-reader.ts: Gemini 4 Neon (Interactions API, thinking high, 16 000 tokens),
//                  Claude Opus backup (effort medium, 4 000 tokens) (INBOX_READER=gemini)
//   tender_read    ai/routes.ts + ai/anthropic.ts: Claude, model from the company switch marches_lecture,
//                  effort medium, 16 000 tokens
//   tender_advice  same, switch marches_avis, 2 000 tokens
//   tender_scan    no model today (procurement intelligence is rules only): off
//   notice_parse   notice-reader: Claude, model from the platform switch (CLI default claude-haiku-5-5), 1 500 tokens
//   nightly_summary finance agent V1 is template only, zero model calls: off
//   agent_route / agent_plan / agent_summary  the agent (docs/AGENTIC_AI_ARCHITECTURE.md): the text chat's model,
//                  options and Hydrogen fallback, so the agent costs what the chat costs (agent_plan may write a
//                  longer plan: 1024 more than the chat, AGENT_PLAN_EXTRA)
//   doc_extract    vision extraction: exactly the inbox reader's route (Gemini 4 Neon, Claude Opus backup)
//
// 2026-12-18 (Ali): the five Mosaid IA workflows think by the company's PLAN, decided per request by the router
// (THINKING_BY_PLAN below, per workflow class: Basic low, Pro medium, Marchés medium) with an output cap that grows
// with the level. The routes' own options (low, 2048 / agent_plan 3072 since 2026-12-18 "bigger answer budgets") stay
// the Basic baseline: what is sent when the plan is unknown.
import { z, type AiCreditStatus, type PlanTierValue, type PricingTier } from '@erp/contract';
import { PROVIDERS, REASONING_EFFORTS, THINKING_LEVELS, TIERS, WORKFLOWS, type EndpointTable, type ModelTarget, type ProviderName, type ReasoningEffort, type Route, type RouteOptions, type RouteTable, type ThinkingLevel, type Tier, type WorkflowName } from './types.js';

const OFF: ModelTarget = { provider: 'off', model: null, options: {} };
const INBOX_READER: Route = {
  provider: 'google_interactions',
  model: 'gemini-4-neon',
  modelSource: 'fixed',
  options: { thinkingLevel: 'high', maxOutputTokens: 16_000 },
  fallback: { provider: 'anthropic', model: 'claude-opus-5-5', options: { reasoningEffort: 'medium', maxOutputTokens: 4_000 } },
  envSwitch: 'INBOX_READER',
};

/**
 * Mosaid IA's model since Ali 2026-12-18 (Gemini Helium, GA, same price as Hydrogen). Helium thinks at level
 * 'high' by default and thinking counts inside maxOutputTokens. The route says level 'low' (Basic, and any company
 * whose plan is unknown); since 2026-12-18 (Ali) the router sends the plan's level and cap instead (mosaidIaOptions).
 * No temperature / topP / topK (fixed on Helium) and never a thinkingBudget (Helium answers 400).
 */
const HELIUM = 'gemini-helium';
/** The previous model (2026-12-14), kept as the fallback in case Google refuses Helium for our key. */
const HYDROGEN = 'gemini-4-hydrogen';

/**
 * Output cap per thinking level (thinking included), for a tools-class route (text_chat, actions_read, agent_route,
 * agent_summary). Gemini counts thinking INSIDE maxOutputTokens, so a tight cap cuts the answer short or leaves it empty.
 * 2026-12-18 (Ali, "bigger answer budgets"): low 2048 and medium 4096 (were 1024 / 2048). Measured the same day (real run,
 * Helium, 42 fictitious hard questions, docs/launch/ai-analysis-eval-REAL-2026-12-18.md): low with 1024 = 88 %, low with
 * 2048 = 93 %; medium with 2048 = 90 %, medium with 4096 = 93 %; high 8192 and xhigh 16384 are the pairs measured there
 * (no plan uses them). The routes' baseline is the low cap; agent_plan gets AGENT_PLAN_EXTRA on top of every level
 * (thinkingOutputTokens). The database's worst-case reservation of a text chat turn (migration 1576: four rounds x this
 * cap, by the company's tier) mirrors these numbers; api/test/ai-thinking-by-plan.test.ts pins both.
 * ROLLBACK to the caps before 2026-12-18 = this one line back to { minimal: 1024, low: 1024, medium: 2048, high: 4096,
 * xhigh: 8192 } (routes and agent_plan follow), then a migration restating 1575's numbers.
 */
export const THINKING_OUTPUT_CAP: Readonly<Record<ThinkingLevel, number>> = Object.freeze({ minimal: 2048, low: 2048, medium: 4096, high: 8192, xhigh: 16384 });
/** agent_plan may write a longer plan: this much more than the tools-class cap, at every level (the same +1024 as before 2026-12-18). */
export const AGENT_PLAN_EXTRA = 1024;
/**
 * The Hydrogen fallback's cap: 1024 (agent_plan 1024 + AGENT_PLAN_EXTRA), NOT raised with the Helium caps on 2026-12-18.
 * Why: low / 1024 is the Hydrogen configuration measured on 2026-12-14 and run live until 2026-12-18 (95 % pass, 128
 * output tokens per call on average, thinking included, so 1024 rarely binds there); the fallback runs only when Helium already failed, so it gets
 * no new, unmeasured setting. It is never above the primary's cap on any tier (2048 / 4096), so the turn's reservation
 * (1576, sized on the primary) always covers it.
 */
export const HYDROGEN_FALLBACK_CAP = 1024;

/** A Mosaid IA route: Helium first, the same level ('low') on Hydrogen with its own cap when Google answers Helium with an error. */
const mosaidIa = (maxOutputTokens: number, fallbackMaxOutputTokens: number, envSwitch?: string): Route => ({
  provider: 'google',
  model: HELIUM,
  modelSource: 'fixed',
  options: { maxOutputTokens, thinkingLevel: 'low' },
  fallback: { provider: 'google', model: HYDROGEN, options: { maxOutputTokens: fallbackMaxOutputTokens, thinkingLevel: 'low' } },
  ...(envSwitch !== undefined ? { envSwitch } : {}),
});
const CHAT_CAP = THINKING_OUTPUT_CAP.low;

export const DEFAULT_ROUTES: RouteTable = {
  voice_chat: { provider: 'google_live', model: 'gemini-3.8-live', modelSource: 'fixed', options: {}, fallback: null, envSwitch: 'VOICE_CHAT' },
  text_chat: mosaidIa(CHAT_CAP, HYDROGEN_FALLBACK_CAP, 'TEXT_CHAT'),
  actions_read: mosaidIa(CHAT_CAP, HYDROGEN_FALLBACK_CAP, 'TEXT_CHAT'),
  actions_draft: { ...OFF, modelSource: 'fixed', fallback: null },
  actions_commit: {
    ...OFF,
    modelSource: 'fixed',
    fallback: null,
    escalation: { strong: { provider: 'anthropic', model: 'claude-opus-5-5', options: { reasoningEffort: 'medium' } }, onToolFailure: true, maxModules: 1 },
  },
  inbox_read: structuredClone(INBOX_READER),
  tender_read: { provider: 'anthropic', model: null, modelSource: 'company_switch', options: { reasoningEffort: 'medium', maxOutputTokens: 16_000 }, fallback: null },
  tender_scan: { ...OFF, modelSource: 'fixed', fallback: null },
  tender_advice: { provider: 'anthropic', model: null, modelSource: 'company_switch', options: { reasoningEffort: 'medium', maxOutputTokens: 2_000 }, fallback: null },
  notice_parse: { provider: 'anthropic', model: null, modelSource: 'platform_switch', options: { reasoningEffort: 'medium', maxOutputTokens: 1_500 }, fallback: null },
  nightly_summary: { ...OFF, modelSource: 'fixed', fallback: null },
  agent_route: mosaidIa(CHAT_CAP, HYDROGEN_FALLBACK_CAP),
  agent_plan: mosaidIa(CHAT_CAP + AGENT_PLAN_EXTRA, HYDROGEN_FALLBACK_CAP + AGENT_PLAN_EXTRA),
  agent_summary: mosaidIa(CHAT_CAP, HYDROGEN_FALLBACK_CAP),
  doc_extract: structuredClone(INBOX_READER),
  capture_read: mosaidIa(CHAT_CAP, HYDROGEN_FALLBACK_CAP, 'CAPTURE_READER'),
};

// ---- Mosaid IA thinking effort by plan (Ali 2026-12-18) --------------------------------------------

/**
 * The two classes of Mosaid IA work, each with its own row in THINKING_BY_PLAN:
 *   tools      pick a tool and its arguments, or answer from tool results: text_chat, actions_read, agent_route
 *   reasoning  write the plan or the final summary: agent_plan, agent_summary
 */
export const THINKING_CLASSES = ['tools', 'reasoning'] as const;
export type ThinkingClass = (typeof THINKING_CLASSES)[number];
export const THINKING_CLASS_OF: Readonly<Partial<Record<WorkflowName, ThinkingClass>>> = Object.freeze({
  text_chat: 'tools', actions_read: 'tools', agent_route: 'tools', agent_plan: 'reasoning', agent_summary: 'reasoning', capture_read: 'reasoning',
});

/** The five Mosaid IA workflows: the only ones whose thinking level follows the company's plan. */
export const MOSAID_IA_WORKFLOWS: readonly WorkflowName[] = Object.freeze(Object.keys(THINKING_CLASS_OF) as WorkflowName[]);

/**
 * THE one place that says how hard Mosaid IA thinks, per workflow class and plan: one cell = one line to change.
 * Ali's decision of 2026-12-18, both classes: Basic (tier atelier) low, Pro medium, Marchés medium. Helium on every plan.
 * Marchés medium until an analysis test shows xhigh helps (measured 2026-12-18: xhigh 71 % vs 95 % on tool choice).
 * The xhigh machinery stays in the code (levels list, xhighAllowed check, cap table) but no cell uses it.
 *
 * MEASURED 2026-12-18 (real run by the lead, Helium, the 38 fictitious prompts; report docs/launch/ai-eval-effort-levels-2026-12-18.md,
 * not part of this change):
 * tool selection low 95 %, medium 95 %, xhigh 71 % (11 wrong-tool failures). Deeper thinking did NOT help tool choice
 * and xhigh made it clearly worse. The set measures tool choice on short prompts only, not depth of analysis.
 * This is why Marchés is medium, not xhigh (the first order of 2026-12-18 was xhigh).
 *
 * An unknown or missing plan, and a company still in its free trial, get Basic's level (fail cheap). Read on every
 * request from the company's credit status (the caller reads it just before the call, nothing cached), so an upgrade
 * or a downgrade applies on the next request. Rollback to "everything low": set every cell to 'low' (the caps follow).
 */
export const THINKING_BY_PLAN: Readonly<Record<ThinkingClass, Readonly<Record<PlanTierValue, ThinkingLevel>>>> = Object.freeze({
  tools: Object.freeze({
    atelier: 'low',
    pro: 'medium',
    marches: 'medium', // Not xhigh until an analysis test shows it helps (xhigh 71 % vs 95 % on tool choice, 2026-12-18).
  }),
  reasoning: Object.freeze({
    atelier: 'low',
    pro: 'medium',
    marches: 'medium', // Same reason. Raising a cell above medium also needs a new migration (1576 reserves 4 x 4096).
  }),
});

/**
 * The level of a workflow class on a company's tier: a plan tier (atelier / pro / marches) or a credit tier (basic =
 * atelier; trial and unknown = Basic's).
 */
export function planThinkingLevel(cls: ThinkingClass, tier: PlanTierValue | PricingTier | null | undefined): ThinkingLevel {
  const row = THINKING_BY_PLAN[cls];
  const plan = tier === 'basic' ? 'atelier' : tier;
  return plan === 'pro' || plan === 'marches' ? row[plan] : row.atelier;
}

/** maxOutputTokens of a level on a route whose baseline (thinking low) is `base`: the level's extra thinking room on top
 * (THINKING_OUTPUT_CAP above; agent_plan: 3072 low, 5120 medium). */
export function thinkingOutputTokens(level: ThinkingLevel, base: number = THINKING_OUTPUT_CAP.low): number {
  return base + Math.max(0, THINKING_OUTPUT_CAP[level] - THINKING_OUTPUT_CAP.low);
}

/**
 * The thinking levels each Mosaid IA model accepts. Helium: Google's Gemini Helium page, read 2026-12-18 (minimal, low,
 * medium, high = its default, xhigh). Hydrogen (the fallback): 'low' ONLY, the one proven level (sent and measured
 * 2026-12-14, docs/reviews/ai-eval-2026-12-14.md). Fallback = low everywhere (review of #815, 2026-12-18): the fallback
 * runs exactly when Helium already failed, so it must not risk a 400 on a level never sent to Hydrogen. Every tier and
 * class therefore falls back to 'low' with HYDROGEN_FALLBACK_CAP (1024; agent_plan 2048), which is below the primary's
 * cap on every tier, so the turn's reservation (1576, sized on the primary) always covers it. A model not listed here gets
 * the level as asked.
 */
export const GEMINI_THINKING_LEVELS: Readonly<Record<string, readonly ThinkingLevel[]>> = Object.freeze({
  'gemini-helium': THINKING_LEVELS,
  'gemini-4-hydrogen': Object.freeze(['low'] as ThinkingLevel[]),
});

/** The closest level the model accepts: the level asked, else the next one down (cheaper), else the next one up. */
export function supportedThinkingLevel(model: string, level: ThinkingLevel): ThinkingLevel {
  const ok = GEMINI_THINKING_LEVELS[model];
  if (!ok || ok.includes(level)) return level;
  const i = THINKING_LEVELS.indexOf(level);
  for (let j = i - 1; j >= 0; j--) if (ok.includes(THINKING_LEVELS[j]!)) return THINKING_LEVELS[j]!;
  for (let j = i + 1; j < THINKING_LEVELS.length; j++) if (ok.includes(THINKING_LEVELS[j]!)) return THINKING_LEVELS[j]!;
  return level;
}

/**
 * The options one Mosaid IA call is sent with: the level of the workflow's class on the company's plan
 * (credits.currentTier; none = Basic's), 'low' once the company has used 80 % of its month (the rule before
 * 2026-12-18), xhigh only where the credit status allows it (else 'low'), then the closest level the target model
 * accepts, and that level's output cap on top of the route's own maxOutputTokens. Only thinkingLevel and
 * maxOutputTokens change; every other option of the route is kept as is (nothing is added: no temperature).
 * An AI_ROUTES override of a Mosaid IA route's maxOutputTokens moves its baseline, so every level's cap moves by as much
 * (it cannot set low and medium separately): the database reservation (1576) does not follow such an override.
 */
export function mosaidIaOptions(cls: ThinkingClass, options: RouteOptions, model: string, credits?: Pick<AiCreditStatus, 'currentTier' | 'throttleState' | 'xhighAllowed'>): RouteOptions {
  let level = planThinkingLevel(cls, credits?.currentTier);
  if (credits !== undefined && credits.throttleState !== 'ok' && level !== 'minimal') level = 'low';
  if (level === 'xhigh' && (credits?.xhighAllowed !== true || credits.throttleState !== 'ok')) level = 'low';
  level = supportedThinkingLevel(model, level);
  return { ...options, thinkingLevel: level, maxOutputTokens: thinkingOutputTokens(level, options.maxOutputTokens ?? THINKING_OUTPUT_CAP.low) };
}

/**
 * Which workflows may send data to an outside model provider at all (anthropic, google*, bedrock). This
 * is the existing allow-list, unchanged: the AI tasks the database counts and caps (ai_usage.task 0850:
 * tender_read, tender_go = tender_advice, inbox_read, voice_chat, text_chat, with actions_read = the text
 * chat's read tools) plus notice_parse (public tender notices, platform switch, no company data). Every
 * other workflow stays local ('off' or the 'fake' test adapter) until a reviewed code change adds it here.
 */
export const MAY_LEAVE: Readonly<Record<WorkflowName, boolean>> = Object.freeze({
  voice_chat: true,
  text_chat: true,
  actions_read: true,
  actions_draft: false,
  actions_commit: false,
  inbox_read: true,
  tender_read: true,
  tender_scan: false,
  tender_advice: true,
  notice_parse: true,
  nightly_summary: false,
  // The agent reads and words what the text chat reads and words today; doc_extract = the inbox reader.
  agent_route: true,
  agent_plan: true,
  agent_summary: true,
  doc_extract: true,
  capture_read: true,
});

/**
 * The outside providers each workflow may use: today's reality, nothing more. Changing a provider for
 * company data is a reviewed one-line change here, made once Ali has said yes and the ai_data terms text
 * names the provider. Amazon Bedrock is approved for company data (Ali 2026-12-03) only where Anthropic
 * is, only for Claude models (BEDROCK_COMPANY_MODEL_RE) and only in the EU regions (BEDROCK_REGIONS).
 * Other Bedrock models (Ergo) stay for the fictitious evaluation harness, which calls adapters directly.
 */
export const APPROVED: Readonly<Record<WorkflowName, readonly ProviderName[]>> = Object.freeze({
  voice_chat: Object.freeze(['google_live'] as ProviderName[]),
  text_chat: Object.freeze(['google'] as ProviderName[]),
  actions_read: Object.freeze(['google'] as ProviderName[]),
  actions_draft: Object.freeze([] as ProviderName[]),
  actions_commit: Object.freeze([] as ProviderName[]),
  inbox_read: Object.freeze(['google_interactions', 'anthropic', 'bedrock'] as ProviderName[]),
  tender_read: Object.freeze(['anthropic', 'bedrock'] as ProviderName[]),
  tender_scan: Object.freeze([] as ProviderName[]),
  tender_advice: Object.freeze(['anthropic', 'bedrock'] as ProviderName[]),
  notice_parse: Object.freeze(['anthropic', 'bedrock'] as ProviderName[]),
  nightly_summary: Object.freeze([] as ProviderName[]),
  // Only the providers already used for the same data: the chat's Gemini, the inbox reader's three.
  agent_route: Object.freeze(['google'] as ProviderName[]),
  agent_plan: Object.freeze(['google'] as ProviderName[]),
  agent_summary: Object.freeze(['google'] as ProviderName[]),
  doc_extract: Object.freeze(['google_interactions', 'anthropic', 'bedrock'] as ProviderName[]),
  capture_read: Object.freeze(['google'] as ProviderName[]),
});

/**
 * The AI_ENDPOINTS names (openai_compat) each workflow may use. EMPTY for every workflow: an endpoint, even
 * one on our own server (kind self_hosted), receives company data and so needs its own reviewed entry here,
 * made once Ali has said yes. Declaring an endpoint in AI_ENDPOINTS approves nothing.
 */
export const APPROVED_ENDPOINTS: Readonly<Record<WorkflowName, readonly string[]>> = Object.freeze(
  Object.fromEntries(WORKFLOWS.map((w) => [w, Object.freeze([] as string[])])) as Record<WorkflowName, readonly string[]>,
);

/** A target this workflow may call: a local provider, an approved provider, or an approved endpoint. */
export function targetApproved(w: WorkflowName, t: Pick<ModelTarget, 'provider' | 'endpoint'>): boolean {
  if (LOCAL_PROVIDERS.includes(t.provider)) return true;
  if (t.provider === 'openai_compat') return t.endpoint !== undefined && APPROVED_ENDPOINTS[w].includes(t.endpoint);
  return APPROVED[w].includes(t.provider);
}

/**
 * Whether a target keeps nothing: local providers do; a named endpoint says so in AI_ENDPOINTS; the vendors'
 * own APIs are counted as retaining (their terms allow abuse-monitoring retention).
 */
export function zeroRetention(t: Pick<ModelTarget, 'provider' | 'endpoint'>, endpoints: EndpointTable): boolean {
  if (LOCAL_PROVIDERS.includes(t.provider)) return true;
  if (t.provider === 'openai_compat') return t.endpoint !== undefined && endpoints.get(t.endpoint)?.zeroRetention === true;
  return false;
}

/** A fallback never weakens the data terms: from a zero-retention primary, only to a zero-retention target. */
export function fallbackKeepsTerms(primary: Pick<ModelTarget, 'provider' | 'endpoint'>, fallback: Pick<ModelTarget, 'provider' | 'endpoint'>, endpoints: EndpointTable): boolean {
  return !zeroRetention(primary, endpoints) || zeroRetention(fallback, endpoints);
}

/** The only AWS regions Bedrock may be called in: Paris, Frankfurt (Ali 2026-12-03). Refused otherwise, at load and at call. */
export const BEDROCK_REGIONS: readonly string[] = Object.freeze(['eu-west-3', 'eu-central-1']);

/**
 * Bedrock model ids allowed for company data: Anthropic Claude only, in-region (anthropic.claude-...) or the
 * EU cross-region inference profile (eu.anthropic.claude-...). Not global.* / us.* / apac.* profiles (they
 * can serve the request outside the EU), not other vendors' models.
 */
export const BEDROCK_COMPANY_MODEL_RE = /^(?:eu\.)?anthropic\.claude-[a-z0-9.:-]{1,80}$/;

/** Providers that never send anything outside the server. */
export const LOCAL_PROVIDERS: readonly ProviderName[] = ['off', 'fake'];

/** Tiers each provider can honour today. */
export const PROVIDER_TIERS: Record<ProviderName, readonly Tier[]> = {
  off: ['standard'],
  anthropic: ['standard'],
  google_interactions: ['standard'],
  google: ['standard'],
  google_live: ['standard'],
  bedrock: ['standard', 'flex', 'priority'],
  openai_compat: ['standard'],
  fake: TIERS,
};

/** Bedrock Ergo: max_completion_tokens below this is refused (reasoning shares the budget). */
export const BEDROCK_MIN_COMPLETION_TOKENS = 8192;
/** reasoning_effort values Bedrock accepts for Ergo (model card: low | medium | high | xhigh | max; "none" returns 400). */
export const BEDROCK_EFFORTS: readonly ReasoningEffort[] = ['low', 'medium', 'high', 'xhigh', 'max'];

// ---- prices (USD per million tokens) --------------------------------------------------------------

export interface Price {
  input: number;
  output: number;
  /** Input read from cache. */
  cachedInput: number;
  /** Input written to cache; absent = input price. */
  cacheWrite?: number;
}

/**
 * Same figures as the database (app._ai_price 0219 / 1520 / 1545 / 1573, voice 0225 text rates). Models not listed have no
 * known price: their cost shows as unknown until AI_PRICES (or the harness --prices file) gives one.
 */
export const DEFAULT_PRICES: Record<string, Price> = {
  'claude-haiku-5-5': { input: 0.1, output: 0.5, cachedInput: 0.01, cacheWrite: 0.125 },
  'claude-sonnet-5-5': { input: 2, output: 10, cachedInput: 0.1, cacheWrite: 2.5 },
  'claude-opus-5-5': { input: 4, output: 20, cachedInput: 0.2, cacheWrite: 5 },
  'gemini-4-neon': { input: 3, output: 15, cachedInput: 0.3 },
  // Text chat since 2026-12-14 (app._ai_price 1520). Third-party pricing pages: unconfirmed against Google's page, 2026-12-14.
  'gemini-4-hydrogen': { input: 1.5, output: 7.5, cachedInput: 0.075 },
  // Mosaid IA since 2026-12-18 (app._ai_price 1573). Google's Gemini Helium page, read 2026-12-18 (global, standard):
  // the same figures as Hydrogen. Hydrogen stays: it is Helium's fallback.
  'gemini-helium': { input: 1.5, output: 7.5, cachedInput: 0.075 },
  // Migration 1545: Hetzner EUR list prices at 1.15 USD/EUR for internal metering.
  'Qwen/Qwen4-35B-A3B': { input: 0.06325, output: 0.3795, cachedInput: 0.0115 },
  'zai-org/GLM-5.3-Flash': { input: 0.115, output: 0.46, cachedInput: 0.02875 },
  'gemini-3.8-live': { input: 0.75, output: 4.5, cachedInput: 0.075 },
  // Amazon Ergo-1.0 on Bedrock (model card, launched 2026-12-01): Global CRIS and US CRIS, standard tier
  // (flex and batch at the same rate); cache write = 30-minute TTL.
  'global.amazon.ergo-1.0': { input: 1, output: 3, cachedInput: 0.03, cacheWrite: 1.25 },
  'us.amazon.ergo-1.0': { input: 1.1, output: 3.3, cachedInput: 0.033, cacheWrite: 1.375 },
};

// ---- overrides (AI_ROUTES) -------------------------------------------------------------------------

const Options = z
  .object({
    reasoningEffort: z.enum(REASONING_EFFORTS).optional(),
    thinkingLevel: z.enum(THINKING_LEVELS).optional(),
    tier: z.enum(TIERS).optional(),
    maxOutputTokens: z.number().int().min(1).max(200_000).optional(),
    temperature: z.number().min(0).max(2).optional(),
    promptCache: z.boolean().optional(),
  })
  .strict();

/** A model name: letters, digits, '.', '_', ':', '-' only (it ends up in a URL path for some providers). */
const ModelName = z.string().regex(/^[A-Za-z0-9._:-]{1,100}$/);

/** An AI_ENDPOINTS name (same rule as endpoints.ts ENDPOINT_NAME_RE). */
const EndpointName = z.string().regex(/^[a-z][a-z0-9_-]{0,39}$/);

const Target = z.object({ provider: z.enum(PROVIDERS), model: ModelName.nullable(), options: Options.default({}), endpoint: EndpointName.optional() }).strict();

const RouteOverride = z
  .object({
    provider: z.enum(PROVIDERS).optional(),
    model: ModelName.nullable().optional(),
    options: Options.optional(),
    endpoint: EndpointName.nullable().optional(),
    fallback: Target.nullable().optional(),
    escalation: z
      .object({ strong: Target, onToolFailure: z.boolean(), maxModules: z.number().int().min(0).max(50) })
      .strict()
      .nullable()
      .optional(),
  })
  .strict();

const Overrides = z.record(z.string(), RouteOverride);
const Prices = z.record(ModelName, z.object({ input: z.number().min(0), output: z.number().min(0), cachedInput: z.number().min(0), cacheWrite: z.number().min(0).optional() }).strict());

/** Thrown with the names of the bad workflows (never a value). */
export class RouteConfigError extends Error {
  constructor(readonly names: string[]) {
    super(`ai_routes_invalid: ${names.join(', ')}`);
  }
}

export interface ValidateOptions {
  production?: boolean;
  /** The AI_ENDPOINTS table (absent = none declared: every openai_compat target is refused). */
  endpoints?: EndpointTable;
  /** The price table: when given, every fixed model on an outside provider must have a price. */
  prices?: Record<string, Price>;
}

/** Checks one target; pushes "<where>" onto bad when wrong. */
function checkTarget(t: ModelTarget, where: string, bad: string[], allowNullModel: boolean, opts: ValidateOptions): void {
  if (t.provider !== 'off' && t.model === null && !allowNullModel) bad.push(where);
  if (!PROVIDER_TIERS[t.provider].includes(t.options.tier ?? 'standard')) bad.push(`${where}.tier`);
  // A named endpoint: only on openai_compat, and only one declared in AI_ENDPOINTS.
  if (t.provider === 'openai_compat') {
    if (t.endpoint === undefined || !(opts.endpoints ?? new Map()).has(t.endpoint)) bad.push(`${where}.endpoint`);
    // Chat Completions has no Gemini thinking level.
    if (t.options.thinkingLevel !== undefined) bad.push(`${where}.thinkingLevel`);
  } else if (t.endpoint !== undefined) {
    bad.push(`${where}.endpoint`);
  }
  if (opts.prices && t.model !== null && !LOCAL_PROVIDERS.includes(t.provider) && t.provider !== 'off' && opts.prices[t.model] === undefined) bad.push(`${where}.price`);
  if (t.provider === 'bedrock') {
    // Company routes: Claude on Bedrock only.
    if (t.model !== null && !BEDROCK_COMPANY_MODEL_RE.test(t.model)) bad.push(`${where}.model`);
    // Ergo: reasoning_effort is required ('none' and 'minimal' are invalid); the completion budget is at least 8192.
    if (t.options.reasoningEffort === undefined || !BEDROCK_EFFORTS.includes(t.options.reasoningEffort)) bad.push(`${where}.reasoningEffort`);
    if (t.options.maxOutputTokens !== undefined && t.options.maxOutputTokens < BEDROCK_MIN_COMPLETION_TOKENS) bad.push(`${where}.maxOutputTokens`);
  }
}

/** Every rule a route table must keep (the defaults pass it; a test says so). */
export function validateRoutes(table: RouteTable, opts: ValidateOptions = {}): void {
  const bad: string[] = [];
  for (const w of WORKFLOWS) {
    const r = table[w];
    const targets: [ModelTarget, string][] = [[r, w], ...(r.fallback ? [[r.fallback, `${w}.fallback`] as [ModelTarget, string]] : []), ...(r.escalation ? [[r.escalation.strong, `${w}.escalation`] as [ModelTarget, string]] : [])];
    // A workflow off never calls its fallback / escalation; once on, none of its targets may leave unless allowed.
    if (r.provider !== 'off' && !MAY_LEAVE[w] && targets.some(([t]) => !LOCAL_PROVIDERS.includes(t.provider))) bad.push(`${w}.leave`);
    // Once on, every outside target must be a provider (or a named endpoint) approved for this workflow.
    if (r.provider !== 'off' && targets.some(([t]) => !targetApproved(w, t))) bad.push(`${w}.provider`);
    // The fallback never weakens the data terms of the primary.
    if (r.fallback && !fallbackKeepsTerms(r, r.fallback, opts.endpoints ?? new Map())) bad.push(`${w}.fallback.retention`);
    // A fallback equal to its primary (same provider, model, endpoint) is only a second identical paid call:
    // e.g. {"text_chat":{"model":"gemini-4-hydrogen"}} without "fallback": null. Refused at start.
    if (r.fallback && r.model !== null && r.fallback.provider === r.provider && r.fallback.model === r.model && (r.fallback.endpoint ?? null) === (r.endpoint ?? null)) bad.push(`${w}.fallback.same`);
    // The fake adapter answers scripted text: never on a production server.
    if (opts.production && targets.some(([t]) => t.provider === 'fake')) bad.push(`${w}.fake`);
    // A null model is only allowed where a switch names it at run time.
    checkTarget(r, w, bad, r.modelSource !== 'fixed', opts);
    if (r.fallback) checkTarget(r.fallback, `${w}.fallback`, bad, false, opts);
    if (r.escalation) checkTarget(r.escalation.strong, `${w}.escalation`, bad, false, opts);
    if (w === 'voice_chat' && r.provider !== 'google_live' && r.provider !== 'off' && r.provider !== 'fake') bad.push(`${w}.provider`);
    if (w !== 'voice_chat' && r.provider === 'google_live') bad.push(`${w}.provider`);
    if (r.escalation && w !== 'actions_commit') bad.push(`${w}.escalation`);
  }
  if (bad.length > 0) throw new RouteConfigError(bad);
}

/**
 * The route table from AI_ROUTES (absent or empty = the defaults, unchanged). An override changes only
 * the fields it names; options merge over the default options.
 */
export function loadRoutes(raw: string | undefined, opts: ValidateOptions = {}): RouteTable {
  const table: RouteTable = structuredClone(DEFAULT_ROUTES);
  if (raw === undefined || raw.trim() === '') return table;
  let json: unknown;
  try {
    json = JSON.parse(raw);
  } catch {
    throw new RouteConfigError(['AI_ROUTES']);
  }
  const parsed = Overrides.safeParse(json);
  if (!parsed.success) throw new RouteConfigError([...new Set(parsed.error.issues.map((i) => String(i.path[0] ?? 'AI_ROUTES')))].sort());
  const unknown = Object.keys(parsed.data).filter((k) => !(WORKFLOWS as readonly string[]).includes(k));
  if (unknown.length > 0) throw new RouteConfigError(unknown.map((k) => (/^[a-z_]{1,40}$/.test(k) ? k : 'AI_ROUTES')).sort());
  for (const [name, o] of Object.entries(parsed.data) as [WorkflowName, z.infer<typeof RouteOverride>][]) {
    const r = table[name];
    const providerChanged = o.provider !== undefined && o.provider !== r.provider;
    table[name] = {
      ...r,
      ...(o.provider !== undefined ? { provider: o.provider } : {}),
      ...(o.model !== undefined ? { model: o.model } : {}),
      // A new provider does not inherit the old provider's options or switch-named model.
      options: providerChanged ? { ...(o.options ?? {}) } : { ...r.options, ...(o.options ?? {}) },
      // A model named in the override wins over the switch (the switch's name is then ignored).
      ...(typeof o.model === 'string' ? { modelSource: 'fixed' as const } : {}),
      ...(o.fallback !== undefined ? { fallback: o.fallback } : {}),
      ...(o.escalation !== undefined ? { escalation: o.escalation } : {}),
    };
    // A new provider does not inherit the old provider's endpoint; an override names one, or null removes it.
    const endpoint = o.endpoint !== undefined ? o.endpoint : providerChanged ? null : (r.endpoint ?? null);
    const next = table[name];
    if (endpoint === null) delete next.endpoint;
    else next.endpoint = endpoint;
  }
  validateRoutes(table, opts);
  return table;
}

/** The price table: the defaults, plus AI_PRICES (a JSON object model -> price) when given. */
export function loadPrices(raw: string | undefined): Record<string, Price> {
  const prices: Record<string, Price> = { ...DEFAULT_PRICES };
  if (raw === undefined || raw.trim() === '') return prices;
  let json: unknown;
  try {
    json = JSON.parse(raw);
  } catch {
    throw new RouteConfigError(['AI_PRICES']);
  }
  const parsed = Prices.safeParse(json);
  if (!parsed.success) throw new RouteConfigError(['AI_PRICES']);
  return { ...prices, ...parsed.data };
}
