// AI model router (groundwork after launch): route defaults = today's models, AI_ROUTES overrides and
// their checks, fallback, actions_commit escalation, the pay / RH tool guard, the AI channel, and the
// usage log (counts only, never content). Fake adapters only: no network, no key, no cost.
import { describe, expect, it, vi } from 'vitest';
import { TEXT_CHAT_MODEL } from '@erp/contract';
import { isAiChannel } from '../src/ai/channel.js';
import { READER_GEMINI_MODEL, READER_MODEL } from '../src/inbox/model-reader.js';
import { LIVE_MODEL } from '../src/voice-chat/live.js';
import { fakeAdapter, textAnswer } from '../src/ai/router/adapters/fake.js';
import { estimateCostUsd, type UsageRecord } from '../src/ai/router/cost.js';
import { createRouter, RouterError, type CompleteOptions, type PlannedAttempt } from '../src/ai/router/router.js';
import { DEFAULT_PRICES, DEFAULT_ROUTES, loadPrices, loadRoutes, MAY_LEAVE, RouteConfigError, validateRoutes } from '../src/ai/router/routes.js';
import { AdapterError, WORKFLOWS, type ChatRequest, type RouteTable, type ToolDeclaration } from '../src/ai/router/types.js';
import { loadConfig } from '../src/config.js';

/** A valid server environment (no secret: test values). */
const ENV = { DATABASE_URL: 'postgres://x/y', PIN_PEPPER: 'p'.repeat(40), FILES_MASTER_KEY: Buffer.alloc(32, 7).toString('base64'), WEB_ORIGINS: 'https://app.mosaid.ma' };
const sig = () => new AbortController().signal;
/** The company's switch on and budget left (the caller read both in the database). */
const OPEN = { policy: { aiOn: true, reserve: () => true } };
const tool = (name: string): ToolDeclaration => ({ name, description: name, parameters: { type: 'object', properties: {} } });
const ask = (text: string, tools: ToolDeclaration[] = []): ChatRequest => ({ system: 'SYSTEM-SECRET-TEXT', cacheable: '', messages: [{ role: 'user', parts: [{ kind: 'text', text }] }], tools });

function table(patch: Partial<RouteTable>): RouteTable {
  return { ...structuredClone(DEFAULT_ROUTES), ...patch };
}

describe('route defaults = what each workflow uses today', () => {
  it('names the same models as the code that runs today', () => {
    expect(DEFAULT_ROUTES.voice_chat).toMatchObject({ provider: 'google_live', model: LIVE_MODEL });
    expect(DEFAULT_ROUTES.text_chat).toMatchObject({ provider: 'google', model: TEXT_CHAT_MODEL, options: { maxOutputTokens: 1024, temperature: 0.2 } });
    expect(DEFAULT_ROUTES.actions_read).toMatchObject({ provider: 'google', model: TEXT_CHAT_MODEL });
    expect(DEFAULT_ROUTES.inbox_read).toMatchObject({ provider: 'google_interactions', model: READER_GEMINI_MODEL, options: { thinkingLevel: 'high', maxOutputTokens: 16_000 } });
    expect(DEFAULT_ROUTES.inbox_read.fallback).toMatchObject({ provider: 'anthropic', model: READER_MODEL, options: { reasoningEffort: 'medium', maxOutputTokens: 4_000 } });
    expect(DEFAULT_ROUTES.tender_read).toMatchObject({ provider: 'anthropic', model: null, modelSource: 'company_switch', options: { reasoningEffort: 'medium', maxOutputTokens: 16_000 } });
    expect(DEFAULT_ROUTES.tender_advice).toMatchObject({ provider: 'anthropic', model: null, modelSource: 'company_switch', options: { maxOutputTokens: 2_000 } });
    expect(DEFAULT_ROUTES.notice_parse).toMatchObject({ provider: 'anthropic', model: null, modelSource: 'platform_switch', options: { maxOutputTokens: 1_500 } });
    for (const w of ['actions_draft', 'actions_commit', 'tender_scan', 'nightly_summary'] as const) expect(DEFAULT_ROUTES[w].provider).toBe('off');
  });

  it('covers every workflow, passes its own checks, and no AI_ROUTES = the defaults unchanged', () => {
    expect(Object.keys(DEFAULT_ROUTES).sort()).toEqual([...WORKFLOWS].sort());
    expect(() => validateRoutes(DEFAULT_ROUTES)).not.toThrow();
    expect(loadRoutes(undefined)).toEqual(DEFAULT_ROUTES);
    expect(loadRoutes('  ')).toEqual(DEFAULT_ROUTES);
    expect(loadConfig(ENV).aiRoutes).toEqual(DEFAULT_ROUTES);
  });

  it('prices match the database (0219, 0225 text rates)', () => {
    expect(DEFAULT_PRICES['gemini-4-neon']).toMatchObject({ input: 3, output: 15 });
    expect(DEFAULT_PRICES['claude-opus-5-5']).toMatchObject({ input: 4, output: 20, cachedInput: 0.2, cacheWrite: 5 });
    expect(DEFAULT_PRICES['claude-haiku-5-5']).toMatchObject({ input: 0.1, output: 0.5 });
  });
});

