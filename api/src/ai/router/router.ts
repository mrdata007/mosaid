import type { AiCreditStatus } from '@erp/contract';
// The model router (the inference gateway): one call = one workflow name + a provider-neutral request. It
// picks the route (routes.ts), calls the adapter, tries the fallback once on a provider error or a timeout
// (or, for a structured call, an answer still invalid after its one repair: structured.ts), and for
// actions_commit escalates to the strong model (tool-call failure, or a plan over several modules).
// Every call is logged as one usage line (counts and codes only, cost.ts), and the answer carries its
// metering (provider, model, endpoint, tokens, time, fell back or not) for the caller to settle the budget.
// A model with no price is refused before any call (unpriced_model): its cost could not be settled.
//
// Privacy: the router never touches the database and never adds data to a request. The whole call runs
// inside aiChannel, so any transaction opened meanwhile (a tool the caller runs) is marked as an AI
// channel and the database wall (payroll, RH) applies as before. As a second belt, a request that
// declares a pay / RH tool is refused before any call. No retry beyond the one fallback / escalation
// (a retried call could be billed twice).
//
// Company rules, before EVERY attempt (primary, fallback, escalation), checked here and not left to
// each workflow: the caller's policy says the company's AI switch for the workflow is on (else no call
// at all), then reserves the company's budget for that attempt (app._ai_budget_reserve; false = over the
// cap, no call). A target outside the workflow's leave allow-list (routes.ts MAY_LEAVE) is never called.
//
// Thinking effort (Ali 2026-12-18): on the five Mosaid IA workflows the level and the output cap of every attempt
// (primary and fallback) come from the company's plan and the workflow's class (routes.ts THINKING_BY_PLAN, read from
// policy.credits on each call), not from the route; unknown plan = Basic's.
import { aiChannel } from '../channel.js';
import { estimateCostUsd, type Attempt, type UsageLogger } from './cost.js';
import { BEDROCK_COMPANY_MODEL_RE, fallbackKeepsTerms, LOCAL_PROVIDERS, MAY_LEAVE, mosaidIaOptions, targetApproved, THINKING_CLASS_OF, type Price } from './routes.js';
import { AdapterError, NO_CHAT_USAGE, type AdapterErrorCode, type ChatAdapter, type ChatAnswer, type ChatRequest, type ChatUsage, type EndpointTable, type ModelTarget, type ProviderName, type Route, type RouteTable, type ToolCall, type WorkflowName } from './types.js';

export type RouterErrorCode =
  | AdapterErrorCode
  | 'workflow_off'
  | 'not_a_completion'
  | 'model_unset'
  | 'no_adapter'
  | 'forbidden_tool'
  | 'ai_off'
  | 'budget_exceeded'
  | 'ai_data_not_accepted'
  | 'reserve_failed'
  | 'not_allowed_to_leave'
  | 'provider_not_approved'
  | 'unpriced_model'
  | 'invalid_model_output';

export class RouterError extends Error {
  constructor(
    readonly code: RouterErrorCode,
    /** Everything that may have been billed across attempts. */
    readonly usage: ChatUsage = NO_CHAT_USAGE,
  ) {
    super(code);
  }
}

/**
 * Tool names that would carry pay or RH data: never offered to a model, never in the conversation, never
 * accepted in an answer (the database wall stays the guard; this is a second belt). Word stems, any
 * separator or camelCase. Payments (payments.*, paiement_enregistrer: 'paie' not followed by 'ment') and
 * pay_basis stay allowed.
 */
export const FORBIDDEN_TOOL =
  /(?:paie(?!ment)|payroll|payslip|pay_?run|pay_?rubric|employee_?(?:pay|rib)|occasional_?pay|salair|salary|remunerat|cnss|(?:^|[^a-z])(?:dts|rh|hr|ir)(?:[^a-z]|$)|bulletin|conge|avance_?sal)/i;

