// AI model router (groundwork after launch): route defaults = today's models, AI_ROUTES overrides and
// their checks, fallback, actions_commit escalation, the pay / RH tool guard, the AI channel, and the
// usage log (counts only, never content). Fake adapters only: no network, no key, no cost.
import { describe, expect, it, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import { TEXT_CHAT_MODEL } from '@erp/contract';
import { isAiChannel } from '../src/ai/channel.js';
import { READER_GEMINI_MODEL, READER_MODEL } from '../src/inbox/model-reader.js';
import { LIVE_MODEL } from '../src/voice-chat/live.js';
import { TEXT_CHAT_GENERATION_CONFIG } from '../src/text-chat/client.js';
import { buildGoogleBody, googleAdapter, type HttpFetch } from '../src/ai/router/adapters/google.js';
import { fakeAdapter, textAnswer } from '../src/ai/router/adapters/fake.js';
import { estimateCostUsd, type UsageRecord } from '../src/ai/router/cost.js';
import { createRouter, FORBIDDEN_TOOL, RouterError, type CompleteOptions, type PlannedAttempt, type ReserveResult } from '../src/ai/router/router.js';
import { APPROVED, DEFAULT_PRICES, DEFAULT_ROUTES, loadPrices, loadRoutes, MAY_LEAVE, RouteConfigError, validateRoutes } from '../src/ai/router/routes.js';
import { AdapterError, WORKFLOWS, type ChatRequest, type RouteTable, type ToolDeclaration } from '../src/ai/router/types.js';
import { loadConfig } from '../src/config.js';

/** A valid server environment (no secret: test values). */
const ENV = { DATABASE_URL: 'postgres://x/y', PIN_PEPPER: 'p'.repeat(40), FILES_MASTER_KEY: Buffer.alloc(32, 7).toString('base64'), WEB_ORIGINS: 'https://app.mosaid.ma' };
const sig = () => new AbortController().signal;
/** The company's switch on and budget left (the caller read both in the database). */
const OPEN = { policy: { aiOn: true, reserve: async () => 'ok' as const } };
const tool = (name: string): ToolDeclaration => ({ name, description: name, parameters: { type: 'object', properties: {} } });
const ask = (text: string, tools: ToolDeclaration[] = []): ChatRequest => ({ system: 'SYSTEM-SECRET-TEXT', cacheable: '', messages: [{ role: 'user', parts: [{ kind: 'text', text }] }], tools });

function table(patch: Partial<RouteTable>): RouteTable {
  return { ...structuredClone(DEFAULT_ROUTES), ...patch };
}

describe('route defaults = what each workflow uses today', () => {
  it('names the same models as the code that runs today', () => {
    expect(DEFAULT_ROUTES.voice_chat).toMatchObject({ provider: 'google_live', model: LIVE_MODEL });
    expect(TEXT_CHAT_MODEL).toBe('gemini-helium');
    expect(DEFAULT_ROUTES.text_chat).toMatchObject({ provider: 'google', model: TEXT_CHAT_MODEL, options: { maxOutputTokens: 2048, thinkingLevel: 'low' } });
    expect(DEFAULT_ROUTES.text_chat.options).not.toHaveProperty('temperature');
    expect(DEFAULT_ROUTES.actions_read).toMatchObject({ provider: 'google', model: TEXT_CHAT_MODEL, options: { maxOutputTokens: 2048, thinkingLevel: 'low' } });
    expect(DEFAULT_ROUTES.inbox_read).toMatchObject({ provider: 'google_interactions', model: READER_GEMINI_MODEL, options: { thinkingLevel: 'high', maxOutputTokens: 16_000 } });
    expect(DEFAULT_ROUTES.inbox_read.fallback).toMatchObject({ provider: 'anthropic', model: READER_MODEL, options: { reasoningEffort: 'medium', maxOutputTokens: 4_000 } });
    expect(DEFAULT_ROUTES.tender_read).toMatchObject({ provider: 'anthropic', model: null, modelSource: 'company_switch', options: { reasoningEffort: 'medium', maxOutputTokens: 16_000 } });
    expect(DEFAULT_ROUTES.tender_advice).toMatchObject({ provider: 'anthropic', model: null, modelSource: 'company_switch', options: { maxOutputTokens: 2_000 } });
    expect(DEFAULT_ROUTES.notice_parse).toMatchObject({ provider: 'anthropic', model: null, modelSource: 'platform_switch', options: { maxOutputTokens: 1_500 } });
    for (const w of ['actions_draft', 'actions_commit', 'tender_scan', 'nightly_summary'] as const) expect(DEFAULT_ROUTES[w].provider).toBe('off');
  });

  it('text_chat and actions_read build the same generationConfig the live text chat client sends', () => {
    for (const w of ['text_chat', 'actions_read'] as const) {
      expect(buildGoogleBody(DEFAULT_ROUTES[w].options, ask('x')).generationConfig).toEqual(TEXT_CHAT_GENERATION_CONFIG);
    }
    expect(TEXT_CHAT_GENERATION_CONFIG).toEqual({ maxOutputTokens: 2048, thinkingConfig: { thinkingLevel: 'low' } });
  });

  it('covers every workflow, passes its own checks, and no AI_ROUTES = the defaults unchanged', () => {
    expect(Object.keys(DEFAULT_ROUTES).sort()).toEqual([...WORKFLOWS].sort());
    expect(() => validateRoutes(DEFAULT_ROUTES)).not.toThrow();
    expect(loadRoutes(undefined)).toEqual(DEFAULT_ROUTES);
    expect(loadRoutes('  ')).toEqual(DEFAULT_ROUTES);
    expect(loadConfig(ENV).aiRoutes).toEqual(DEFAULT_ROUTES);
  });

  it('prices match the database (0219, 0225 text rates, 1520, 1573)', () => {
    expect(DEFAULT_PRICES['gemini-4-neon']).toMatchObject({ input: 3, output: 15 });
    expect(DEFAULT_PRICES['gemini-4-hydrogen']).toEqual({ input: 1.5, output: 7.5, cachedInput: 0.075 });
    // 1573 (2026-12-18): Helium, Google's page: the same figures as Hydrogen (which stays: it is the fallback).
    expect(DEFAULT_PRICES['gemini-helium']).toEqual({ input: 1.5, output: 7.5, cachedInput: 0.075 });
    expect(DEFAULT_PRICES['Qwen/Qwen4-35B-A3B']).toEqual({ input: 0.06325, output: 0.3795, cachedInput: 0.0115 });
    expect(DEFAULT_PRICES['zai-org/GLM-5.3-Flash']).toEqual({ input: 0.115, output: 0.46, cachedInput: 0.02875 });
    expect(DEFAULT_PRICES[TEXT_CHAT_MODEL]).toBeDefined();
    expect(DEFAULT_PRICES['claude-opus-5-5']).toMatchObject({ input: 4, output: 20, cachedInput: 0.2, cacheWrite: 5 });
    expect(DEFAULT_PRICES['claude-haiku-5-5']).toMatchObject({ input: 0.1, output: 0.5 });
  });
});

describe('Mosaid IA on gemini-helium, gemini-4-hydrogen as fallback (Ali 2026-12-18)', () => {
  const MOSAID_IA = ['text_chat', 'actions_read', 'agent_route', 'agent_plan', 'agent_summary'] as const;

  it('the five Mosaid IA workflows: Helium first, Hydrogen low with its own (unchanged) cap as fallback; nothing else moved', () => {
    for (const w of MOSAID_IA) {
      const r = DEFAULT_ROUTES[w];
      expect(r).toMatchObject({ provider: 'google', model: 'gemini-helium', modelSource: 'fixed', options: { thinkingLevel: 'low' } });
      // 2026-12-18 "bigger answer budgets": 2048 (agent_plan 3072) on Helium; Hydrogen keeps 1024 (agent_plan 2048).
      expect(r.options).toEqual({ maxOutputTokens: w === 'agent_plan' ? 3072 : 2048, thinkingLevel: 'low' });
      expect(r.fallback).toEqual({ provider: 'google', model: 'gemini-4-hydrogen', options: { maxOutputTokens: w === 'agent_plan' ? 2048 : 1024, thinkingLevel: 'low' } });
      expect(r.fallback?.options).not.toBe(r.options);
      expect(r.escalation).toBeUndefined();
      expect(r.endpoint).toBeUndefined();
    }
    expect(DEFAULT_ROUTES.text_chat.envSwitch).toBe('TEXT_CHAT');
    expect(DEFAULT_ROUTES.actions_read.envSwitch).toBe('TEXT_CHAT');
    for (const w of ['agent_route', 'agent_plan', 'agent_summary'] as const) expect(DEFAULT_ROUTES[w]).not.toHaveProperty('envSwitch');
    // The Neon routes (inbox reader, document extraction) are unchanged.
    for (const w of ['inbox_read', 'doc_extract'] as const) {
      expect(DEFAULT_ROUTES[w]).toEqual({
        provider: 'google_interactions', model: 'gemini-4-neon', modelSource: 'fixed', options: { thinkingLevel: 'high', maxOutputTokens: 16_000 },
        fallback: { provider: 'anthropic', model: 'claude-opus-5-5', options: { reasoningEffort: 'medium', maxOutputTokens: 4_000 } }, envSwitch: 'INBOX_READER',
      });
    }
    // No route sends a temperature (Helium fixes temperature / topP / topK).
    for (const w of WORKFLOWS) {
      expect(DEFAULT_ROUTES[w].options).not.toHaveProperty('temperature');
      expect(DEFAULT_ROUTES[w].fallback?.options ?? {}).not.toHaveProperty('temperature');
    }
    expect(() => validateRoutes(DEFAULT_ROUTES, { prices: DEFAULT_PRICES })).not.toThrow();
  });

  it.each([
    ['404 model not found', 404],
    ['403 permission denied for this key', 403],
    ['400 model not supported', 400],
    ['500 server error', 500],
    ['503 unavailable', 503],
  ] as const)('Google refusing Helium (%s): the answer comes from Hydrogen, both attempts logged', async (_label, status) => {
    for (const w of MOSAID_IA) {
      const urls: string[] = [];
      const fetchFn: HttpFetch = async (url) => {
        urls.push(url);
        if (url.includes('/gemini-helium:')) return { ok: false, status, json: async () => ({ error: { code: status, message: 'models/gemini-helium is not found or not supported', status: 'NOT_FOUND' } }) };
        return { ok: true, status: 200, json: async () => ({ candidates: [{ finishReason: 'STOP', content: { parts: [{ text: 'HYDROGEN' }] } }], usageMetadata: { promptTokenCount: 100, candidatesTokenCount: 20 } }) };
      };
      const logs: UsageRecord[] = [];
      const reserved: PlannedAttempt[] = [];
      const r = createRouter({ routes: DEFAULT_ROUTES, adapters: { google: googleAdapter(fetchFn, 'test-key') }, prices: DEFAULT_PRICES, log: (x) => logs.push(x) });
      const a = await r.complete(w, ask('x'), sig(), { policy: { aiOn: true, reserve: async (p) => { reserved.push(p); return 'ok'; } } });
      expect(a).toMatchObject({ text: 'HYDROGEN', attempt: 'fallback', reason: 'provider_error', model: 'gemini-4-hydrogen' });
      expect(a.metering).toMatchObject({ model: 'gemini-4-hydrogen', fellBack: true });
      expect(urls.map((u) => u.split('/').pop())).toEqual(['gemini-helium:generateContent', 'gemini-4-hydrogen:generateContent']);
      expect(logs.map((l) => [l.model, l.attempt, l.outcome])).toEqual([['gemini-helium', 'primary', 'model_error'], ['gemini-4-hydrogen', 'fallback', 'ok']]);
      // Each attempt is reserved at its own model's price before it is sent.
      expect(reserved.map((p) => [p.model, p.attempt])).toEqual([['gemini-helium', 'primary'], ['gemini-4-hydrogen', 'fallback']]);
    }
  });

  it('the usage log of a failed attempt names the HTTP status and Google status word, nothing from the body', async () => {
    const KEY = 'AIzaFAKE-key-never-logged-0000';
    const fetchFn: HttpFetch = async (url) => {
      if (url.includes('/gemini-helium:')) return { ok: false, status: 429, json: async () => ({ error: { code: 429, status: 'RESOURCE_EXHAUSTED', message: `quota for ${KEY}: PROMPT-SECRET-TEXT` } }) };
      return { ok: false, status: 503, json: async () => ({ error: { code: 503, status: 'UNAVAILABLE', message: 'PROMPT-SECRET-TEXT overloaded' } }) };
    };
    const logs: UsageRecord[] = [];
    const r = createRouter({ routes: DEFAULT_ROUTES, adapters: { google: googleAdapter(fetchFn, KEY) }, prices: DEFAULT_PRICES, log: (x) => logs.push(x) });
    await expect(r.complete('text_chat', ask('PROMPT-SECRET-TEXT'), sig(), OPEN)).rejects.toMatchObject({ code: 'model_error' });
    expect(logs.map((l) => [l.model, l.outcome, l.httpStatus, l.upstreamReason])).toEqual([
      ['gemini-helium', 'model_error', 429, 'RESOURCE_EXHAUSTED'],
      ['gemini-4-hydrogen', 'model_error', 503, 'UNAVAILABLE'],
    ]);
    const line = JSON.stringify(logs);
    for (const s of [KEY, 'PROMPT', 'SECRET', 'quota', 'overloaded']) expect(line).not.toContain(s);
    // A successful attempt carries neither field.
    const ok = createRouter({ routes: DEFAULT_ROUTES, adapters: { google: fakeAdapter(() => textAnswer('x'), 'google') }, prices: DEFAULT_PRICES, log: (x) => logs.push(x) });
    await ok.complete('text_chat', ask('x'), sig(), OPEN);
    expect(logs.at(-1)).not.toHaveProperty('httpStatus');
    expect(logs.at(-1)).not.toHaveProperty('upstreamReason');
  });

  it('a Helium answer is used as is: no Hydrogen call (no fallback on success)', async () => {
    const urls: string[] = [];
    const fetchFn: HttpFetch = async (url) => {
      urls.push(url);
      return { ok: true, status: 200, json: async () => ({ candidates: [{ finishReason: 'STOP', content: { parts: [{ text: 'HELIUM' }] } }], usageMetadata: { promptTokenCount: 100, candidatesTokenCount: 20 } }) };
    };
    const r = createRouter({ routes: DEFAULT_ROUTES, adapters: { google: googleAdapter(fetchFn, 'test-key') }, prices: DEFAULT_PRICES, log: () => {} });
    const a = await r.complete('text_chat', ask('x'), sig(), OPEN);
    expect(a).toMatchObject({ text: 'HELIUM', attempt: 'primary', model: 'gemini-helium' });
    expect(a.metering.fellBack).toBe(false);
    expect(urls).toHaveLength(1);
  });

  it('no fallback when the caller gave up (its own timeout) or the budget refused the call: never a second paid call', async () => {
    const ac = new AbortController();
    const google = fakeAdapter(() => {
      ac.abort();
      return new AdapterError('model_timeout');
    }, 'google');
    const r = createRouter({ routes: DEFAULT_ROUTES, adapters: { google }, prices: DEFAULT_PRICES, log: () => {} });
    await expect(r.complete('text_chat', ask('x'), ac.signal, OPEN)).rejects.toMatchObject({ code: 'model_timeout' });
    expect(google.calls.map((c) => c.model)).toEqual(['gemini-helium']);
    const g2 = fakeAdapter(() => textAnswer('x'), 'google');
    const r2 = createRouter({ routes: DEFAULT_ROUTES, adapters: { google: g2 }, prices: DEFAULT_PRICES, log: () => {} });
    await expect(r2.complete('text_chat', ask('x'), sig(), { policy: { aiOn: true, reserve: async () => 'budget_exceeded' } })).rejects.toBeInstanceOf(RouterError);
    expect(g2.calls).toHaveLength(0);
  });

  it('Helium and Hydrogen refused at once: the text chat error stands, no third call', async () => {
    const google = fakeAdapter(() => new AdapterError('model_error'), 'google');
    const r = createRouter({ routes: DEFAULT_ROUTES, adapters: { google }, prices: DEFAULT_PRICES, log: () => {} });
    await expect(r.complete('agent_plan', ask('x'), sig(), OPEN)).rejects.toMatchObject({ code: 'model_error' });
    expect(google.calls.map((c) => c.model)).toEqual(['gemini-helium', 'gemini-4-hydrogen']);
  });

  it('rollback without code: the documented AI_ROUTES JSON puts all five back on Hydrogen with no fallback', () => {
    const rollback = Object.fromEntries(MOSAID_IA.map((w) => [w, { model: 'gemini-4-hydrogen', fallback: null }]));
    const t = loadRoutes(JSON.stringify(rollback), { production: true, prices: DEFAULT_PRICES });
    for (const w of MOSAID_IA) {
      expect(t[w]).toMatchObject({ provider: 'google', model: 'gemini-4-hydrogen', fallback: null, options: DEFAULT_ROUTES[w].options });
    }
    expect(t.inbox_read).toEqual(DEFAULT_ROUTES.inbox_read);
    expect(loadConfig({ ...ENV, AI_ROUTES: JSON.stringify(rollback) }).aiRoutes?.text_chat.model).toBe('gemini-4-hydrogen');
    // The exact text written in deploy/docker-compose.prod.yml (and the PR body) loads the same way.
    const compose = readFileSync(new URL('../../deploy/docker-compose.prod.yml', import.meta.url), 'utf8');
    const line = compose.split(/\r?\n/).find((l) => l.trim().startsWith("# AI_ROUTES='"));
    expect(line).toBeDefined();
    const pasted = line!.trim().slice("# AI_ROUTES='".length, -1);
    expect(JSON.parse(pasted)).toEqual(rollback);
    const fromCompose = loadRoutes(pasted, { production: true, prices: DEFAULT_PRICES });
    for (const w of MOSAID_IA) expect(fromCompose[w]).toMatchObject({ model: 'gemini-4-hydrogen', fallback: null });
  });

  it('a fallback equal to its primary is refused at start (the half rollback {"text_chat":{"model":"gemini-4-hydrogen"}})', () => {
    const half = JSON.stringify({ text_chat: { model: 'gemini-4-hydrogen' } });
    const e = (() => { try { loadRoutes(half, { production: true, prices: DEFAULT_PRICES }); } catch (x) { return x; } return null; })();
    expect(e).toBeInstanceOf(RouteConfigError);
    expect((e as RouteConfigError).names).toEqual(['text_chat.fallback.same']);
    expect((e as Error).message).not.toContain('hydrogen');
    expect(() => loadConfig({ ...ENV, AI_ROUTES: half })).toThrow(/config_invalid: .*AI_ROUTES/);
    // Same provider and model on another options set is still the same paid call: refused too.
    expect(() => loadRoutes(JSON.stringify({ agent_plan: { fallback: { provider: 'google', model: 'gemini-helium', options: { thinkingLevel: 'medium' } } } }))).toThrow(/agent_plan\.fallback\.same/);
    // A different fallback model is fine.
    expect(() => loadRoutes(JSON.stringify({ text_chat: { model: 'gemini-4-hydrogen', fallback: { provider: 'google', model: 'gemini-helium', options: { thinkingLevel: 'low' } } } }), { prices: DEFAULT_PRICES })).not.toThrow();
  });
});

describe('server endpoint configuration', () => {
  const endpoint = { name: 'gpu1', baseUrl: 'https://inference.example.test/v1/', apiKeyEnv: 'AI_ENDPOINT_GPU1_KEY',
    kind: 'self_hosted', zeroRetention: true };
  const env = { ...ENV, AI_ENDPOINTS: JSON.stringify([endpoint]), AI_ENDPOINT_GPU1_KEY: 'test-only-not-a-real-key' };

  it('loads an idle endpoint without approving a workflow or copying the key into configuration', () => {
    const config = loadConfig(env);
    expect(config.aiEndpoints?.get('gpu1')?.baseUrl).toBe('https://inference.example.test/v1');
    expect(config.aiEndpointKey?.('AI_ENDPOINT_GPU1_KEY')).toBe(env.AI_ENDPOINT_GPU1_KEY);
    expect(config.aiEndpointKey?.('PIN_PEPPER')).toBeUndefined();
    expect(JSON.stringify(config)).not.toContain(env.AI_ENDPOINT_GPU1_KEY);
    expect(config.aiRoutes).toEqual(DEFAULT_ROUTES);
    expect(loadConfig(ENV).aiEndpointKey).toBeUndefined();
    const route = { provider: 'openai_compat', endpoint: 'gpu1', model: 'test-model' };
    const prices = { 'test-model': { input: 1, output: 2, cachedInput: 0.1 } };
    expect(() => loadConfig({ ...env, AI_ROUTES: JSON.stringify({ agent_route: route }), AI_PRICES: JSON.stringify(prices) }))
      .toThrow(/config_invalid: .*AI_ROUTES/);
  });

  it.each(['http://localhost:8080/v1', 'https://example.test/v1?', 'https://example.test/v1#'])(
    'rejects unsafe endpoint URLs at production startup (%s)', baseUrl => {
      expect(() => loadConfig({ ...ENV, NODE_ENV: 'production', AI_ENDPOINTS: JSON.stringify([{ ...endpoint, baseUrl }]) }))
        .toThrow(/config_invalid: .*AI_ENDPOINTS/);
    });
});

describe('AI_ROUTES overrides', () => {
  it('changes only what it names; a named model wins over the switch', () => {
    // Since 2026-12-18 the default is Helium at thinking level low: the override names another model and level.
    const t = loadRoutes(JSON.stringify({ text_chat: { model: 'gemini-4-neon', options: { thinkingLevel: 'medium' } }, tender_read: { model: 'claude-sonnet-5-5' } }));
    expect(t.text_chat).toMatchObject({ provider: 'google', model: 'gemini-4-neon', options: { maxOutputTokens: 2048, thinkingLevel: 'medium' } });
    expect(t.actions_read).toEqual(DEFAULT_ROUTES.actions_read);
    expect(t.tender_read).toMatchObject({ model: 'claude-sonnet-5-5', modelSource: 'fixed' });
    expect(t.inbox_read).toEqual(DEFAULT_ROUTES.inbox_read);
  });

  it('a new provider does not inherit the old options', () => {
    const t = loadRoutes(JSON.stringify({ inbox_read: { provider: 'anthropic', model: 'claude-sonnet-5-5', options: { reasoningEffort: 'medium' } } }));
    expect(t.inbox_read.options).toEqual({ reasoningEffort: 'medium' });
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
    ['a non-Claude Bedrock model for company data', JSON.stringify({ inbox_read: { provider: 'bedrock', model: 'global.amazon.ergo-1.0', options: { reasoningEffort: 'low' } } }), 'inbox_read.model'],
    ['a Claude profile that can leave the EU', JSON.stringify({ tender_read: { provider: 'bedrock', model: 'global.anthropic.claude-sonnet-4-5-20250929-v1:0', options: { reasoningEffort: 'medium' } } }), 'tender_read.model'],
    ['Bedrock for the chat (not approved)', JSON.stringify({ text_chat: { provider: 'bedrock', model: 'eu.anthropic.claude-sonnet-4-5-20250929-v1:0', options: { reasoningEffort: 'low' } } }), 'text_chat.provider'],
    ['Gemini for a tender workflow (not approved)', JSON.stringify({ tender_read: { provider: 'google', model: 'gemini-4-neon' } }), 'tender_read.provider'],
    ['Claude for the chat (not approved)', JSON.stringify({ text_chat: { provider: 'anthropic', model: 'claude-haiku-5-5' } }), 'text_chat.provider'],
    ['an unapproved fallback', JSON.stringify({ text_chat: { fallback: { provider: 'bedrock', model: 'global.amazon.ergo-1.0', options: { reasoningEffort: 'low' } } } }), 'text_chat.provider'],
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
    const raw = JSON.stringify({ text_chat: { provider: 'fake', model: 'f', fallback: null } });
    expect(loadRoutes(raw).text_chat.provider).toBe('fake');
    expect(() => loadRoutes(raw, { production: true })).toThrow(/text_chat\.fake/);
    // A local primary may not keep the default Hydrogen fallback (2026-12-18): it would weaken the data terms.
    expect(() => loadRoutes(JSON.stringify({ text_chat: { provider: 'fake', model: 'f' } }))).toThrow(/text_chat\.fallback\.retention/);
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
    expect(google.calls[0]).toMatchObject({ model: 'gemini-helium', options: { maxOutputTokens: 2048, thinkingLevel: 'low' } });
    expect(a).toMatchObject({ workflow: 'text_chat', provider: 'google', attempt: 'primary', reason: null, text: 'ANSWER-SECRET-TEXT' });
    expect(logs).toEqual([
      { workflow: 'text_chat', provider: 'google', model: 'gemini-helium', attempt: 'primary', outcome: 'ok', reason: null, inputTokens: 1_000_000, outputTokens: 100_000, cachedTokens: 0, cacheWriteTokens: 0, latencyMs: 0, costUsd: 2.25 },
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

  const PAY_TOOLS = [
    'paie_bulletins', 'payroll.list', 'payroll.run_pay', 'payroll_run_list', 'rh_dossiers', 'rh_dossier', 'salaires', 'employees_salary',
    'salary_advances.give', 'fiche_de_paie', 'payslips.list', 'payslips_list', 'pay_runs.open', 'pay_runs_list', 'employee_pay_profile',
    'occasional_payees_list', 'cnss_month', 'dts_year', 'payrollRunList', 'getPayslip', 'paie-liste', 'hr-list', 'conges_liste',
    'remuneration_lire', 'pay_rubrics.list', 'employee_rib_get', 'avance_salaire', 'ir.declare', 'bulletin_pdf',
  ];
  const ALLOWED_TOOLS = [
    'payments.list', 'payments', 'paiement_enregistrer', 'pay_basis', 'stock', 'stock_mouvement', 'pointage_saisir', 'caisses',
    'compta_tableau_de_bord', 'creances_clients', 'dettes_fournisseurs', 'totaux', 'rechercher', 'consulter', 'devis_creer', 'virement_executer',
  ];

  it('the pay / RH name belt: refuses every pay namespace, keeps payments and the ordinary tools', () => {
    for (const n of PAY_TOOLS) expect(FORBIDDEN_TOOL.test(n), n).toBe(true);
    for (const n of ALLOWED_TOOLS) expect(FORBIDDEN_TOOL.test(n), n).toBe(false);
  });

  it('refuses a request offering a pay / RH tool, or carrying one in the conversation (the database wall stays the guard)', async () => {
    const google = fakeAdapter(() => textAnswer('x'), 'google');
    const r = createRouter({ routes: DEFAULT_ROUTES, adapters: { google }, prices: DEFAULT_PRICES, log: () => {} });
    for (const name of PAY_TOOLS) {
      await expect(r.complete('text_chat', ask('x', [tool('stock'), tool(name)]), sig(), OPEN)).rejects.toMatchObject({ code: 'forbidden_tool' });
    }
    const withCall: ChatRequest = { ...ask('x', [tool('stock')]), messages: [{ role: 'model', parts: [{ kind: 'toolCall', call: { id: '1', name: 'payslips.list', args: {} } }] }] };
    const withResult: ChatRequest = { ...ask('x', [tool('stock')]), messages: [{ role: 'user', parts: [{ kind: 'toolResult', id: '1', name: 'pay_runs_list', result: {} }] }] };
    await expect(r.complete('text_chat', withCall, sig(), OPEN)).rejects.toMatchObject({ code: 'forbidden_tool' });
    await expect(r.complete('text_chat', withResult, sig(), OPEN)).rejects.toMatchObject({ code: 'forbidden_tool' });
    expect(google.calls).toHaveLength(0);
    await r.complete('text_chat', ask('x', ALLOWED_TOOLS.map(tool)), sig(), OPEN);
    expect(google.calls).toHaveLength(1);
  });

  it('refuses an answer that calls a pay / RH tool, on any route (with or without escalation, primary or fallback)', async () => {
    const payCall = { ...textAnswer(''), toolCalls: [{ id: '1', name: 'payslips.list', args: {} }] };
    const google = fakeAdapter(() => payCall, 'google');
    const r = createRouter({ routes: DEFAULT_ROUTES, adapters: { google }, prices: DEFAULT_PRICES, log: () => {} });
    const err = (await r.complete('text_chat', ask('x', [tool('stock')]), sig(), OPEN).catch((e: unknown) => e)) as RouterError;
    expect(err.code).toBe('forbidden_tool');
    expect(err.usage.inputTokens).toBe(100);
    const gi = fakeAdapter(() => new AdapterError('model_error'), 'google_interactions');
    const an = fakeAdapter(() => payCall, 'anthropic');
    const r2 = createRouter({ routes: DEFAULT_ROUTES, adapters: { google_interactions: gi, anthropic: an }, prices: DEFAULT_PRICES, log: () => {} });
    await expect(r2.complete('inbox_read', ask('x'), sig(), OPEN)).rejects.toMatchObject({ code: 'forbidden_tool' });
  });

  describe("the company's rules, before every attempt", () => {
    it('switch off (or no policy at all): no call, nothing reserved', async () => {
      const google = fakeAdapter(() => textAnswer('x'), 'google');
      const reserve = vi.fn(async (): Promise<ReserveResult> => 'ok');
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
      await expect(r.complete('inbox_read', ask('x'), sig(), { policy: { aiOn: true, reserve: async () => 'budget_exceeded' } })).rejects.toMatchObject({ code: 'budget_exceeded' });
      expect(gi.calls).toHaveLength(0);
      expect(an.calls).toHaveLength(0);
      // Primary reserved and failed; the fallback's own reservation refused: the fallback is not called.
      const err = (await r
        .complete('inbox_read', ask('x'), sig(), {
          policy: {
            aiOn: true,
            reserve: async (a) => {
              seen.push(a);
              return a.attempt === 'primary' ? 'ok' : 'budget_exceeded';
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

    it('reserve says ai_data_not_accepted (terms wall): that code, no call, no fallback', async () => {
      const gi = fakeAdapter(() => textAnswer('x'), 'google_interactions');
      const an = fakeAdapter(() => textAnswer('x'), 'anthropic');
      const r = createRouter({ routes: DEFAULT_ROUTES, adapters: { google_interactions: gi, anthropic: an }, prices: DEFAULT_PRICES, log: () => {} });
      await expect(r.complete('inbox_read', ask('x'), sig(), { policy: { aiOn: true, reserve: async () => 'ai_data_not_accepted' } })).rejects.toMatchObject({ code: 'ai_data_not_accepted' });
      expect(gi.calls.length + an.calls.length).toBe(0);
    });

    it.each([
      ['ai_data_not_accepted', new Error('ai_data_not_accepted'), 'ai_data_not_accepted'],
      ['ai_budget_exceeded', new Error('ai_budget_exceeded'), 'budget_exceeded'],
      ['anything else', new Error('connection reset'), 'reserve_failed'],
      ['a non-Error', 'boom', 'reserve_failed'],
    ])('reserve throws on the primary (%s): mapped code, zero adapter calls, no fallback', async (_n, thrown, code) => {
      const gi = fakeAdapter(() => textAnswer('x'), 'google_interactions');
      const an = fakeAdapter(() => textAnswer('x'), 'anthropic');
      const r = createRouter({ routes: DEFAULT_ROUTES, adapters: { google_interactions: gi, anthropic: an }, prices: DEFAULT_PRICES, log: () => {} });
      const err = (await r
        .complete('inbox_read', ask('x'), sig(), {
          policy: {
            aiOn: true,
            reserve: async () => {
              throw thrown;
            },
          },
        })
        .catch((e: unknown) => e)) as RouterError;
      expect(err).toBeInstanceOf(RouterError);
      expect(err.code).toBe(code);
      expect(gi.calls.length + an.calls.length).toBe(0);
    });

    it('reserve throws on the fallback: that code, the fallback is not called, the primary usage is kept', async () => {
      const billed = { inputTokens: 500, outputTokens: 7, cachedTokens: 0, cacheWriteTokens: 0 };
      const gi = fakeAdapter(() => new AdapterError('model_error', billed), 'google_interactions');
      const an = fakeAdapter(() => textAnswer('x'), 'anthropic');
      const r = createRouter({ routes: DEFAULT_ROUTES, adapters: { google_interactions: gi, anthropic: an }, prices: DEFAULT_PRICES, log: () => {} });
      const reserve = async (a: PlannedAttempt): Promise<ReserveResult> => {
        if (a.attempt === 'fallback') throw new Error('ai_data_not_accepted');
        return 'ok';
      };
      const err = (await r.complete('inbox_read', ask('x'), sig(), { policy: { aiOn: true, reserve } }).catch((e: unknown) => e)) as RouterError;
      expect(err.code).toBe('ai_data_not_accepted');
      expect(err.usage).toEqual(billed);
      expect(gi.calls).toHaveLength(1);
      expect(an.calls).toHaveLength(0);
    });

    it('an unknown (non-adapter) error never reaches the fallback', async () => {
      // The usage logger throws: the error escaping the primary attempt is not an AdapterError.
      const an = fakeAdapter(() => textAnswer('x'), 'anthropic');
      const log = () => {
        throw new TypeError('logger down');
      };
      const r = createRouter({ routes: DEFAULT_ROUTES, adapters: { google_interactions: fakeAdapter(() => new AdapterError('model_error'), 'google_interactions'), anthropic: an }, prices: DEFAULT_PRICES, log });
      await expect(r.complete('inbox_read', ask('x'), sig(), OPEN)).rejects.toMatchObject({ code: 'model_error' });
      expect(an.calls).toHaveLength(0);
    });

    it('approved providers per workflow = today, plus Bedrock wherever Claude is; checked again at call time', async () => {
      expect(APPROVED).toEqual({
        voice_chat: ['google_live'],
        text_chat: ['google'],
        actions_read: ['google'],
        actions_draft: [],
        actions_commit: [],
        inbox_read: ['google_interactions', 'anthropic', 'bedrock'],
        tender_read: ['anthropic', 'bedrock'],
        tender_scan: [],
        tender_advice: ['anthropic', 'bedrock'],
        notice_parse: ['anthropic', 'bedrock'],
        nightly_summary: [],
        // B1: the agent on the chat's provider only, doc_extract on the inbox reader's three.
        agent_route: ['google'],
        agent_plan: ['google'],
        agent_summary: ['google'],
        doc_extract: ['google_interactions', 'anthropic', 'bedrock'],
        capture_read: ['google'],
      });
      // Bedrock exactly where Anthropic is (Claude through Bedrock), nowhere else.
      for (const w of WORKFLOWS) expect(APPROVED[w].includes('bedrock'), w).toBe(APPROVED[w].includes('anthropic'));
      expect(Object.isFrozen(APPROVED) && Object.values(APPROVED).every((l) => Object.isFrozen(l))).toBe(true);
      // Every default route only uses approved providers.
      for (const w of WORKFLOWS) {
        const r = DEFAULT_ROUTES[w];
        if (r.provider === 'off') continue;
        for (const t of [r, ...(r.fallback ? [r.fallback] : [])]) expect(APPROVED[w], w).toContain(t.provider);
      }
      const bedrock = fakeAdapter(() => textAnswer('x'), 'bedrock');
      const reserve = vi.fn(async (): Promise<ReserveResult> => 'ok');
      const routes = table({ text_chat: { provider: 'bedrock', model: 'global.amazon.ergo-1.0', modelSource: 'fixed', options: { reasoningEffort: 'low' }, fallback: null } });
      expect(() => validateRoutes(routes)).toThrow(/text_chat\.provider/);
      const r = createRouter({ routes, adapters: { bedrock }, prices: DEFAULT_PRICES, log: () => {} });
      await expect(r.complete('text_chat', ask('x'), sig(), { policy: { aiOn: true, reserve } })).rejects.toMatchObject({ code: 'provider_not_approved' });
      expect(bedrock.calls).toHaveLength(0);
      expect(reserve).not.toHaveBeenCalled();
    });

    it('Bedrock for company data: Claude ids only (in-region or eu. profile), at load and at call; defaults never use it', async () => {
      for (const w of WORKFLOWS) {
        const r = DEFAULT_ROUTES[w];
        expect([r.provider, r.fallback?.provider, r.escalation?.strong.provider], w).not.toContain('bedrock');
      }
      const ok = loadRoutes(JSON.stringify({ inbox_read: { provider: 'bedrock', model: 'eu.anthropic.claude-opus-4-1-20250805-v1:0', options: { reasoningEffort: 'medium' } } }));
      expect(ok.inbox_read).toMatchObject({ provider: 'bedrock', model: 'eu.anthropic.claude-opus-4-1-20250805-v1:0' });
      expect(() => loadRoutes(JSON.stringify({ notice_parse: { provider: 'bedrock', model: 'anthropic.claude-haiku-4-5-20251001-v1:0', options: { reasoningEffort: 'low' } } }))).not.toThrow();
      // A tender route on Bedrock takes its model from the company switch: a non-Bedrock-Claude name is refused at call.
      const bedrock = fakeAdapter(() => textAnswer('x'), 'bedrock');
      const routes = table({ tender_read: { provider: 'bedrock', model: null, modelSource: 'company_switch', options: { reasoningEffort: 'medium' }, fallback: null } });
      expect(() => validateRoutes(routes)).not.toThrow();
      // B1: an unpriced model is refused before any call, so the Bedrock id gets a (test) price here.
      const prices = { ...DEFAULT_PRICES, 'eu.anthropic.claude-sonnet-4-5-20250929-v1:0': { input: 3, output: 15, cachedInput: 0.3 } };
      const r = createRouter({ routes, adapters: { bedrock }, prices, log: () => {} });
      for (const m of ['claude-sonnet-5-5', 'global.amazon.ergo-1.0', 'us.anthropic.claude-sonnet-4-5-20250929-v1:0', 'meta.llama3-70b-instruct-v1:0']) {
        await expect(r.complete('tender_read', ask('x'), sig(), { ...OPEN, switchModel: m }), m).rejects.toMatchObject({ code: 'provider_not_approved' });
      }
      expect(bedrock.calls).toHaveLength(0);
      await r.complete('tender_read', ask('x'), sig(), { ...OPEN, switchModel: 'eu.anthropic.claude-sonnet-4-5-20250929-v1:0' });
      expect(bedrock.calls).toHaveLength(1);
    });

    it('mayLeave can only narrow MAY_LEAVE, never widen it', async () => {
      const google = fakeAdapter(() => textAnswer('x'), 'google');
      const narrow = createRouter({ routes: DEFAULT_ROUTES, mayLeave: { ...MAY_LEAVE, text_chat: false }, adapters: { google }, prices: DEFAULT_PRICES, log: () => {} });
      await expect(narrow.complete('text_chat', ask('x'), sig(), OPEN)).rejects.toMatchObject({ code: 'not_allowed_to_leave' });
      const anthropic = fakeAdapter(() => textAnswer('x'), 'anthropic');
      const routes = table({ actions_commit: { provider: 'anthropic', model: 'claude-opus-5-5', modelSource: 'fixed', options: {}, fallback: null } });
      const wide = createRouter({ routes, mayLeave: { ...MAY_LEAVE, actions_commit: true }, adapters: { anthropic }, prices: DEFAULT_PRICES, log: () => {} });
      await expect(wide.complete('actions_commit', ask('x'), sig(), OPEN)).rejects.toMatchObject({ code: 'not_allowed_to_leave' });
      expect(google.calls.length + anthropic.calls.length).toBe(0);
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
      expect(WORKFLOWS.filter((w) => MAY_LEAVE[w]).sort()).toEqual(['actions_read', 'agent_plan', 'agent_route', 'agent_summary', 'capture_read', 'doc_extract', 'inbox_read', 'notice_parse', 'tender_advice', 'tender_read', 'text_chat', 'voice_chat']);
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
    // actions_commit may not leave the server today (MAY_LEAVE, APPROVED): the escalation logic is tested
    // on the local fake adapter, a small model and a strong one told apart by name.
    const routes = table({
      actions_commit: {
        provider: 'fake',
        model: 'fake-small',
        modelSource: 'fixed',
        options: {},
        fallback: null,
        escalation: { strong: { provider: 'fake', model: 'fake-strong', options: { reasoningEffort: 'medium' } }, onToolFailure: true, maxModules: 1 },
      },
    });
    const tools = [tool('paiement_enregistrer'), tool('stock_mouvement')];
    const call = (name: string, args: Record<string, unknown> = {}) => ({ id: name, name, args });
    const setup = (primary: Parameters<typeof fakeAdapter>[0]) => {
      const fake = fakeAdapter((c) => (c.model === 'fake-strong' ? { ...textAnswer(''), toolCalls: [call('paiement_enregistrer', { montant: 1 })] } : primary(c)), 'fake');
      const small = () => fake.calls.filter((c) => c.model === 'fake-small');
      const strong = () => fake.calls.filter((c) => c.model === 'fake-strong');
      expect(() => validateRoutes(routes)).not.toThrow();
      return { small, strong, r: createRouter({ routes, adapters: { fake }, prices: DEFAULT_PRICES, log: () => {} }) };
    };

    it('a good single-module tool call stays on the primary', async () => {
      const { strong, r } = setup(() => ({ ...textAnswer(''), toolCalls: [call('paiement_enregistrer', { montant: 5 })] }));
      const a = await r.complete('actions_commit', ask('pay', tools), sig(), { ...OPEN, requireToolCall: true });
      expect(a).toMatchObject({ attempt: 'primary', provider: 'fake', model: 'fake-small' });
      expect(strong()).toHaveLength(0);
    });

    it.each([
      ['no tool call when one is required', () => textAnswer('I would pay'), {}],
      ['an undeclared tool', () => ({ ...textAnswer(''), toolCalls: [call('virement_executer')] }), {}],
      ['bad tool arguments', () => ({ ...textAnswer(''), toolCalls: [call('paiement_enregistrer')], stopReason: 'tool_args_invalid' }), {}],
      ['the caller check refuses the call', () => ({ ...textAnswer(''), toolCalls: [call('paiement_enregistrer', { montant: -1 })] }), { checkToolCall: (c: { args: Record<string, unknown> }) => Number(c.args.montant) > 0 }],
      ['a provider error', () => new AdapterError('model_error'), {}],
    ])('tool failure (%s) -> the strong model', async (_n, script, extra) => {
      const { strong, r } = setup(script as Parameters<typeof fakeAdapter>[0]);
      const a = await r.complete('actions_commit', ask('pay', tools), sig(), { ...OPEN, requireToolCall: true, ...extra });
      expect(a).toMatchObject({ attempt: 'escalation', reason: 'tool_failure', provider: 'fake', model: 'fake-strong' });
      expect(strong()).toHaveLength(1);
    });

    it('a plan over several modules -> the strong model (from the answer, or known before the call)', async () => {
      const s1 = setup(() => ({ ...textAnswer(''), toolCalls: [call('paiement_enregistrer', { montant: 1 }), call('stock_mouvement', { quantite: 1 })] }));
      expect(await s1.r.complete('actions_commit', ask('both', tools), sig(), OPEN)).toMatchObject({ attempt: 'escalation', reason: 'multi_module' });
      const s2 = setup(() => textAnswer('never'));
      expect(await s2.r.complete('actions_commit', ask('both', tools), sig(), { ...OPEN, plannedModules: ['payments', 'stock'] })).toMatchObject({ attempt: 'escalation', reason: 'multi_module' });
      expect(s2.small()).toHaveLength(0);
    });

    it('is configurable: onToolFailure false and maxModules 0 keep the primary', async () => {
      const off = table({ actions_commit: { ...routes.actions_commit, escalation: { ...routes.actions_commit.escalation!, onToolFailure: false, maxModules: 0 } } });
      const fake = fakeAdapter(() => ({ ...textAnswer(''), toolCalls: [call('paiement_enregistrer'), call('stock_mouvement')] }), 'fake');
      const r = createRouter({ routes: off, adapters: { fake }, prices: DEFAULT_PRICES, log: () => {} });
      expect(await r.complete('actions_commit', ask('x', tools), sig(), { ...OPEN, requireToolCall: true, plannedModules: ['a', 'b', 'c'] })).toMatchObject({ attempt: 'primary' });
      expect(fake.calls.filter((c) => c.model === 'fake-strong')).toHaveLength(0);
    });
  });
});

describe('cost estimate', () => {
  it.each([
    ['Qwen/Qwen4-35B-A3B', 0.055, 0.01, 0.33],
    ['zai-org/GLM-5.3-Flash', 0.10, 0.025, 0.40],
  ] as const)('converts published ex-VAT EUR once for %s', (model, input, cached, output) => {
    const observed = estimateCostUsd(DEFAULT_PRICES, model, {
      inputTokens: 2_000_000, cachedTokens: 1_000_000, outputTokens: 1_000_000, cacheWriteTokens: 0,
    });
    expect(observed).toBeCloseTo((input + cached + output) * 1.15, 8);
  });
  it('prices plain, cached and cache-write input separately; unknown model = null', () => {
    expect(estimateCostUsd(DEFAULT_PRICES, 'claude-opus-5-5', { inputTokens: 1_000_000, outputTokens: 0, cachedTokens: 500_000, cacheWriteTokens: 100_000 })).toBe(0.4 * 4 + 0.5 * 0.2 + 0.1 * 5);
    expect(estimateCostUsd(DEFAULT_PRICES, 'gemini-unpriced-test', { inputTokens: 1, outputTokens: 1, cachedTokens: 0, cacheWriteTokens: 0 })).toBeNull();
    // Hydrogen (1520, unconfirmed against Google's page): 1.5 in / 7.5 out / 0.075 cache read per million.
    expect(estimateCostUsd(DEFAULT_PRICES, 'gemini-4-hydrogen', { inputTokens: 1_000_000, outputTokens: 100_000, cachedTokens: 200_000, cacheWriteTokens: 0 })).toBeCloseTo(0.8 * 1.5 + 0.1 * 7.5 + 0.2 * 0.075, 9);
    // Helium (1573, Google's page 2026-12-18): the same figures.
    expect(estimateCostUsd(DEFAULT_PRICES, 'gemini-helium', { inputTokens: 1_000_000, outputTokens: 100_000, cachedTokens: 200_000, cacheWriteTokens: 0 })).toBeCloseTo(0.8 * 1.5 + 0.1 * 7.5 + 0.2 * 0.075, 9);
    // Ergo-1.0 global (model card): 1 in / 3 out / 0.03 cache read / 1.25 cache write per million.
    expect(estimateCostUsd(DEFAULT_PRICES, 'global.amazon.ergo-1.0', { inputTokens: 2_500_000, outputTokens: 1_000_000, cachedTokens: 2_000_000, cacheWriteTokens: 0 })).toBeCloseTo(0.5 + 0.06 + 3, 6);
  });
});

describe('Mosaid IA tier and spend guard', () => {
  it('lowers chat at 80% without changing the configured route, then stops at 100%', async () => {
    const google = fakeAdapter(() => textAnswer('ok'), 'google');
    const routes = table({});
    routes.text_chat.options = { ...routes.text_chat.options, thinkingLevel: 'high' };
    const reserve = vi.fn(OPEN.policy.reserve);
    const router = createRouter({ routes, adapters: { google }, prices: DEFAULT_PRICES, log: () => {} });
    const credits = { currentTier: 'pro', throttleState: 'warning_80', xhighAllowed: false } as const;
    await router.complete('text_chat', ask('hello'), sig(), { policy: { aiOn: true, reserve, credits } });
    expect(google.calls[0]?.options.thinkingLevel).toBe('low');
    expect(routes.text_chat.options.thinkingLevel).toBe('high');
    await expect(router.complete('text_chat', ask('hello'), sig(), {
      policy: { aiOn: true, reserve, credits: { ...credits, throttleState: 'exhausted' } },
    })).rejects.toMatchObject({ code: 'budget_exceeded' });
    expect(google.calls).toHaveLength(1);
    expect(reserve).toHaveBeenCalledTimes(1);
  });

  it.each(['basic', 'trial', 'pro'] as const)('stops disallowed xhigh on %s before reserving', async currentTier => {
    const google = fakeAdapter(() => textAnswer('unexpected'), 'google');
    const routes = table({});
    routes.text_chat.options = { thinkingLevel: 'xhigh' };
    const reserve = vi.fn(OPEN.policy.reserve);
    const router = createRouter({ routes, adapters: { google }, prices: DEFAULT_PRICES, log: () => {} });
    await expect(router.complete('text_chat', ask('test'), sig(), { policy: {
      aiOn: true, reserve, credits: { currentTier, xhighAllowed: false, throttleState: currentTier === 'pro' ? 'warning_80' : 'ok' },
    } })).rejects.toMatchObject({ code: 'budget_exceeded' });
    expect(google.calls).toHaveLength(0);
    expect(reserve).not.toHaveBeenCalled();
  });
});