describe('AI_ROUTES overrides', () => {
  it('changes only what it names; a named model wins over the switch', () => {
    const t = loadRoutes(JSON.stringify({ text_chat: { model: 'gemini-4-hydrogen', options: { thinkingLevel: 'low' } }, tender_read: { model: 'claude-sonnet-5-5' } }));
    expect(t.text_chat).toMatchObject({ provider: 'google', model: 'gemini-4-hydrogen', options: { maxOutputTokens: 1024, temperature: 0.2, thinkingLevel: 'low' } });
    expect(t.tender_read).toMatchObject({ model: 'claude-sonnet-5-5', modelSource: 'fixed' });
    expect(t.inbox_read).toEqual(DEFAULT_ROUTES.inbox_read);
  });

  it('a new provider does not inherit the old options', () => {
    const t = loadRoutes(JSON.stringify({ inbox_read: { provider: 'bedrock', model: 'us.amazon.ergo-1.0', options: { reasoningEffort: 'low' } } }));
    expect(t.inbox_read.options).toEqual({ reasoningEffort: 'low' });
    expect(t.inbox_read.fallback?.model).toBe('claude-opus-5-5');
  });

  it.each([
    ['not JSON', '{', 'AI_ROUTES'],
    ['unknown workflow', JSON.stringify({ payroll: { model: 'x' } }), 'payroll'],
    ['unknown field', JSON.stringify({ text_chat: { apiKey: 'k' } }), 'text_chat'],
    ['bad model name', JSON.stringify({ text_chat: { model: '../evil' } }), 'text_chat'],
    ['bedrock without effort', JSON.stringify({ text_chat: { provider: 'bedrock', model: 'us.amazon.ergo-1.0' } }), 'text_chat.reasoningEffort'],
    ['bedrock effort none', JSON.stringify({ text_chat: { provider: 'bedrock', model: 'global.amazon.ergo-1.0', options: { reasoningEffort: 'none' } } }), 'text_chat.reasoningEffort'],
    ['bedrock under 8192 tokens', JSON.stringify({ text_chat: { provider: 'bedrock', model: 'us.amazon.ergo-1.0', options: { reasoningEffort: 'low', maxOutputTokens: 4000 } } }), 'text_chat.maxOutputTokens'],
    ['tier the provider cannot honour', JSON.stringify({ text_chat: { options: { tier: 'flex' } } }), 'text_chat.tier'],
    ['voice on a completion provider', JSON.stringify({ voice_chat: { provider: 'google', model: 'gemini-4-neon' } }), 'voice_chat.provider'],
    ['escalation outside actions_commit', JSON.stringify({ text_chat: { escalation: { strong: { provider: 'anthropic', model: 'claude-opus-5-5' }, onToolFailure: true, maxModules: 1 } } }), 'text_chat.escalation'],
    ['switch model removed from a fixed route', JSON.stringify({ text_chat: { model: null } }), 'text_chat'],
    ['a workflow not allowed to leave sent outside', JSON.stringify({ actions_commit: { provider: 'bedrock', model: 'us.amazon.ergo-1.0', options: { reasoningEffort: 'low' } } }), 'actions_commit.leave'],
    ['its escalation outside, even with a local primary', JSON.stringify({ actions_commit: { provider: 'fake', model: 'f' } }), 'actions_commit.leave'],
    ['a fallback outside for a local workflow', JSON.stringify({ nightly_summary: { provider: 'fake', model: 'f', fallback: { provider: 'google', model: 'gemini-4-neon' } } }), 'nightly_summary.leave'],
  ])('refuses %s, naming the place and never the value', (_n, raw, name) => {
    let err: unknown;
    try {
      loadRoutes(raw);
    } catch (e) {
      err = e;
    }
    expect(err).toBeInstanceOf(RouteConfigError);
    expect((err as RouteConfigError).names).toContain(name);
    expect((err as Error).message).not.toContain('evil');
    expect((err as Error).message).not.toContain('"k"');
  });

  it('config refuses a bad AI_ROUTES / AI_PRICES at start, by name', () => {
    expect(() => loadConfig({ ...ENV, AI_ROUTES: '{"text_chat":{"model":"../x"}}' })).toThrow(/config_invalid: .*AI_ROUTES/);
    expect(() => loadConfig({ ...ENV, AI_PRICES: '{"m":{"input":-1}}' })).toThrow(/config_invalid: .*AI_PRICES/);
    expect(loadConfig({ ...ENV, AI_PRICES: '{"us.amazon.ergo-1.0":{"input":1,"output":5,"cachedInput":0.1}}' }).aiPrices?.['us.amazon.ergo-1.0']).toEqual({ input: 1, output: 5, cachedInput: 0.1 });
    expect(loadPrices(undefined)).toEqual(DEFAULT_PRICES);
  });

  it('the fake adapter is refused on a production server (fine elsewhere)', () => {
    const raw = JSON.stringify({ text_chat: { provider: 'fake', model: 'f' } });
    expect(loadRoutes(raw).text_chat.provider).toBe('fake');
    expect(() => loadRoutes(raw, { production: true })).toThrow(/text_chat\.fake/);
    expect(() => loadRoutes(undefined, { production: true })).not.toThrow();
  });
});