/** Every tool name a request carries: declared tools, and tool calls / results already in the conversation. */
export function requestToolNames(req: ChatRequest): string[] {
  const names = (req.tools ?? []).map((t) => t.name);
  for (const m of req.messages) {
    for (const p of m.parts) {
      if (p.kind === 'toolCall') names.push(p.call.name);
      else if (p.kind === 'toolResult') names.push(p.name);
    }
  }
  return names;
}

/** One attempt the router is about to pay for. */
export interface PlannedAttempt {
  workflow: WorkflowName;
  provider: ProviderName;
  model: string;
  attempt: Attempt;
}

export type ReserveResult = 'ok' | 'budget_exceeded' | 'ai_data_not_accepted';

/** The company's rules for one call, read by the caller from the database just before (the router has no database). */
export interface CallPolicy {
  credits?: Pick<AiCreditStatus, 'currentTier' | 'throttleState' | 'xhighAllowed'>;
  /** The server switch AND the company's AI switch for this workflow are on. false = no model call at all. */
  aiOn: boolean;
  /**
   * Reserves the company's budget for one attempt (its monthly / per-workflow cap, worst case of that
   * model). Called before every paid attempt; anything but 'ok' = that attempt is not made.
   *
   * MUST be the database reservation (app._ai_budget_reserve through the workflow's begin function): the
   * 1131 ai_data terms wall lives there. No other implementation is allowed for a company workflow (tests
   * and the fictitious eval only). A throw is mapped from its message: ai_data_not_accepted,
   * ai_budget_exceeded, anything else = reserve_failed; never a model call, never a fallback.
   */
  reserve(a: PlannedAttempt): Promise<ReserveResult>;
}

export interface CompleteOptions {
  /** Required: no call without the company's switch and budget (see CallPolicy). */
  policy: CallPolicy;
  /** The model a switch names (company switch for tender_*, platform switch for notice_parse). */
  switchModel?: string | null;
  /** actions_commit: modules the plan is known to touch before the call. */
  plannedModules?: readonly string[];
  /** actions_commit: the answer must contain at least one tool call. */
  requireToolCall?: boolean;
  /** actions_commit: the caller's own check of one tool call (arguments shape); false = a failure. */
  checkToolCall?: (call: ToolCall) => boolean;
  /** The module of a tool name; default = the part before the first '_' or '.'. */
  moduleOf?: (toolName: string) => string;
  /**
   * Structured calls (structured.ts): checks an answer; null = valid, else the validation errors (sent back to
   * the model by `repair`, never logged). An answer still invalid after everything = invalid_model_output.
   */
  validate?: (answer: ChatAnswer) => string[] | null;
  /** The one repair request built from the invalid answer and its errors (at most one repair per call). */
  repair?: (req: ChatRequest, answer: ChatAnswer, errors: string[]) => ChatRequest;
}

/** One attempt as metered (failed ones included: they may have been billed). */
export interface AttemptMeter {
  thoughtsTokens?: number;
  cachedTokens?: number;
  cacheWriteTokens?: number;
  provider: ProviderName;
  model: string;
  endpoint: string | null;
  attempt: Attempt;
  /** 'ok' or an error code. */
  outcome: string;
  inputTokens: number;
  outputTokens: number;
  ms: number;
}

/** What the caller settles against the company's budget. Tokens = every attempt together. */
export interface Metering {
  /** The target that answered. */
  provider: ProviderName;
  model: string;
  endpoint: string | null;
  inputTokens: number;
  outputTokens: number;
  /** Wall time of the whole call, every attempt included. */
  ms: number;
  /** The answer came from the route's fallback target. */
  fellBack: boolean;
  attempts: AttemptMeter[];
}

export interface RoutedAnswer extends ChatAnswer {
  workflow: WorkflowName;
  provider: ProviderName;
  attempt: Attempt;
  /** Why the answer did not come from the primary ('provider_error', 'tool_failure', 'multi_module'), else null. */
  reason: string | null;
  /** Usage of every attempt together (what the workflow cost). */
  totalUsage: ChatUsage;
  metering: Metering;
}

