// B1 inference gateway: named endpoints (AI_ENDPOINTS), the agent workflows, unpriced models refused,
// metering, the fallback's data-terms rule, structured output (zod, one repair, fallback,
// invalid_model_output) and the text chat's workflow choice. Fake adapters only: no network, no key, no cost.
import { describe, expect, it, vi } from 'vitest';
import { z } from '@erp/contract';
import { isAiChannel } from '../src/ai/channel.js';
import { buildGoogleBody } from '../src/ai/router/adapters/google.js';
import { fakeAdapter, textAnswer } from '../src/ai/router/adapters/fake.js';
import type { UsageRecord } from '../src/ai/router/cost.js';
import { checkBaseUrl, loadEndpoints } from '../src/ai/router/endpoints.js';
import { createRouter, FORBIDDEN_TOOL, RouterError, type ReserveResult } from '../src/ai/router/router.js';
import { APPROVED_ENDPOINTS, DEFAULT_PRICES, DEFAULT_ROUTES, fallbackKeepsTerms, loadRoutes, RouteConfigError, validateRoutes, zeroRetention } from '../src/ai/router/routes.js';
import { completeStructured, jsonSchemaOf, parseStructured, stripCodeFence } from '../src/ai/router/structured.js';
import { AdapterError, WORKFLOWS, type ChatRequest, type RouteTable } from '../src/ai/router/types.js';
import { VOICE_TOOLS } from '../src/voice-chat/tools.js';
import { geminiTextChatClient, realGeminiTextChatClient, TEXT_CHAT_GENERATION_CONFIG, textChatWorkflow, type TextChatFetch } from '../src/text-chat/client.js';

const sig = () => new AbortController().signal;
const OPEN = { policy: { aiOn: true, reserve: async (): Promise<ReserveResult> => 'ok' } };
const ask = (text: string): ChatRequest => ({ system: 'SYSTEM-SECRET-TEXT', cacheable: '', messages: [{ role: 'user', parts: [{ kind: 'text', text }] }] });
const table = (patch: Partial<RouteTable>): RouteTable => ({ ...structuredClone(DEFAULT_ROUTES), ...patch });
const EP = (o: Record<string, unknown> = {}) => ({ name: 'gpu1', baseUrl: 'https://llm.example.test/v1', apiKeyEnv: 'AI_ENDPOINT_GPU1_KEY', kind: 'self_hosted', zeroRetention: true, ...o });
const configError = (f: () => unknown): RouteConfigError => {
  try {
    f();
  } catch (e) {
    if (e instanceof RouteConfigError) return e;
    throw e;
  }
  throw new Error('no error');
};