describe('router', () => {
  const logs: UsageRecord[] = [];
  const log = (r: UsageRecord) => logs.push(r);

  it('calls the route model with the route options, inside the AI channel, and logs counts only', async () => {
    logs.length = 0;
    let channel = false;
    const google = fakeAdapter(() => {
      channel = isAiChannel();
      return textAnswer('ANSWER-SECRET-TEXT', { inputTokens: 1_000_000, outputTokens: 100_000, cachedTokens: 0, cacheWriteTokens: 0 });
    }, 'google');
    const r = createRouter({ routes: DEFAULT_ROUTES, adapters: { google }, prices: DEFAULT_PRICES, log, now: () => 0 });
    const a = await r.complete('text_chat', ask('PROMPT-SECRET-TEXT'), sig(), OPEN);
    expect(channel).toBe(true);
    expect(isAiChannel()).toBe(false);
    expect(google.calls[0]).toMatchObject({ model: 'gemini-4-neon', options: { maxOutputTokens: 1024, temperature: 0.2 } });
    expect(a).toMatchObject({ workflow: 'text_chat', provider: 'google', attempt: 'primary', reason: null, text: 'ANSWER-SECRET-TEXT' });
    expect(logs).toEqual([
      { workflow: 'text_chat', provider: 'google', model: 'gemini-4-neon', attempt: 'primary', outcome: 'ok', reason: null, inputTokens: 1_000_000, outputTokens: 100_000, cachedTokens: 0, cacheWriteTokens: 0, latencyMs: 0, costUsd: 4.5 },
    ]);
    const line = JSON.stringify(logs);
    for (const s of ['SECRET', 'PROMPT', 'ANSWER', 'SYSTEM']) expect(line).not.toContain(s);
  });

  it('refuses before any call: workflow off, voice (not a completion), no switch model, missing adapter', async () => {
    const any = fakeAdapter(() => textAnswer('x'));
    const r = createRouter({ routes: DEFAULT_ROUTES, adapters: { fake: any }, prices: DEFAULT_PRICES, log: () => {} });
    await expect(r.complete('actions_commit', ask('x'), sig(), OPEN)).rejects.toMatchObject({ code: 'workflow_off' });
    await expect(r.complete('nightly_summary', ask('x'), sig(), OPEN)).rejects.toMatchObject({ code: 'workflow_off' });
    await expect(r.complete('voice_chat', ask('x'), sig(), OPEN)).rejects.toMatchObject({ code: 'not_a_completion' });
    await expect(r.complete('tender_read', ask('x'), sig(), OPEN)).rejects.toMatchObject({ code: 'model_unset' });
    await expect(r.complete('text_chat', ask('x'), sig(), OPEN)).rejects.toMatchObject({ code: 'no_adapter' });
    expect(any.calls).toHaveLength(0);
  });

  it('uses the switch model where the route says so', async () => {
    const anthropic = fakeAdapter(() => textAnswer('ok'), 'anthropic');
    const r = createRouter({ routes: DEFAULT_ROUTES, adapters: { anthropic }, prices: DEFAULT_PRICES, log: () => {} });
    await r.complete('tender_read', ask('x'), sig(), { ...OPEN, switchModel: 'claude-sonnet-5-5' });
    expect(anthropic.calls[0]).toMatchObject({ model: 'claude-sonnet-5-5', options: { reasoningEffort: 'medium', maxOutputTokens: 16_000 } });
  });

  it('refuses a request offering a pay / RH tool (the database wall stays the guard; this is a second belt)', async () => {
    const google = fakeAdapter(() => textAnswer('x'), 'google');
    const r = createRouter({ routes: DEFAULT_ROUTES, adapters: { google }, prices: DEFAULT_PRICES, log: () => {} });
    for (const name of ['paie_bulletins', 'payroll.list', 'rh_dossiers', 'salaires', 'employees_salary']) {
      await expect(r.complete('text_chat', ask('x', [tool('stock'), tool(name)]), sig(), OPEN)).rejects.toMatchObject({ code: 'forbidden_tool' });
    }
    await r.complete('text_chat', ask('x', [tool('stock'), tool('pointage_saisir'), tool('caisses')]), sig(), OPEN);
    expect(google.calls).toHaveLength(1);
  });

  describe("the company's rules, before every attempt", () => {
    it('switch off (or no policy at all): no call, nothing reserved', async () => {
      const google = fakeAdapter(() => textAnswer('x'), 'google');
      const reserve = vi.fn(() => true);
      const r = createRouter({ routes: DEFAULT_ROUTES, adapters: { google }, prices: DEFAULT_PRICES, log: () => {} });
      await expect(r.complete('text_chat', ask('x'), sig(), { policy: { aiOn: false, reserve } })).rejects.toMatchObject({ code: 'ai_off' });
      await expect(r.complete('text_chat', ask('x'), sig(), undefined as unknown as CompleteOptions)).rejects.toMatchObject({ code: 'ai_off' });
      await expect(r.complete('text_chat', ask('x'), sig(), {} as unknown as CompleteOptions)).rejects.toMatchObject({ code: 'ai_off' });
      expect(google.calls).toHaveLength(0);
      expect(reserve).not.toHaveBeenCalled();
    });

    it('budget: reserved before each attempt with its own model; over the cap = that attempt is not made', async () => {
      const seen: PlannedAttempt[] = [];
      const gi = fakeAdapter(() => new AdapterError('model_error'), 'google_interactions');
      const an = fakeAdapter(() => textAnswer('{}'), 'anthropic');
      const r = createRouter({ routes: DEFAULT_ROUTES, adapters: { google_interactions: gi, anthropic: an }, prices: DEFAULT_PRICES, log: () => {} });
      // Primary over the cap: nothing called, and no fallback to get around the cap.
      await expect(r.complete('inbox_read', ask('x'), sig(), { policy: { aiOn: true, reserve: () => false } })).rejects.toMatchObject({ code: 'budget_exceeded' });
      expect(gi.calls).toHaveLength(0);
      expect(an.calls).toHaveLength(0);
      // Primary reserved and failed; the fallback's own reservation refused: the fallback is not called.
      const err = (await r
        .complete('inbox_read', ask('x'), sig(), {
          policy: {
            aiOn: true,
            reserve: (a) => {
              seen.push(a);
              return a.attempt === 'primary';
            },
          },
        })
        .catch((e: unknown) => e)) as RouterError;
      expect(err.code).toBe('budget_exceeded');
      expect(seen).toEqual([
        { workflow: 'inbox_read', provider: 'google_interactions', model: 'gemini-4-neon', attempt: 'primary' },
        { workflow: 'inbox_read', provider: 'anthropic', model: 'claude-opus-5-5', attempt: 'fallback' },
      ]);
      expect(gi.calls).toHaveLength(1);
      expect(an.calls).toHaveLength(0);
      // Budget left for both: the fallback answers.
      await expect(r.complete('inbox_read', ask('x'), sig(), OPEN)).resolves.toMatchObject({ attempt: 'fallback' });
    });

    it('a route table built by hand cannot send a local workflow outside (checked again at call time)', async () => {
      const bedrock = fakeAdapter(() => textAnswer('x'), 'bedrock');
      const fake = fakeAdapter(() => textAnswer('x'), 'fake');
      const routes = table({ nightly_summary: { provider: 'bedrock', model: 'us.amazon.ergo-1.0', modelSource: 'fixed', options: { reasoningEffort: 'low' }, fallback: null } });
      expect(() => validateRoutes(routes)).toThrow(/nightly_summary\.leave/);
      const r = createRouter({ routes, adapters: { bedrock, fake }, prices: DEFAULT_PRICES, log: () => {} });
      await expect(r.complete('nightly_summary', ask('x'), sig(), OPEN)).rejects.toMatchObject({ code: 'not_allowed_to_leave' });
      expect(bedrock.calls).toHaveLength(0);
      // Local (fake) stays allowed for a local workflow.
      const local = createRouter({ routes: table({ nightly_summary: { provider: 'fake', model: 'f', modelSource: 'fixed', options: {}, fallback: null } }), adapters: { fake }, prices: DEFAULT_PRICES, log: () => {} });
      await expect(local.complete('nightly_summary', ask('x'), sig(), OPEN)).resolves.toMatchObject({ provider: 'fake' });
    });

    it('the leave allow-list is the existing one: the AI tasks the database caps, plus public notices', () => {
      expect(Object.keys(MAY_LEAVE).sort()).toEqual([...WORKFLOWS].sort());
      expect(WORKFLOWS.filter((w) => MAY_LEAVE[w]).sort()).toEqual(['actions_read', 'inbox_read', 'notice_parse', 'tender_advice', 'tender_read', 'text_chat', 'voice_chat']);
      expect(Object.isFrozen(MAY_LEAVE)).toBe(true);
    });
  });

  describe('fallback (inbox_read: Gemini, then Claude Opus, as today)', () => {
    it('provider error -> the fallback once; both logged; total usage adds up', async () => {
      logs.length = 0;
      const billed = { inputTokens: 500, outputTokens: 0, cachedTokens: 0, cacheWriteTokens: 0 };
      const gi = fakeAdapter(() => new AdapterError('model_error', billed), 'google_interactions');
      const an = fakeAdapter(() => textAnswer('{}'), 'anthropic');
      const r = createRouter({ routes: DEFAULT_ROUTES, adapters: { google_interactions: gi, anthropic: an }, prices: DEFAULT_PRICES, log });
      const a = await r.complete('inbox_read', ask('read'), sig(), OPEN);
      expect(a).toMatchObject({ attempt: 'fallback', reason: 'provider_error', provider: 'anthropic', model: 'claude-opus-5-5' });
      expect(an.calls[0]!.options).toEqual({ reasoningEffort: 'medium', maxOutputTokens: 4_000 });
      expect(a.totalUsage.inputTokens).toBe(600);
      expect(logs.map((l) => [l.attempt, l.outcome, l.model])).toEqual([
        ['primary', 'model_error', 'gemini-4-neon'],
        ['fallback', 'ok', 'claude-opus-5-5'],
      ]);
    });

    it('no fallback on a refusal or an unsupported request, nor after the caller aborted', async () => {
      for (const code of ['model_refused', 'unsupported'] as const) {
        const an = fakeAdapter(() => textAnswer('x'), 'anthropic');
        const r = createRouter({ routes: DEFAULT_ROUTES, adapters: { google_interactions: fakeAdapter(() => new AdapterError(code), 'google_interactions'), anthropic: an }, prices: DEFAULT_PRICES, log: () => {} });
        await expect(r.complete('inbox_read', ask('x'), sig(), OPEN)).rejects.toMatchObject({ code });
        expect(an.calls).toHaveLength(0);
      }
      const ac = new AbortController();
      ac.abort();
      const an = fakeAdapter(() => textAnswer('x'), 'anthropic');
      const r = createRouter({ routes: DEFAULT_ROUTES, adapters: { google_interactions: fakeAdapter(() => new AdapterError('model_timeout'), 'google_interactions'), anthropic: an }, prices: DEFAULT_PRICES, log: () => {} });
      await expect(r.complete('inbox_read', ask('x'), ac.signal, OPEN)).rejects.toMatchObject({ code: 'model_timeout' });
      expect(an.calls).toHaveLength(0);
    });

    it('both down: the error carries everything billed', async () => {
      const u = { inputTokens: 10, outputTokens: 5, cachedTokens: 0, cacheWriteTokens: 0 };
      const r = createRouter({
        routes: DEFAULT_ROUTES,
        adapters: { google_interactions: fakeAdapter(() => new AdapterError('model_error', u), 'google_interactions'), anthropic: fakeAdapter(() => new AdapterError('model_timeout', u), 'anthropic') },
        prices: DEFAULT_PRICES,
        log: () => {},
      });
      const err = (await r.complete('inbox_read', ask('x'), sig(), OPEN).catch((e: unknown) => e)) as RouterError;
      expect(err).toBeInstanceOf(RouterError);
      expect(err.code).toBe('model_timeout');
      expect(err.usage).toEqual({ inputTokens: 20, outputTokens: 10, cachedTokens: 0, cacheWriteTokens: 0 });
    });
  });

  describe('escalation (actions_commit)', () => {
    const routes = table({
      actions_commit: {
        provider: 'bedrock',
        model: 'us.amazon.ergo-1.0',
        modelSource: 'fixed',
        options: { reasoningEffort: 'low' },
        fallback: null,
        escalation: { strong: { provider: 'anthropic', model: 'claude-opus-5-5', options: { reasoningEffort: 'medium' } }, onToolFailure: true, maxModules: 1 },
      },
    });
    const COMMIT_MAY_LEAVE = { ...MAY_LEAVE, actions_commit: true };
    const tools = [tool('paiement_enregistrer'), tool('stock_mouvement')];
    const call = (name: string, args: Record<string, unknown> = {}) => ({ id: name, name, args });
    const setup = (primary: Parameters<typeof fakeAdapter>[0]) => {
      const bedrock = fakeAdapter(primary, 'bedrock');
      const anthropic = fakeAdapter(() => ({ ...textAnswer(''), toolCalls: [call('paiement_enregistrer', { montant: 1 })] }), 'anthropic');
      // actions_commit is not on the leave allow-list today: these tests widen it for this router only.
      return { bedrock, anthropic, r: createRouter({ routes, mayLeave: COMMIT_MAY_LEAVE, adapters: { bedrock, anthropic }, prices: DEFAULT_PRICES, log: () => {} }) };
    };

    it('a good single-module tool call stays on the primary', async () => {
      const { anthropic, r } = setup(() => ({ ...textAnswer(''), toolCalls: [call('paiement_enregistrer', { montant: 5 })] }));
      const a = await r.complete('actions_commit', ask('pay', tools), sig(), { ...OPEN, requireToolCall: true });
      expect(a).toMatchObject({ attempt: 'primary', provider: 'bedrock' });
      expect(anthropic.calls).toHaveLength(0);
    });

    it.each([
      ['no tool call when one is required', () => textAnswer('I would pay'), {}],
      ['an undeclared tool', () => ({ ...textAnswer(''), toolCalls: [call('virement_executer')] }), {}],
      ['bad tool arguments', () => ({ ...textAnswer(''), toolCalls: [call('paiement_enregistrer')], stopReason: 'tool_args_invalid' }), {}],
      ['the caller check refuses the call', () => ({ ...textAnswer(''), toolCalls: [call('paiement_enregistrer', { montant: -1 })] }), { checkToolCall: (c: { args: Record<string, unknown> }) => Number(c.args.montant) > 0 }],
      ['a provider error', () => new AdapterError('model_error'), {}],
    ])('tool failure (%s) -> the strong model', async (_n, script, extra) => {
      const { anthropic, r } = setup(script as Parameters<typeof fakeAdapter>[0]);
      const a = await r.complete('actions_commit', ask('pay', tools), sig(), { ...OPEN, requireToolCall: true, ...extra });
      expect(a).toMatchObject({ attempt: 'escalation', reason: 'tool_failure', provider: 'anthropic', model: 'claude-opus-5-5' });
      expect(anthropic.calls).toHaveLength(1);
    });

    it('a plan over several modules -> the strong model (from the answer, or known before the call)', async () => {
      const s1 = setup(() => ({ ...textAnswer(''), toolCalls: [call('paiement_enregistrer', { montant: 1 }), call('stock_mouvement', { quantite: 1 })] }));
      expect(await s1.r.complete('actions_commit', ask('both', tools), sig(), OPEN)).toMatchObject({ attempt: 'escalation', reason: 'multi_module' });
      const s2 = setup(() => textAnswer('never'));
      expect(await s2.r.complete('actions_commit', ask('both', tools), sig(), { ...OPEN, plannedModules: ['payments', 'stock'] })).toMatchObject({ attempt: 'escalation', reason: 'multi_module' });
      expect(s2.bedrock.calls).toHaveLength(0);
    });

    it('is configurable: onToolFailure false and maxModules 0 keep the primary', async () => {
      const off = table({ actions_commit: { ...routes.actions_commit, escalation: { ...routes.actions_commit.escalation!, onToolFailure: false, maxModules: 0 } } });
      const bedrock = fakeAdapter(() => ({ ...textAnswer(''), toolCalls: [call('paiement_enregistrer'), call('stock_mouvement')] }), 'bedrock');
      const anthropic = fakeAdapter(() => textAnswer('x'), 'anthropic');
      const r = createRouter({ routes: off, mayLeave: COMMIT_MAY_LEAVE, adapters: { bedrock, anthropic }, prices: DEFAULT_PRICES, log: () => {} });
      expect(await r.complete('actions_commit', ask('x', tools), sig(), { ...OPEN, requireToolCall: true, plannedModules: ['a', 'b', 'c'] })).toMatchObject({ attempt: 'primary' });
      expect(anthropic.calls).toHaveLength(0);
    });
  });
});

describe('cost estimate', () => {
  it('prices plain, cached and cache-write input separately; unknown model = null', () => {
    expect(estimateCostUsd(DEFAULT_PRICES, 'claude-opus-5-5', { inputTokens: 1_000_000, outputTokens: 0, cachedTokens: 500_000, cacheWriteTokens: 100_000 })).toBe(0.4 * 4 + 0.5 * 0.2 + 0.1 * 5);
    expect(estimateCostUsd(DEFAULT_PRICES, 'gemini-4-hydrogen', { inputTokens: 1, outputTokens: 1, cachedTokens: 0, cacheWriteTokens: 0 })).toBeNull();
    // Ergo-1.0 global (model card): 1 in / 3 out / 0.03 cache read / 1.25 cache write per million.
    expect(estimateCostUsd(DEFAULT_PRICES, 'global.amazon.ergo-1.0', { inputTokens: 2_500_000, outputTokens: 1_000_000, cachedTokens: 2_000_000, cacheWriteTokens: 0 })).toBeCloseTo(0.5 + 0.06 + 3, 6);
  });
});