export interface RouterDeps {
  routes: RouteTable;
  /** Narrows MAY_LEAVE (false = that workflow stays local). It can never widen it: MAY_LEAVE is the ceiling. */
  mayLeave?: Readonly<Record<WorkflowName, boolean>>;
  adapters: Partial<Record<ProviderName, ChatAdapter>>;
  prices: Record<string, Price>;
  log: UsageLogger;
  now?: () => number;
  /** The AI_ENDPOINTS table (openai_compat targets name one). Absent = none. */
  endpoints?: EndpointTable;
}

export interface ModelRouter {
  route(workflow: WorkflowName): Route;
  complete(workflow: WorkflowName, req: ChatRequest, signal: AbortSignal, opts: CompleteOptions): Promise<RoutedAnswer>;
}

const addUsage = (a: ChatUsage, b: ChatUsage): ChatUsage => ({
  inputTokens: a.inputTokens + b.inputTokens,
  outputTokens: a.outputTokens + b.outputTokens,
  ...(a.thoughtsTokens || b.thoughtsTokens ? { thoughtsTokens: (a.thoughtsTokens ?? 0) + (b.thoughtsTokens ?? 0) } : {}),
  cachedTokens: a.cachedTokens + b.cachedTokens,
  cacheWriteTokens: a.cacheWriteTokens + b.cacheWriteTokens,
});

export const defaultModuleOf = (name: string): string => name.split(/[._]/)[0] ?? name;

/** Distinct modules the tool calls (or the planned list) touch. */
export function modulesOf(names: readonly string[], moduleOf: (n: string) => string = defaultModuleOf): string[] {
  return [...new Set(names.map(moduleOf))];
}

export function createRouter(deps: RouterDeps): ModelRouter {
  return buildRouter(deps, false);
}

// Ali's 2026-12-16 synthetic evaluation only. A server route or an environment
// override cannot select this constructor. Never widen production approvals.
export function createSyntheticHetznerRouter(deps: RouterDeps): ModelRouter {
  if (process.env.NODE_ENV !== 'test' || process.env.TEST_DATABASE_URL) throw new Error('synthetic_only');
  const endpoint = deps.endpoints?.get('hetzner');
  if (!endpoint || endpoint.baseUrl !== 'https://inference.hetzner.com/v1' || endpoint.name !== 'hetzner' ||
      !endpoint.zeroRetention || endpoint.kind !== 'provider' || endpoint.apiKeyEnv !== 'AI_ENDPOINT_HETZNER_KEY') {
    throw new Error('evaluation_endpoint');
  }
  return buildRouter(deps, true);
}