describe('named endpoints (AI_ENDPOINTS)', () => {
  it('loads a valid list; absent or blank = none', () => {
    expect(loadEndpoints(undefined).size).toBe(0);
    expect(loadEndpoints('  ').size).toBe(0);
    const t = loadEndpoints(JSON.stringify([EP(), EP({ name: 'hosted', baseUrl: 'https://api.provider.test/v1/', kind: 'provider', zeroRetention: false, apiKeyEnv: 'AI_ENDPOINT_HOSTED', timeoutMs: 5000 })]), { production: true });
    expect([...t.keys()]).toEqual(['gpu1', 'hosted']);
    expect(t.get('hosted')).toMatchObject({ baseUrl: 'https://api.provider.test/v1', kind: 'provider', zeroRetention: false, timeoutMs: 5000 });
  });

  it.each([
    ['plain http to an outside host', EP({ baseUrl: 'http://llm.example.test/v1' }), 'AI_ENDPOINTS[0].baseUrl'],
    ['credentials in the URL', EP({ baseUrl: 'https://user:secret-pass@llm.example.test/v1' }), 'AI_ENDPOINTS[0].baseUrl'],
    ['a query string', EP({ baseUrl: 'https://llm.example.test/v1?key=secret-q' }), 'AI_ENDPOINTS[0].baseUrl'],
    ['another scheme', EP({ baseUrl: 'ftp://llm.example.test/v1' }), 'AI_ENDPOINTS[0].baseUrl'],
    ['not a URL', EP({ baseUrl: 'llm.example.test' }), 'AI_ENDPOINTS[0].baseUrl'],
    ['a key variable that could be another secret', EP({ apiKeyEnv: 'DATABASE_URL' }), 'AI_ENDPOINTS[0].apiKeyEnv'],
    ['the Gemini key', EP({ apiKeyEnv: 'GEMINI_API_KEY' }), 'AI_ENDPOINTS[0].apiKeyEnv'],
    ['an unknown kind', EP({ kind: 'cloud' }), 'AI_ENDPOINTS[0].kind'],
    ['zeroRetention missing', { name: 'gpu1', baseUrl: 'https://llm.example.test/v1', apiKeyEnv: 'AI_ENDPOINT_GPU1_KEY', kind: 'self_hosted' }, 'AI_ENDPOINTS[0].zeroRetention'],
    ['an unknown field (a key pasted in)', EP({ apiKey: 'sk-secret-pasted' }), 'AI_ENDPOINTS[0]'],
    ['a bad name', EP({ name: '../x' }), 'AI_ENDPOINTS[0].name'],
  ])('refuses %s, naming the field and never the value', (_n, entry, field) => {
    const e = configError(() => loadEndpoints(JSON.stringify([entry])));
    expect(e.names).toContain(field);
    expect(e.message).not.toMatch(/secret|example\.test|DATABASE_URL|GEMINI_API_KEY/);
  });

  it('refuses duplicate names and broken JSON', () => {
    expect(configError(() => loadEndpoints(JSON.stringify([EP(), EP()]))).names).toEqual(['AI_ENDPOINTS[1].name']);
    expect(configError(() => loadEndpoints('[{')).names).toEqual(['AI_ENDPOINTS']);
    expect(configError(() => loadEndpoints('{}')).names).toEqual(['AI_ENDPOINTS']);
  });

  it('plain http only for localhost / 127.0.0.1 / [::1], and never in production', () => {
    for (const u of ['http://127.0.0.1:8000/v1', 'http://localhost:11434/v1', 'http://[::1]:8000/v1']) {
      expect(checkBaseUrl(u), u).not.toBeNull();
      expect(checkBaseUrl(u, { production: true }), u).toBeNull();
    }
    expect(checkBaseUrl('http://10.0.0.5:8000/v1')).toBeNull();
    expect(() => loadEndpoints(JSON.stringify([EP({ baseUrl: 'http://127.0.0.1:8000/v1' })]), { production: true })).toThrow(RouteConfigError);
  });
});

