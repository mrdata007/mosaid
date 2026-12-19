// Mosaid IA thinking effort by plan (Ali 2026-12-18: Basic low, Pro medium, Marchés medium; xhigh unused): the map (workflow class x tier), the request body of each level
// (only maxOutputTokens + thinkingLevel), the caps ("bigger answer budgets", Ali 2026-12-18: low 2048, medium 4096; agent_plan
// 1024 more), the Hydrogen fallback level and cap, the database's worst-case reservation (migration 1576, restating 1575's
// helper) against the map, a downgrade / upgrade on the next request, and the pay wall / ai_data gate still in force.
// Fake fetch only: no network, no key, no cost.
import { readdirSync, readFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';
import { PLAN_TIERS, type AiCreditStatus } from '@erp/contract';
import { googleAdapter, type HttpFetch } from '../src/ai/router/adapters/google.js';
import { estimateCostUsd } from '../src/ai/router/cost.js';
import { createRouter, RouterError, type CallPolicy } from '../src/ai/router/router.js';
import {
  AGENT_PLAN_EXTRA, DEFAULT_PRICES, DEFAULT_ROUTES, GEMINI_THINKING_LEVELS, HYDROGEN_FALLBACK_CAP, MOSAID_IA_WORKFLOWS, planThinkingLevel, supportedThinkingLevel,
  THINKING_BY_PLAN, THINKING_CLASS_OF, THINKING_CLASSES, THINKING_OUTPUT_CAP, thinkingOutputTokens,
} from '../src/ai/router/routes.js';
import { THINKING_LEVELS, type ChatRequest, type ThinkingLevel, type WorkflowName } from '../src/ai/router/types.js';

type Credits = Pick<AiCreditStatus, 'currentTier' | 'throttleState' | 'xhighAllowed'>;
const BASIC: Credits = { currentTier: 'basic', throttleState: 'ok', xhighAllowed: false };
const PRO: Credits = { currentTier: 'pro', throttleState: 'ok', xhighAllowed: true };
const MARCHES: Credits = { currentTier: 'marches', throttleState: 'ok', xhighAllowed: true };
const TRIAL: Credits = { currentTier: 'trial', throttleState: 'ok', xhighAllowed: false };
const UNKNOWN: Credits = { currentTier: 'platinum' as never, throttleState: 'ok', xhighAllowed: true };

const ask = (text = 'x'): ChatRequest => ({ system: 'S', cacheable: '', messages: [{ role: 'user', parts: [{ kind: 'text', text }] }] });
const sig = () => new AbortController().signal;
const policy = (credits?: Credits, reserve: CallPolicy['reserve'] = async () => 'ok'): CallPolicy => ({ aiOn: true, reserve, ...(credits ? { credits } : {}) });

/** A Google fetch that records each request body; `fail` = models answering 503. */
function recorder(fail: string[] = []) {
  const bodies: { model: string; body: Record<string, unknown> }[] = [];
  const fetchFn: HttpFetch = async (url, init) => {
    const model = url.split('/').pop()!.split(':')[0]!;
    bodies.push({ model, body: JSON.parse(init.body) as Record<string, unknown> });
    if (fail.includes(model)) return { ok: false, status: 503, json: async () => ({ error: { status: 'UNAVAILABLE' } }) };
    return { ok: true, status: 200, json: async () => ({ candidates: [{ finishReason: 'STOP', content: { parts: [{ text: 'ok' }] } }], usageMetadata: { promptTokenCount: 10, candidatesTokenCount: 5 } }) };
  };
  const router = createRouter({ routes: DEFAULT_ROUTES, adapters: { google: googleAdapter(fetchFn, 'test-key') }, prices: DEFAULT_PRICES, log: () => {} });
  return { bodies, router };
}

const base = (w: WorkflowName) => DEFAULT_ROUTES[w].options.maxOutputTokens!;
const fallbackCap = (w: WorkflowName) => DEFAULT_ROUTES[w].fallback!.options.maxOutputTokens!;

describe('the map: workflow class x plan (provisional = Ali 2026-12-18 for both classes)', () => {
  it('Basic low, Pro medium, Marchés medium in both classes (no cell uses xhigh); five workflows in two classes', () => {
    for (const c of THINKING_CLASSES) expect(THINKING_BY_PLAN[c]).toEqual({ atelier: 'low', pro: 'medium', marches: 'medium' });
    for (const c of THINKING_CLASSES) expect(Object.values(THINKING_BY_PLAN[c])).not.toContain('xhigh');
    expect(THINKING_CLASS_OF).toEqual({ text_chat: 'tools', actions_read: 'tools', agent_route: 'tools', agent_plan: 'reasoning', agent_summary: 'reasoning', capture_read: 'reasoning' });
    expect([...MOSAID_IA_WORKFLOWS].sort()).toEqual(['actions_read', 'agent_plan', 'agent_route', 'agent_summary', 'capture_read', 'text_chat']);
    expect(Object.keys(THINKING_BY_PLAN.tools).sort()).toEqual([...PLAN_TIERS].sort());
  });

  it('reads plan tiers and credit tiers; basic = atelier; trial, unknown and missing = Basic', () => {
    for (const c of THINKING_CLASSES) {
      expect(planThinkingLevel(c, 'atelier')).toBe('low');
      expect(planThinkingLevel(c, 'basic')).toBe('low');
      expect(planThinkingLevel(c, 'pro')).toBe('medium');
      expect(planThinkingLevel(c, 'marches')).toBe('medium');
      expect(planThinkingLevel(c, 'trial')).toBe('low');
      expect(planThinkingLevel(c, undefined)).toBe('low');
      expect(planThinkingLevel(c, null)).toBe('low');
      expect(planThinkingLevel(c, 'platinum' as never)).toBe('low');
    }
  });
});

describe('caps scale with the level; the answer room never shrinks (bigger answer budgets, Ali 2026-12-18)', () => {
  it('2048 low, 4096 medium (were 1024 / 2048), 16384 xhigh on a chat route; agent_plan keeps its extra 1024 on top', () => {
    expect(THINKING_OUTPUT_CAP).toEqual({ minimal: 2048, low: 2048, medium: 4096, high: 8192, xhigh: 16384 });
    expect(AGENT_PLAN_EXTRA).toBe(1024);
    expect(['low', 'medium', 'xhigh'].map((l) => thinkingOutputTokens(l as ThinkingLevel))).toEqual([2048, 4096, 16384]);
    expect(['low', 'medium', 'xhigh'].map((l) => thinkingOutputTokens(l as ThinkingLevel, 3072))).toEqual([3072, 5120, 17408]);
    for (let i = 1; i < THINKING_LEVELS.length; i++) expect(THINKING_OUTPUT_CAP[THINKING_LEVELS[i]!]).toBeGreaterThanOrEqual(THINKING_OUTPUT_CAP[THINKING_LEVELS[i - 1]!]);
    for (const l of THINKING_LEVELS) for (const b of [2048, 3072]) expect(thinkingOutputTokens(l, b)).toBeGreaterThanOrEqual(b);
  });

  it('every Mosaid IA workflow x tier gets the agreed cap (literal numbers; unknown tier and trial = Basic)', () => {
    const want: Record<string, [number, number]> = { basic: [2048, 3072], trial: [2048, 3072], unknown: [2048, 3072], pro: [4096, 5120], marches: [4096, 5120] };
    for (const [name, tier] of [['basic', 'basic'], ['trial', 'trial'], ['unknown', 'platinum'], ['pro', 'pro'], ['marches', 'marches']] as const) {
      for (const w of MOSAID_IA_WORKFLOWS) {
        const got = thinkingOutputTokens(planThinkingLevel(THINKING_CLASS_OF[w]!, tier as never), base(w));
        expect([name, w, got]).toEqual([name, w, want[name]![w === 'agent_plan' ? 1 : 0]]);
      }
    }
  });

  it('worst case per call at Helium output price 7.50 / million: low 0.01536, medium 0.03072, xhigh 0.12288 USD', () => {
    const out = (n: number) => estimateCostUsd(DEFAULT_PRICES, 'gemini-helium', { inputTokens: 0, outputTokens: n, cachedTokens: 0, cacheWriteTokens: 0 })!;
    expect(out(THINKING_OUTPUT_CAP.low)).toBeCloseTo(0.01536, 9);
    expect(out(THINKING_OUTPUT_CAP.medium)).toBeCloseTo(0.03072, 9);
    expect(out(THINKING_OUTPUT_CAP.xhigh)).toBeCloseTo(0.12288, 9);
  });
});

describe('the request Google receives', () => {
  it.each([
    ['basic', BASIC, 'low'], ['trial', TRIAL, 'low'], ['pro', PRO, 'medium'], ['marches', MARCHES, 'medium'], ['no credit status', undefined, 'low'], ['unknown tier', UNKNOWN, 'low'],
  ] as const)('%s: every Mosaid IA workflow sends only maxOutputTokens + thinkingLevel of its level', async (_n, credits, level) => {
    for (const w of MOSAID_IA_WORKFLOWS) {
      const { bodies, router } = recorder();
      await router.complete(w, ask(), sig(), { policy: policy(credits) });
      expect(bodies).toHaveLength(1);
      expect(bodies[0]!.model).toBe('gemini-helium');
      expect(bodies[0]!.body.generationConfig).toEqual({ maxOutputTokens: thinkingOutputTokens(level, base(w)), thinkingConfig: { thinkingLevel: level } });
      const json = JSON.stringify(bodies[0]!.body);
      for (const k of ['temperature', 'topP', 'topK', 'thinkingBudget', 'thinking_budget']) expect(json).not.toContain(k);
    }
  });

  it('the route table itself is unchanged (low, 2048 / agent_plan 3072): the plan is applied per call, never written back', async () => {
    const before = structuredClone(DEFAULT_ROUTES);
    const { router } = recorder();
    await router.complete('text_chat', ask(), sig(), { policy: policy(MARCHES) });
    expect(DEFAULT_ROUTES).toEqual(before);
    expect(DEFAULT_ROUTES.text_chat.options).toEqual({ maxOutputTokens: 2048, thinkingLevel: 'low' });
    expect(DEFAULT_ROUTES.agent_plan.options).toEqual({ maxOutputTokens: 3072, thinkingLevel: 'low' });
  });

  it('Marchés at 80 % thinks low and is not refused; xhighAllowed=false changes nothing (medium needs no xhigh right)', async () => {
    for (const [credits, level, cap] of [[{ ...MARCHES, throttleState: 'warning_80', xhighAllowed: false }, 'low', 2048], [{ ...MARCHES, xhighAllowed: false }, 'medium', 4096]] as [Credits, string, number][]) {
      const { bodies, router } = recorder();
      await router.complete('text_chat', ask(), sig(), { policy: policy(credits) });
      expect(bodies[0]!.body.generationConfig).toEqual({ maxOutputTokens: cap, thinkingConfig: { thinkingLevel: level } });
    }
    const { bodies, router } = recorder();
    await expect(router.complete('text_chat', ask(), sig(), { policy: policy({ ...MARCHES, throttleState: 'exhausted', xhighAllowed: false }) })).rejects.toMatchObject({ code: 'budget_exceeded' });
    expect(bodies).toHaveLength(0);
  });

  it('a downgrade or an upgrade changes the very next request (nothing cached)', async () => {
    const { bodies, router } = recorder();
    for (const c of [PRO, BASIC, MARCHES, PRO, BASIC]) await router.complete('text_chat', ask(), sig(), { policy: policy(c) });
    expect(bodies.map((b) => (b.body.generationConfig as { thinkingConfig: { thinkingLevel: string } }).thinkingConfig.thinkingLevel)).toEqual(['medium', 'low', 'medium', 'medium', 'low']);
    expect(bodies.map((b) => (b.body.generationConfig as { maxOutputTokens: number }).maxOutputTokens)).toEqual([4096, 2048, 4096, 4096, 2048]);
  });
});

describe('the Hydrogen fallback: low everywhere with its own unchanged cap (1024; agent_plan 2048)', () => {
  it('Helium accepts every level; Hydrogen gets low whatever is asked', () => {
    for (const l of THINKING_LEVELS) expect(supportedThinkingLevel('gemini-helium', l)).toBe(l);
    expect(GEMINI_THINKING_LEVELS['gemini-4-hydrogen']).toEqual(['low']);
    for (const l of THINKING_LEVELS) expect(supportedThinkingLevel('gemini-4-hydrogen', l)).toBe('low');
    expect(supportedThinkingLevel('gemini-unlisted', 'xhigh')).toBe('xhigh');
  });

  it.each([
    ['basic', BASIC, 'low', 'low'], ['trial', TRIAL, 'low', 'low'], ['pro', PRO, 'medium', 'low'], ['marches', MARCHES, 'medium', 'low'],
    ['unknown tier', UNKNOWN, 'low', 'low'],
  ] as const)('%s: Helium fails (503), Hydrogen is sent low with its own cap, below the primary', async (_n, credits, primary, fallback) => {
    for (const w of MOSAID_IA_WORKFLOWS) {
      const { bodies, router } = recorder(['gemini-helium']);
      const a = await router.complete(w, ask(), sig(), { policy: policy(credits) });
      expect(a).toMatchObject({ attempt: 'fallback', model: 'gemini-4-hydrogen' });
      expect(bodies.map((b) => b.model)).toEqual(['gemini-helium', 'gemini-4-hydrogen']);
      expect(bodies[0]!.body.generationConfig).toEqual({ maxOutputTokens: thinkingOutputTokens(primary, base(w)), thinkingConfig: { thinkingLevel: primary } });
      // Not raised with the Helium caps: low / 1024 is the Hydrogen setting measured 2026-12-14 (routes.ts HYDROGEN_FALLBACK_CAP).
      expect(fallbackCap(w)).toBe(HYDROGEN_FALLBACK_CAP + (w === 'agent_plan' ? AGENT_PLAN_EXTRA : 0));
      expect(bodies[1]!.body.generationConfig).toEqual({ maxOutputTokens: fallbackCap(w), thinkingConfig: { thinkingLevel: fallback } });
      // The turn's hold is sized on the primary's cap (1576): the fallback never asks for more.
      expect(fallbackCap(w)).toBeLessThan(thinkingOutputTokens(primary, base(w)));
    }
  });
});

describe('the database reserves the new worst case (migration 1576, the latest definition of the helper)', () => {
  const dir = new URL('../../db/migrations/', import.meta.url);
  /** The text of the LAST migration that (re)defines a function: what the database runs. */
  const latest = (fnName: string): { file: string; sql: string } => {
    const files = readdirSync(dir).filter((f) => /^\d{4}_.*\.sql$/.test(f)).sort();
    const hits = files.filter((f) => readFileSync(new URL(f, dir), 'utf8').includes(`CREATE OR REPLACE FUNCTION ${fnName}(`));
    const file = hits.at(-1)!;
    return { file, sql: readFileSync(new URL(file, dir), 'utf8') };
  };
  const helper = latest('app._text_chat_worst_case');
  const reserve = latest('app._ai_budget_reserve');
  const fn = helper.sql.slice(helper.sql.indexOf('CREATE OR REPLACE FUNCTION app._text_chat_worst_case'));
  const sql = reserve.sql;
  const perRound = (tier: 'atelier' | 'pro' | 'marches' | 'trial'): number => {
    const m = tier === 'trial' ? /plan_state = 'trial' THEN (\d+)/.exec(fn) : tier === 'atelier' ? /ELSE (\d+) END/.exec(fn) : new RegExp(`plan_tier = '${tier}' THEN (\\d+)`).exec(fn);
    return Number(m![1]);
  };
  /** The largest output one call can be given on this tier, over every Mosaid IA workflow (agent_plan included). */
  const maxCall = (tier: 'atelier' | 'pro' | 'marches') => Math.max(...MOSAID_IA_WORKFLOWS.map((w) => thinkingOutputTokens(THINKING_BY_PLAN[THINKING_CLASS_OF[w]!][tier], base(w))));

  it('four text chat rounds at the tier\'s largest cap; trial and unknown = Basic; input 120 000', () => {
    expect(helper.file).toBe('1576_mosaid_ia_bigger_answer_budgets.sql');
    expect(fn).toMatch(/ELSE (\d+) END,\s*0, 0\)/);
    expect(fn).toMatch(/_ai_cost_micro\(p_model, 120000,\s*4 \* CASE/);
    expect(perRound('trial')).toBe(THINKING_OUTPUT_CAP[planThinkingLevel('tools', 'trial')]);
    for (const tier of PLAN_TIERS) {
      const most = Math.max(...THINKING_CLASSES.map((c) => THINKING_OUTPUT_CAP[THINKING_BY_PLAN[c][tier]]));
      // Never less than the map can ask for (money); a cell lowered later may leave it larger (safe).
      expect(perRound(tier)).toBeGreaterThanOrEqual(most);
      // One agent call (reserved alone) fits in the same hold, agent_plan's extra 1024 included.
      expect(4 * perRound(tier)).toBeGreaterThanOrEqual(maxCall(tier));
      // The Hydrogen fallback fits in one round of the primary's reservation.
      for (const w of MOSAID_IA_WORKFLOWS) expect(fallbackCap(w)).toBeLessThanOrEqual(perRound(tier));
    }
    expect([perRound('trial'), perRound('atelier'), perRound('pro'), perRound('marches')]).toEqual([2048, 2048, 4096, 4096]);
    expect([maxCall('atelier'), maxCall('pro'), maxCall('marches')]).toEqual([3072, 5120, 5120]);
    // The hold is sized for medium: a Marchés cell raised to high (8192) or xhigh (16384) would fail the check above
    // until a new migration reserves more first.
    expect(perRound('marches')).toBeLessThan(THINKING_OUTPUT_CAP.xhigh);
  });

  it('_ai_budget_reserve (1575, not restated) reads the helper for text_chat; Basic 0.24144, Pro and Marchés 0.30288 USD', () => {
    expect(reserve.file).toBe('1575_mosaid_ia_thinking_worst_case.sql');
    expect(sql).toMatch(/worst := CASE WHEN p_task='text_chat' THEN app\._text_chat_worst_case\(c,p_model\) ELSE app\._ai_worst_case\(p_task,p_model\) END;/);
    const usd = (out: number) => estimateCostUsd(DEFAULT_PRICES, 'gemini-helium', { inputTokens: 120_000, outputTokens: out, cachedTokens: 0, cacheWriteTokens: 0 })!;
    expect(usd(4 * perRound('trial'))).toBeCloseTo(0.24144, 9);
    expect(usd(4 * perRound('atelier'))).toBeCloseTo(0.24144, 9);
    expect(usd(4 * perRound('pro'))).toBeCloseTo(0.30288, 9);
    expect(usd(4 * perRound('marches'))).toBeCloseTo(0.30288, 9);
  });

  it('capture_read caps fit strictly inside inbox_read DB reservation for gemini-helium (120 000 in + 16 000 out = 0.30 USD)', () => {
    const dbInboxMaxOut = 16_000;
    const inboxReserveUsd = estimateCostUsd(DEFAULT_PRICES, 'gemini-helium', { inputTokens: 120_000, outputTokens: dbInboxMaxOut, cachedTokens: 0, cacheWriteTokens: 0 })!;
    expect(inboxReserveUsd).toBeCloseTo(0.3, 9);
    for (const tier of PLAN_TIERS) {
      const cap = thinkingOutputTokens(planThinkingLevel('reasoning', tier), base('capture_read'));
      const worstCallUsd = estimateCostUsd(DEFAULT_PRICES, 'gemini-helium', { inputTokens: 120_000, outputTokens: cap, cachedTokens: 0, cacheWriteTokens: 0 })!;
      expect(cap).toBeLessThanOrEqual(dbInboxMaxOut);
      expect(worstCallUsd).toBeLessThanOrEqual(inboxReserveUsd);
    }
    expect(fallbackCap('capture_read')).toBe(HYDROGEN_FALLBACK_CAP);
    expect(fallbackCap('capture_read')).toBeLessThan(dbInboxMaxOut);
  });
});

describe('walls untouched at every level', () => {
  it('a pay / RH tool is still refused before any call on Marchés', async () => {
    const { bodies, router } = recorder();
    const req: ChatRequest = { ...ask(), tools: [{ name: 'paie_bulletin', description: 'x', parameters: { type: 'object', properties: {} } }] };
    await expect(router.complete('text_chat', req, sig(), { policy: policy(MARCHES) })).rejects.toMatchObject({ code: 'forbidden_tool' });
    expect(bodies).toHaveLength(0);
  });

  it('the ai_data consent refusal from the reservation still stops the call (no fallback) on Marchés', async () => {
    const { bodies, router } = recorder();
    const reserve = vi.fn(async () => { throw new Error('ai_data_not_accepted'); });
    const e = await router.complete('agent_plan', ask(), sig(), { policy: policy(MARCHES, reserve) }).catch((x: unknown) => x);
    expect(e).toBeInstanceOf(RouterError);
    expect(e).toMatchObject({ code: 'ai_data_not_accepted' });
    expect(reserve).toHaveBeenCalledTimes(1);
    expect(bodies).toHaveLength(0);
  });
});