function buildRouter(deps: RouterDeps, synthetic: boolean): ModelRouter {
  const now = deps.now ?? (() => Date.now());
  const endpoints: EndpointTable = deps.endpoints ?? new Map();
  const mayLeave = (w: WorkflowName): boolean => MAY_LEAVE[w] === true && deps.mayLeave?.[w] !== false;

  type BlockedCode = 'budget_exceeded' | 'ai_data_not_accepted' | 'reserve_failed' | 'not_allowed_to_leave' | 'provider_not_approved' | 'unpriced_model';
  /** Thrown before an attempt that must not be made (nothing billed by this attempt). */
  class Blocked extends Error {
    constructor(readonly code: BlockedCode) {
      super(code);
    }
  }

  const reserveOnce = async (policy: CallPolicy, a: PlannedAttempt): Promise<void> => {
    let r: unknown;
    try {
      r = await policy.reserve(a);
    } catch (e) {
      const msg = String((e as Error | undefined)?.message);
      throw new Blocked(/ai_data_not_accepted/.test(msg) ? 'ai_data_not_accepted' : /ai_budget_exceeded/.test(msg) ? 'budget_exceeded' : 'reserve_failed');
    }
    if (r !== 'ok') throw new Blocked(r === 'ai_data_not_accepted' ? 'ai_data_not_accepted' : 'budget_exceeded');
  };

  /** An answer offering a pay / RH tool call is refused on every route (never handed to the caller). */
  const guardAnswer = (a: ChatAnswer, spent: ChatUsage): void => {
    if (a.toolCalls.some((c) => FORBIDDEN_TOOL.test(c.name))) throw new RouterError('forbidden_tool', spent);
  };

  type Target = ModelTarget & { model: string };

  async function callOnce(workflow: WorkflowName, target: Target, attempt: Attempt, reason: string | null, req: ChatRequest, signal: AbortSignal, policy: CallPolicy, meters: AttemptMeter[]): Promise<ChatAnswer> {
    const adapter = deps.adapters[target.provider];
    if (!adapter) throw new AdapterError('unsupported');
    if (!LOCAL_PROVIDERS.includes(target.provider)) {
      if (!mayLeave(workflow)) throw new Blocked('not_allowed_to_leave');
      const approved = synthetic
        ? (workflow === 'agent_plan' || workflow === 'agent_summary' || workflow === 'agent_route') &&
          target.provider === 'openai_compat' && target.endpoint === 'hetzner'
        : targetApproved(workflow, target);
      if (!approved) throw new Blocked('provider_not_approved');
      // Bedrock for company data: Claude only (a switch-named model is checked here too).
      if (target.provider === 'bedrock' && !BEDROCK_COMPANY_MODEL_RE.test(target.model)) throw new Blocked('provider_not_approved');
      // A named endpoint must be declared (a hand-built route table is checked here too).
      if (target.provider === 'openai_compat' && (target.endpoint === undefined || !endpoints.has(target.endpoint))) throw new Blocked('provider_not_approved');
      // No price, no call: the cost could not be settled (the database refuses an unpriced model too).
      if (deps.prices[target.model] === undefined) throw new Blocked('unpriced_model');
    }
    const credits = policy.credits;
    const xhighRefused = (l: string | undefined) => l === 'xhigh' && (!credits?.xhighAllowed || credits.throttleState !== 'ok');
    const level = target.options.thinkingLevel;
    // A route configured for xhigh (an AI_ROUTES override) is still refused where xhigh is not allowed.
    if (credits?.throttleState === 'exhausted' || xhighRefused(level)) throw new Blocked('budget_exceeded');
    const thinkingClass = THINKING_CLASS_OF[workflow];
    if (target.provider === 'google' && thinkingClass !== undefined) {
      // The plan decides the level and the cap (never a temperature or a thinking budget: only these two change).
      target = { ...target, options: mosaidIaOptions(thinkingClass, target.options, target.model, credits) };
      if (xhighRefused(target.options.thinkingLevel)) throw new Blocked('budget_exceeded');
    } else if (target.provider === 'google' && credits) {
      const chat = workflow === 'text_chat' || workflow === 'actions_read' || workflow.startsWith('agent_');
      const limited = credits.currentTier === 'basic' || credits.currentTier === 'trial';
      const thinkingLevel = chat && credits.throttleState === 'warning_80' ? 'low'
        : limited && level === 'high' ? 'medium' : level ?? 'low';
      target = { ...target, options: { ...target.options, thinkingLevel } };
    }
    await reserveOnce(policy, { workflow, provider: target.provider, model: target.model, attempt });
    const started = now();
    const endpoint = target.provider === 'openai_compat' ? (target.endpoint ?? null) : null;
    const record = (outcome: string, u: ChatUsage, model: string, failure: AdapterError | null = null) => {
      const ms = Math.max(0, now() - started);
      meters.push({ provider: target.provider, model, endpoint, attempt, outcome, inputTokens: u.inputTokens, outputTokens: u.outputTokens, ms,
        ...(u.thoughtsTokens ? { thoughtsTokens: u.thoughtsTokens } : {}),
        ...(u.cachedTokens ? { cachedTokens: u.cachedTokens } : {}),
        ...(u.cacheWriteTokens ? { cacheWriteTokens: u.cacheWriteTokens } : {}) });
      deps.log({
        workflow,
        provider: target.provider,
        model,
        ...(endpoint !== null ? { endpoint } : {}),
        attempt,
        outcome,
        reason,
        ...(failure?.status !== undefined ? { httpStatus: failure.status } : {}),
        ...(failure?.reason !== undefined ? { upstreamReason: failure.reason } : {}),
        inputTokens: u.inputTokens,
        outputTokens: u.outputTokens,
        ...(u.thoughtsTokens ? { thoughtsTokens: u.thoughtsTokens } : {}),
        cachedTokens: u.cachedTokens,
        cacheWriteTokens: u.cacheWriteTokens,
        latencyMs: ms,
        costUsd: estimateCostUsd(deps.prices, model, u),
      });
    };
    try {
      const answer = await (endpoint !== null ? adapter.complete(target.model, target.options, req, signal, endpoint) : adapter.complete(target.model, target.options, req, signal));
      record('ok', answer.usage, answer.model);
      return answer;
    } catch (e) {
      const err = e instanceof AdapterError ? e : new AdapterError(signal.aborted ? 'model_timeout' : 'model_error');
      record(err.code, err.usage, target.model, err);
      throw err;
    }
  }

  const complete = aiChannel(async (workflow: WorkflowName, req: ChatRequest, signal: AbortSignal, opts: CompleteOptions): Promise<RoutedAnswer> => {
    const route = deps.routes[workflow];
    // No policy, or the company's switch off: nothing is called, nothing reserved.
    if (opts?.policy?.aiOn !== true) throw new RouterError('ai_off');
    const policy = opts.policy;
    if (route.provider === 'off') throw new RouterError('workflow_off');
    if (route.provider === 'google_live') throw new RouterError('not_a_completion');
    if (requestToolNames(req).some((n) => FORBIDDEN_TOOL.test(n))) throw new RouterError('forbidden_tool');
    const model = route.model ?? (route.modelSource !== 'fixed' && opts.switchModel ? opts.switchModel : null);
    if (model === null) throw new RouterError('model_unset');
    if (!deps.adapters[route.provider]) throw new RouterError('no_adapter');

    const started = now();
    const meters: AttemptMeter[] = [];
    const primary: Target = { provider: route.provider, model, options: route.options, ...(route.endpoint !== undefined ? { endpoint: route.endpoint } : {}) };
    const esc = route.escalation ?? null;
    const fallback = route.fallback;
    const moduleOf = opts.moduleOf ?? defaultModuleOf;
    let spent: ChatUsage = NO_CHAT_USAGE;
    let repairsLeft = opts.validate && opts.repair ? 1 : 0;

    const done = (a: ChatAnswer, t: ModelTarget, attempt: Attempt, reason: string | null): RoutedAnswer => ({
      ...a,
      workflow,
      provider: t.provider,
      attempt,
      reason,
      totalUsage: spent,
      metering: {
        provider: t.provider,
        model: a.model,
        endpoint: t.provider === 'openai_compat' ? (t.endpoint ?? null) : null,
        inputTokens: spent.inputTokens,
        outputTokens: spent.outputTokens,
        ms: Math.max(0, now() - started),
        fellBack: attempt === 'fallback' || (attempt === 'repair' && t === fallback),
        attempts: meters,
      },
    });

    /** One call on a target; every failure becomes a RouterError carrying everything spent so far. */
    const callTarget = async (t: ModelTarget, attempt: Attempt, reason: string, request: ChatRequest): Promise<ChatAnswer> => {
      if (t.model === null) throw new RouterError('model_unset', spent);
      if (!deps.adapters[t.provider]) throw new RouterError('no_adapter', spent);
      try {
        const a = await callOnce(workflow, { ...t, model: t.model }, attempt, reason, request, signal, policy, meters);
        spent = addUsage(spent, a.usage);
        guardAnswer(a, spent);
        return a;
      } catch (e) {
        if (e instanceof RouterError) throw e;
        if (e instanceof Blocked) throw new RouterError(e.code, spent);
        if (!(e instanceof AdapterError)) throw new RouterError('model_error', spent);
        spent = addUsage(spent, e.usage);
        throw new RouterError(e.code, spent);
      }
    };

    /** The fallback may be taken: one exists, the caller has not given up, and the data terms do not weaken. */
    const canFallBack = (): boolean => fallback !== null && !signal.aborted && fallbackKeepsTerms(primary, fallback, endpoints);

    /**
     * The answer of target t, checked when the call is structured: valid -> done; invalid -> the one repair on
     * the same target; still invalid (or the repair failed) -> the fallback once when allowed; else
     * invalid_model_output.
     */
    const settle = async (a: ChatAnswer, t: ModelTarget, attempt: Attempt, reason: string | null, mayFallBack: boolean): Promise<RoutedAnswer> => {
      const validate = opts.validate;
      if (!validate) return done(a, t, attempt, reason);
      const errors = validate(a);
      if (errors === null) return done(a, t, attempt, reason);
      if (repairsLeft > 0 && opts.repair && !signal.aborted) {
        repairsLeft--;
        try {
          const fixed = await callTarget(t, 'repair', 'invalid_output', opts.repair(req, a, errors));
          if (validate(fixed) === null) return done(fixed, t, 'repair', 'invalid_output');
        } catch (e) {
          // A refusal before the call (budget, approval, pay tool) is final; a provider error is one more failure.
          if (!(e instanceof RouterError) || !(['model_error', 'model_timeout', 'model_refused', 'unsupported'] as string[]).includes(e.code)) throw e;
        }
      }
      if (mayFallBack && fallback !== null && canFallBack()) {
        const fb = await callTarget(fallback, 'fallback', 'invalid_output', req);
        return settle(fb, fallback, 'fallback', 'invalid_output', false);
      }
      throw new RouterError('invalid_model_output', spent);
    };

    // A plan known to span several modules goes straight to the strong model.
    if (esc && esc.maxModules > 0 && opts.plannedModules && modulesOf(opts.plannedModules, (x) => x).length > esc.maxModules) {
      return settle(await callTarget(esc.strong, 'escalation', 'multi_module', req), esc.strong, 'escalation', 'multi_module', false);
    }

    let answer: ChatAnswer;
    try {
      answer = await callOnce(workflow, primary, 'primary', null, req, signal, policy, meters);
      spent = addUsage(spent, answer.usage);
    } catch (e) {
      // A refused primary (budget, leave rule, no price) is final: no fallback to get around it.
      if (e instanceof Blocked) throw new RouterError(e.code, spent);
      // An unknown error never reaches the fallback / escalation branch.
      if (!(e instanceof AdapterError)) throw new RouterError('model_error', spent);
      const err = e;
      spent = addUsage(spent, err.usage);
      const retryable = err.code === 'model_error' || err.code === 'model_timeout';
      // A caller that gave up (its own abort) gets no second paid call.
      if (retryable && !signal.aborted) {
        if (esc && esc.onToolFailure && (req.tools ?? []).length > 0) {
          return settle(await callTarget(esc.strong, 'escalation', 'tool_failure', req), esc.strong, 'escalation', 'tool_failure', false);
        }
        if (fallback !== null && canFallBack()) {
          return settle(await callTarget(fallback, 'fallback', 'provider_error', req), fallback, 'fallback', 'provider_error', false);
        }
      }
      throw new RouterError(err.code, spent);
    }
    guardAnswer(answer, spent);

    if (esc) {
      const declared = new Set((req.tools ?? []).map((t) => t.name));
      const toolFailure =
        answer.stopReason === 'tool_args_invalid' ||
        (opts.requireToolCall === true && answer.toolCalls.length === 0) ||
        answer.toolCalls.some((c) => !declared.has(c.name) || FORBIDDEN_TOOL.test(c.name) || (opts.checkToolCall ? !opts.checkToolCall(c) : false));
      if (esc.onToolFailure && toolFailure && !signal.aborted) {
        return settle(await callTarget(esc.strong, 'escalation', 'tool_failure', req), esc.strong, 'escalation', 'tool_failure', false);
      }
      if (esc.maxModules > 0 && modulesOf(answer.toolCalls.map((c) => c.name), moduleOf).length > esc.maxModules && !signal.aborted) {
        return settle(await callTarget(esc.strong, 'escalation', 'multi_module', req), esc.strong, 'escalation', 'multi_module', false);
      }
    }
    return settle(answer, primary, 'primary', null, true);
  });

  return {
    route: (w) => deps.routes[w],
    complete,
  };
}