describe('routes and endpoints', () => {
  const endpoints = loadEndpoints(JSON.stringify([EP()]));

  it('a route naming an undeclared endpoint fails at load', () => {
    const raw = JSON.stringify({ text_chat: { provider: 'openai_compat', model: 'qwen3-8b', endpoint: 'nowhere' } });
    expect(configError(() => loadRoutes(raw, { endpoints })).names).toContain('text_chat.endpoint');
    // No AI_ENDPOINTS at all (config.ts loads the routes without endpoints): refused too.
    expect(configError(() => loadRoutes(raw)).names).toContain('text_chat.endpoint');
    // openai_compat without an endpoint, or an endpoint on another provider.
    expect(configError(() => loadRoutes(JSON.stringify({ text_chat: { provider: 'openai_compat', model: 'qwen3-8b' } }), { endpoints })).names).toContain('text_chat.endpoint');
    expect(configError(() => loadRoutes(JSON.stringify({ text_chat: { endpoint: 'gpu1' } }), { endpoints })).names).toContain('text_chat.endpoint');
    // Chat Completions has no Gemini thinking level.
    expect(configError(() => loadRoutes(JSON.stringify({ text_chat: { provider: 'openai_compat', model: 'qwen3-8b', endpoint: 'gpu1', options: { thinkingLevel: 'low' } } }), { endpoints })).names).toContain('text_chat.thinkingLevel');
  });

  it('a declared endpoint, even self-hosted, is approved for no workflow by default', () => {
    for (const w of WORKFLOWS) expect(APPROVED_ENDPOINTS[w], w).toEqual([]);
    expect(Object.isFrozen(APPROVED_ENDPOINTS) && Object.values(APPROVED_ENDPOINTS).every((l) => Object.isFrozen(l))).toBe(true);
    const raw = JSON.stringify({ text_chat: { provider: 'openai_compat', model: 'qwen3-8b', endpoint: 'gpu1', fallback: null } });
    expect(configError(() => loadRoutes(raw, { endpoints })).names).toEqual(['text_chat.provider']);
    // Keeping the default Hydrogen fallback (2026-12-18) behind a zero-retention endpoint is refused as well.
    const keepFallback = JSON.stringify({ text_chat: { provider: 'openai_compat', model: 'qwen3-8b', endpoint: 'gpu1' } });
    expect(configError(() => loadRoutes(keepFallback, { endpoints })).names).toEqual(['text_chat.provider', 'text_chat.fallback.retention']);
    // As a fallback too.
    const fb = JSON.stringify({ inbox_read: { fallback: { provider: 'openai_compat', model: 'qwen3-vl', endpoint: 'gpu1' } } });
    expect(configError(() => loadRoutes(fb, { endpoints })).names).toContain('inbox_read.provider');
  });

  it('with the price table: every fixed outside model must have a price', () => {
    expect(() => validateRoutes(DEFAULT_ROUTES, { prices: DEFAULT_PRICES })).not.toThrow();
    const raw = JSON.stringify({ text_chat: { model: 'gemini-9-unpriced' } });
    expect(() => loadRoutes(raw)).not.toThrow();
    expect(configError(() => loadRoutes(raw, { prices: DEFAULT_PRICES })).names).toEqual(['text_chat.price']);
  });

  it('data terms: a fallback never goes from zero retention to retention', () => {
    const t = loadEndpoints(JSON.stringify([EP({ name: 'zr', zeroRetention: true }), EP({ name: 'keeps', zeroRetention: false, kind: 'provider' })]));
    const zr = { provider: 'openai_compat' as const, endpoint: 'zr' };
    const keeps = { provider: 'openai_compat' as const, endpoint: 'keeps' };
    expect(zeroRetention(zr, t)).toBe(true);
    expect(zeroRetention(keeps, t)).toBe(false);
    expect(zeroRetention({ provider: 'google' }, t)).toBe(false);
    expect(zeroRetention({ provider: 'fake' }, t)).toBe(true);
    expect(zeroRetention({ provider: 'openai_compat', endpoint: 'undeclared' }, t)).toBe(false);
    expect(fallbackKeepsTerms(zr, keeps, t)).toBe(false);
    expect(fallbackKeepsTerms(zr, { provider: 'google' }, t)).toBe(false);
    expect(fallbackKeepsTerms(zr, { provider: 'fake' }, t)).toBe(true);
    expect(fallbackKeepsTerms(keeps, zr, t)).toBe(true);
    expect(fallbackKeepsTerms({ provider: 'google_interactions' }, { provider: 'anthropic' }, t)).toBe(true);
    // At load: a zero-retention primary (local here) with a retaining fallback is refused.
    const routes = table({ nightly_summary: { provider: 'fake', model: 'f', modelSource: 'fixed', options: {}, fallback: { provider: 'openai_compat', model: 'm', options: {}, endpoint: 'keeps' } } });
    expect(() => validateRoutes(routes, { endpoints: t })).toThrow(/nightly_summary\.fallback\.retention/);
  });
});

describe('the agent workflows', () => {
  it('agent_* = the text chat model, options and fallback (agent_plan: 1024 more on both); doc_extract = the inbox reader route', () => {
    for (const w of ['agent_route', 'agent_plan', 'agent_summary'] as const) {
      expect(DEFAULT_ROUTES[w]).toMatchObject({ provider: 'google', model: 'gemini-helium', modelSource: 'fixed', options: { thinkingLevel: 'low' } });
      expect(DEFAULT_ROUTES[w].fallback).toMatchObject({ provider: 'google', model: 'gemini-4-hydrogen', options: { thinkingLevel: 'low' } });
    }
    expect(DEFAULT_ROUTES.agent_route.options).toEqual(DEFAULT_ROUTES.text_chat.options);
    expect(DEFAULT_ROUTES.agent_summary.options).toEqual(DEFAULT_ROUTES.text_chat.options);
    expect(DEFAULT_ROUTES.agent_route.fallback).toEqual(DEFAULT_ROUTES.text_chat.fallback);
    expect(DEFAULT_ROUTES.agent_summary.fallback).toEqual(DEFAULT_ROUTES.text_chat.fallback);
    expect(DEFAULT_ROUTES.agent_plan.options).toEqual({ maxOutputTokens: 3072, thinkingLevel: 'low' });
    expect(DEFAULT_ROUTES.agent_plan.fallback?.options).toEqual({ maxOutputTokens: 2048, thinkingLevel: 'low' });
    expect(buildGoogleBody(DEFAULT_ROUTES.agent_route.options, ask('x')).generationConfig).toEqual(TEXT_CHAT_GENERATION_CONFIG);
    expect(DEFAULT_ROUTES.doc_extract).toEqual(DEFAULT_ROUTES.inbox_read);
    expect(DEFAULT_ROUTES.doc_extract).not.toBe(DEFAULT_ROUTES.inbox_read);
    expect(() => validateRoutes(DEFAULT_ROUTES, { prices: DEFAULT_PRICES })).not.toThrow();
  });

  it('an agent workflow cannot be sent to a provider the chat does not use', () => {
    expect(configError(() => loadRoutes(JSON.stringify({ agent_plan: { provider: 'anthropic', model: 'claude-opus-5-5' } }))).names).toEqual(['agent_plan.provider']);
    expect(configError(() => loadRoutes(JSON.stringify({ doc_extract: { provider: 'google', model: 'gemini-4-neon' } }))).names).toEqual(['doc_extract.provider']);
  });
});

describe('gateway calls', () => {
  it('an unpriced model is refused before any call and any reservation; the local fake needs no price', async () => {
    const google = fakeAdapter(() => textAnswer('x'), 'google');
    const reserve = vi.fn(async (): Promise<ReserveResult> => 'ok');
    const r = createRouter({ routes: table({ text_chat: { ...DEFAULT_ROUTES.text_chat, model: 'gemini-9-unpriced' } }), adapters: { google }, prices: DEFAULT_PRICES, log: () => {} });
    await expect(r.complete('text_chat', ask('x'), sig(), { policy: { aiOn: true, reserve } })).rejects.toMatchObject({ code: 'unpriced_model' });
    expect(google.calls).toHaveLength(0);
    expect(reserve).not.toHaveBeenCalled();
    // An unpriced fallback is refused too (the primary's error stands as spent, nothing more is called).
    const gi = fakeAdapter(() => new AdapterError('model_error'), 'google_interactions');
    const an = fakeAdapter(() => textAnswer('x'), 'anthropic');
    const r2 = createRouter({ routes: table({ inbox_read: { ...DEFAULT_ROUTES.inbox_read, fallback: { provider: 'anthropic', model: 'claude-unpriced-9', options: {} } } }), adapters: { google_interactions: gi, anthropic: an }, prices: DEFAULT_PRICES, log: () => {} });
    await expect(r2.complete('inbox_read', ask('x'), sig(), OPEN)).rejects.toMatchObject({ code: 'unpriced_model' });
    expect(an.calls).toHaveLength(0);
    const fake = fakeAdapter(() => textAnswer('ok'), 'fake');
    const local = createRouter({ routes: table({ nightly_summary: { provider: 'fake', model: 'unpriced-local', modelSource: 'fixed', options: {}, fallback: null } }), adapters: { fake }, prices: DEFAULT_PRICES, log: () => {} });
    await expect(local.complete('nightly_summary', ask('x'), sig(), OPEN)).resolves.toMatchObject({ text: 'ok' });
  });

  it('returns the metering the caller settles: provider, model, endpoint, tokens of every attempt, time, fell back', async () => {
    let t = 0;
    const gi = fakeAdapter(() => {
      t += 40;
      return new AdapterError('model_error', { inputTokens: 300, outputTokens: 0, cachedTokens: 0, cacheWriteTokens: 0 });
    }, 'google_interactions');
    const an = fakeAdapter(() => {
      t += 60;
      return textAnswer('{}', { inputTokens: 1000, outputTokens: 50, cachedTokens: 0, cacheWriteTokens: 0 });
    }, 'anthropic');
    const r = createRouter({ routes: DEFAULT_ROUTES, adapters: { google_interactions: gi, anthropic: an }, prices: DEFAULT_PRICES, log: () => {}, now: () => t });
    const a = await r.complete('doc_extract', ask('read'), sig(), OPEN);
    expect(a.metering).toEqual({
      provider: 'anthropic',
      model: 'claude-opus-5-5',
      endpoint: null,
      inputTokens: 1300,
      outputTokens: 50,
      ms: 100,
      fellBack: true,
      attempts: [
        { provider: 'google_interactions', model: 'gemini-4-neon', endpoint: null, attempt: 'primary', outcome: 'model_error', inputTokens: 300, outputTokens: 0, ms: 40 },
        { provider: 'anthropic', model: 'claude-opus-5-5', endpoint: null, attempt: 'fallback', outcome: 'ok', inputTokens: 1000, outputTokens: 50, ms: 60 },
      ],
    });
    const google = fakeAdapter(() => textAnswer('salut'), 'google');
    const r2 = createRouter({ routes: DEFAULT_ROUTES, adapters: { google }, prices: DEFAULT_PRICES, log: () => {} });
    expect((await r2.complete('agent_route', ask('x'), sig(), OPEN)).metering).toMatchObject({ provider: 'google', model: 'gemini-helium', endpoint: null, fellBack: false, inputTokens: 100, outputTokens: 20 });
  });

  it('runs every adapter call on the AI channel', async () => {
    let seen: boolean | null = null;
    const google = fakeAdapter(() => {
      seen = isAiChannel();
      return textAnswer('x');
    }, 'google');
    await createRouter({ routes: DEFAULT_ROUTES, adapters: { google }, prices: DEFAULT_PRICES, log: () => {} }).complete('agent_plan', ask('x'), sig(), OPEN);
    expect(seen).toBe(true);
  });
});

describe('structured output', () => {
  const Plan = z.object({ outil: z.enum(['caisses', 'stock']), limite: z.number().int().min(1).optional() }).strict();
  type Plan = z.infer<typeof Plan>;
  const routes = table({ doc_extract: { ...DEFAULT_ROUTES.doc_extract } });

  it('helpers: JSON schema without $schema, one fence stripped, no scraping of JSON inside prose', () => {
    const s = jsonSchemaOf(Plan);
    expect(s).not.toHaveProperty('$schema');
    expect(s).toMatchObject({ type: 'object', properties: { outil: { enum: ['caisses', 'stock'] } }, required: ['outil'] });
    expect(stripCodeFence('```json\n{"a":1}\n```')).toBe('{"a":1}');
    expect(stripCodeFence('```\n{"a":1}\n```\n')).toBe('{"a":1}');
    expect(stripCodeFence('Voici : ```json\n{"a":1}\n```')).toBe('Voici : ```json\n{"a":1}\n```');
    expect(parseStructured(Plan, 'Voici le plan : {"outil":"stock"}')).toEqual({ ok: false, errors: [expect.stringContaining('JSON')] });
    expect(parseStructured(Plan, '```json\n{"outil":"stock"}\n```')).toEqual({ ok: true, value: { outil: 'stock' } });
    const bad = parseStructured(Plan, '{"outil":"virement","limite":"secret-value-99"}');
    expect(bad.ok).toBe(false);
    if (!bad.ok) {
      expect(bad.errors.some((e) => e.startsWith('outil :'))).toBe(true);
      expect(bad.errors.join('\n')).not.toContain('secret-value-99');
    }
  });

  it('valid at once: asks for the JSON schema, validates with zod, no repair', async () => {
    const google = fakeAdapter(() => textAnswer('{"outil":"caisses"}'), 'google');
    const r = createRouter({ routes, adapters: { google }, prices: DEFAULT_PRICES, log: () => {} });
    const out = await completeStructured<Plan>(r, 'agent_plan', ask('solde ?'), Plan, sig(), OPEN);
    expect(out.value).toEqual({ outil: 'caisses' });
    expect(out.answer.attempt).toBe('primary');
    expect(google.calls).toHaveLength(1);
    expect(google.calls[0]!.req.jsonSchema).toEqual(jsonSchemaOf(Plan));
  });

  it('invalid -> ONE repair on the same target, carrying the errors; the logs never carry them', async () => {
    const logs: UsageRecord[] = [];
    const answers = ['{"outil":"virement"}', '{"outil":"stock","limite":5}'];
    const google = fakeAdapter(() => textAnswer(answers.shift()!), 'google');
    const r = createRouter({ routes, adapters: { google }, prices: DEFAULT_PRICES, log: (l) => logs.push(l) });
    const out = await completeStructured<Plan>(r, 'agent_plan', ask('stock ?'), Plan, sig(), OPEN);
    expect(out.value).toEqual({ outil: 'stock', limite: 5 });
    expect(out.answer).toMatchObject({ attempt: 'repair', reason: 'invalid_output' });
    expect(out.answer.metering).toMatchObject({ fellBack: false, inputTokens: 200, outputTokens: 40 });
    expect(google.calls).toHaveLength(2);
    const repair = google.calls[1]!.req;
    expect(repair.messages).toHaveLength(3);
    expect(repair.messages[1]).toEqual({ role: 'model', parts: [{ kind: 'text', text: '{"outil":"virement"}' }] });
    const instruction = repair.messages[2]!.parts[0]!;
    expect(instruction.kind === 'text' && instruction.text).toMatch(/outil :/);
    expect(repair.jsonSchema).toEqual(jsonSchemaOf(Plan));
    expect(logs.map((l) => [l.attempt, l.outcome])).toEqual([
      ['primary', 'ok'],
      ['repair', 'ok'],
    ]);
    expect(JSON.stringify(logs)).not.toMatch(/virement|outil|SYSTEM-SECRET-TEXT/);
  });

  it('still invalid after the repair -> the Hydrogen fallback once, still invalid -> invalid_model_output, everything spent on the error, no second repair', async () => {
    const google = fakeAdapter(() => textAnswer('pas du JSON'), 'google');
    const r = createRouter({ routes, adapters: { google }, prices: DEFAULT_PRICES, log: () => {} });
    const err = (await completeStructured<Plan>(r, 'agent_plan', ask('x'), Plan, sig(), OPEN).catch((e: unknown) => e)) as RouterError;
    expect(err).toBeInstanceOf(RouterError);
    expect(err.code).toBe('invalid_model_output');
    expect(err.usage).toMatchObject({ inputTokens: 300, outputTokens: 60 });
    // Helium, Helium's one repair, then Hydrogen (agent_plan's fallback since 2026-12-18); never a second repair.
    expect(google.calls.map((c) => c.model)).toEqual(['gemini-helium', 'gemini-helium', 'gemini-4-hydrogen']);
    // Without a fallback: the primary and its one repair only.
    const g2 = fakeAdapter(() => textAnswer('pas du JSON'), 'google');
    const noFallback = table({ agent_plan: { ...DEFAULT_ROUTES.agent_plan, fallback: null } });
    const err2 = (await completeStructured<Plan>(createRouter({ routes: noFallback, adapters: { google: g2 }, prices: DEFAULT_PRICES, log: () => {} }), 'agent_plan', ask('x'), Plan, sig(), OPEN).catch((e: unknown) => e)) as RouterError;
    expect(err2.code).toBe('invalid_model_output');
    expect(err2.usage).toMatchObject({ inputTokens: 200, outputTokens: 40 });
    expect(g2.calls).toHaveLength(2);
  });

  it('invalid after the repair -> the fallback once (doc_extract: Gemini, then Claude), checked again; then invalid_model_output', async () => {
    const Reading = z.object({ fournisseur: z.string(), totalTtc: z.number().int() }).strict();
    const gi = fakeAdapter(() => textAnswer('{"fournisseur":"X"}'), 'google_interactions');
    const an = fakeAdapter(() => textAnswer('{"fournisseur":"X","totalTtc":12000}'), 'anthropic');
    const r = createRouter({ routes, adapters: { google_interactions: gi, anthropic: an }, prices: DEFAULT_PRICES, log: () => {} });
    const out = await completeStructured(r, 'doc_extract', ask('lis'), Reading, sig(), OPEN);
    expect(out.value).toEqual({ fournisseur: 'X', totalTtc: 12000 });
    expect(out.answer).toMatchObject({ attempt: 'fallback', reason: 'invalid_output', provider: 'anthropic' });
    expect(out.answer.metering.fellBack).toBe(true);
    expect(gi.calls).toHaveLength(2);
    expect(an.calls).toHaveLength(1);
    // The fallback gets the original request (no repair turn), with the schema.
    expect(an.calls[0]!.req.messages).toHaveLength(1);
    expect(an.calls[0]!.req.jsonSchema).toEqual(jsonSchemaOf(Reading));

    const an2 = fakeAdapter(() => textAnswer('{"fournisseur":1}'), 'anthropic');
    const r2 = createRouter({ routes, adapters: { google_interactions: fakeAdapter(() => textAnswer('{}'), 'google_interactions'), anthropic: an2 }, prices: DEFAULT_PRICES, log: () => {} });
    await expect(completeStructured(r2, 'doc_extract', ask('lis'), Reading, sig(), OPEN)).rejects.toMatchObject({ code: 'invalid_model_output' });
    expect(an2.calls).toHaveLength(1);
  });

  it('a provider error on the repair also moves to the fallback; a refused reservation stops everything', async () => {
    const Reading = z.object({ ok: z.literal(true) });
    let n = 0;
    const gi = fakeAdapter(() => (++n === 1 ? textAnswer('{}') : new AdapterError('model_timeout')), 'google_interactions');
    const an = fakeAdapter(() => textAnswer('{"ok":true}'), 'anthropic');
    const r = createRouter({ routes, adapters: { google_interactions: gi, anthropic: an }, prices: DEFAULT_PRICES, log: () => {} });
    await expect(completeStructured(r, 'doc_extract', ask('lis'), Reading, sig(), OPEN)).resolves.toMatchObject({ answer: { attempt: 'fallback' } });

    const reserve = vi.fn(async (a: { attempt: string }): Promise<ReserveResult> => (a.attempt === 'repair' ? 'budget_exceeded' : 'ok'));
    const an2 = fakeAdapter(() => textAnswer('{"ok":true}'), 'anthropic');
    const r2 = createRouter({ routes, adapters: { google_interactions: fakeAdapter(() => textAnswer('{}'), 'google_interactions'), anthropic: an2 }, prices: DEFAULT_PRICES, log: () => {} });
    await expect(completeStructured(r2, 'doc_extract', ask('lis'), Reading, sig(), { policy: { aiOn: true, reserve } })).rejects.toMatchObject({ code: 'budget_exceeded' });
    expect(an2.calls).toHaveLength(0);
  });

  it('a caller that gave up gets no repair and no fallback', async () => {
    const ac = new AbortController();
    const gi = fakeAdapter(() => {
      ac.abort();
      return textAnswer('{}');
    }, 'google_interactions');
    const an = fakeAdapter(() => textAnswer('{"ok":true}'), 'anthropic');
    const r = createRouter({ routes, adapters: { google_interactions: gi, anthropic: an }, prices: DEFAULT_PRICES, log: () => {} });
    await expect(completeStructured(r, 'doc_extract', ask('lis'), z.object({ ok: z.literal(true) }), ac.signal, OPEN)).rejects.toMatchObject({ code: 'invalid_model_output' });
    expect(gi.calls).toHaveLength(1);
    expect(an.calls).toHaveLength(0);
  });
});

describe('text chat through the gateway', () => {
  const reply = (text: string) => ({ candidates: [{ content: { parts: [{ text }] } }], usageMetadata: { promptTokenCount: 10, candidatesTokenCount: 2 } });

  it('text_chat for the question, actions_read once tool results are in the conversation', async () => {
    const user = { role: 'user' as const, parts: [{ kind: 'text' as const, text: 'Solde ?' }] };
    expect(textChatWorkflow([user])).toBe('text_chat');
    const withResult = [
      user,
      { role: 'model' as const, parts: [{ kind: 'functionCall' as const, call: { id: 'call-1', name: 'caisses', args: {} } }] },
      { role: 'user' as const, parts: [{ kind: 'functionResponse' as const, result: { id: 'call-1', name: 'caisses', response: { reponse: 'ok' } } }] },
    ];
    expect(textChatWorkflow(withResult)).toBe('actions_read');
    // An override of actions_read changes only the rounds after a tool result.
    const urls: string[] = [];
    const fetchFn: TextChatFetch = async (url) => {
      urls.push(url);
      return { ok: true, status: 200, json: async () => reply('x') };
    };
    const routes = loadRoutes(JSON.stringify({ actions_read: { model: 'gemini-4-neon' } }));
    const client = geminiTextChatClient(fetchFn, 'AIzaTEST', { routes });
    await client.complete({ model: 'gemini-helium', systemText: 's', messages: [user], tools: [], language: 'fr' }, sig());
    await client.complete({ model: 'gemini-helium', systemText: 's', messages: withResult, tools: [], language: 'fr' }, sig());
    expect(urls.map((u) => u.split('/').pop())).toEqual(['gemini-helium:generateContent', 'gemini-4-neon:generateContent']);
  });

  it('none of the text chat tools trips the router pay / RH guard (else every turn would be refused)', () => {
    for (const name of VOICE_TOOLS) expect(FORBIDDEN_TOOL.test(name), name).toBe(false);
  });

  it('a forbidden (pay / RH) tool in the answer never reaches the text chat', async () => {
    const fetchFn: TextChatFetch = async () => ({ ok: true, status: 200, json: async () => ({ candidates: [{ content: { parts: [{ functionCall: { name: 'bulletin_paie', args: {} } }] } }] }) });
    await expect(geminiTextChatClient(fetchFn, 'AIzaTEST').complete({ model: 'gemini-helium', systemText: 's', messages: [{ role: 'user', parts: [{ kind: 'text', text: 'x' }] }], tools: [], language: 'fr' }, sig())).rejects.toThrow('text_chat_upstream');
  });

  it('the real client validates AI_ENDPOINTS / AI_ROUTES / AI_PRICES when built (the server start), never echoing a value', () => {
    expect(() => realGeminiTextChatClient('AIzaTEST', {})).not.toThrow();
    const e1 = configError(() => realGeminiTextChatClient('AIzaTEST', { AI_ENDPOINTS: JSON.stringify([EP({ baseUrl: 'https://u:topsecret@x.test/v1' })]) }));
    expect(e1.message).not.toContain('topsecret');
    expect(configError(() => realGeminiTextChatClient('AIzaTEST', { AI_ROUTES: JSON.stringify({ text_chat: { provider: 'openai_compat', model: 'qwen3-8b', endpoint: 'gpu1' } }) })).names).toContain('text_chat.endpoint');
    expect(configError(() => realGeminiTextChatClient('AIzaTEST', { AI_ROUTES: JSON.stringify({ text_chat: { model: 'gemini-9-unpriced' } }) })).names).toEqual(['text_chat.price']);
    expect(() => realGeminiTextChatClient('AIzaTEST', { AI_ROUTES: JSON.stringify({ text_chat: { model: 'gemini-9-unpriced' } }), AI_PRICES: JSON.stringify({ 'gemini-9-unpriced': { input: 1, output: 2, cachedInput: 0.1 } }) })).not.toThrow();
  });
});
