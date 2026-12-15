// B1 openai_compat adapter against a LOCAL stub server (node:http on 127.0.0.1, random port): the Chat
// Completions wire format, tools, JSON schema, image data URLs, usage, the key read at call time and sent
// only as a header, timeout and abort, errors without the key. Then the router with a named endpoint.
// No real model, no outside host, no cost.
//
// No endpoint is approved for any workflow in the code (routes.ts APPROVED_ENDPOINTS). To exercise an
// openai_compat route end to end, this file alone replaces routes.ts targetApproved so that the test
// endpoints 'zr' and 'keeps' count as approved; every other rule (declared endpoint, price, leave list,
// data terms of the fallback) is the real one.
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { isAiChannel } from '../src/ai/channel.js';
import { fakeAdapter, textAnswer } from '../src/ai/router/adapters/fake.js';
import type { HttpFetch } from '../src/ai/router/adapters/google.js';
import { buildOpenAiCompatBody, openAiCompatAdapter, parseOpenAiCompatAnswer } from '../src/ai/router/adapters/openai-compat.js';
import type { UsageRecord } from '../src/ai/router/cost.js';
import { loadEndpoints } from '../src/ai/router/endpoints.js';
import { createRouter, type ReserveResult } from '../src/ai/router/router.js';
import { DEFAULT_PRICES, DEFAULT_ROUTES } from '../src/ai/router/routes.js';
import { AdapterError, type ChatRequest, type EndpointTable, type RouteTable, type ToolDeclaration } from '../src/ai/router/types.js';

vi.mock('../src/ai/router/routes.js', async (importOriginal) => {
  const real = await importOriginal<typeof import('../src/ai/router/routes.js')>();
  return {
    ...real,
    targetApproved: (w: Parameters<typeof real.targetApproved>[0], t: Parameters<typeof real.targetApproved>[1]) =>
      t.provider === 'openai_compat' ? t.endpoint === 'zr' || t.endpoint === 'keeps' : real.targetApproved(w, t),
  };
});

const KEY = 'sk-local-stub-secret-key-123456';
const sig = () => new AbortController().signal;
const OPEN = { policy: { aiOn: true, reserve: async (): Promise<ReserveResult> => 'ok' } };
const TOOLS: ToolDeclaration[] = [{ name: 'stock', description: 'Stock', parameters: { type: 'object', properties: { recherche: { type: 'string' } } } }];

interface Seen {
  path: string;
  auth: string | undefined;
  body: Record<string, unknown>;
  channel: boolean;
}

let server: Server;
let base = '';
const seen: Seen[] = [];
/** What the stub answers next: [status, body, delayMs]. */
let next: [number, unknown, number] = [200, {}, 0];

beforeAll(async () => {
  server = createServer((req: IncomingMessage, res: ServerResponse) => {
    let raw = '';
    req.on('data', (c: Buffer) => (raw += c.toString('utf8')));
    req.on('end', () => {
      seen.push({ path: req.url ?? '', auth: req.headers.authorization, body: JSON.parse(raw || '{}') as Record<string, unknown>, channel: false });
      const [status, body, delay] = next;
      setTimeout(() => {
        if (res.destroyed) return;
        res.writeHead(status, { 'content-type': 'application/json' });
        res.end(JSON.stringify(body));
      }, delay);
    });
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', () => r()));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}/v1`;
});
afterAll(async () => {
  server.closeAllConnections();
  await new Promise<void>((r) => server.close(() => r()));
});

/** The test's fetch: the real global fetch to the local stub, recording whether it ran on the AI channel. */
const stubFetch: HttpFetch = async (url, init) => {
  const channel = isAiChannel();
  const res = await fetch(url, { ...init, redirect: 'error' });
  const last = seen[seen.length - 1];
  if (last) last.channel = channel;
  return res;
};

const endpoints = (): EndpointTable =>
  loadEndpoints(
    JSON.stringify([
      { name: 'zr', baseUrl: base, apiKeyEnv: 'AI_ENDPOINT_ZR_KEY', kind: 'self_hosted', zeroRetention: true, timeoutMs: 1000 },
      { name: 'keeps', baseUrl: `${base}/`, apiKeyEnv: 'AI_ENDPOINT_KEEPS_KEY', kind: 'provider', zeroRetention: false },
    ]),
  );

const req = (over: Partial<ChatRequest> = {}): ChatRequest => ({ system: 'SYS', cacheable: 'PACK', messages: [{ role: 'user', parts: [{ kind: 'text', text: 'Stock ciment ?' }] }], ...over });

const completion = (message: Record<string, unknown>, finish = 'stop', usage: Record<string, unknown> = { prompt_tokens: 900, completion_tokens: 60, prompt_tokens_details: { cached_tokens: 512 } }) => ({
  id: 'cmpl-1',
  object: 'chat.completion',
  model: '/models/qwen3-8b-awq',
  choices: [{ index: 0, finish_reason: finish, message: { role: 'assistant', ...message } }],
  usage,
});

describe('openai_compat adapter (local stub server)', () => {
  it('sends the Chat Completions request: system, messages, tools, json schema, image data URL, max_tokens; key only in the header', async () => {
    const env: Record<string, string | undefined> = { AI_ENDPOINT_ZR_KEY: KEY };
    const adapter = openAiCompatAdapter({ endpoints: endpoints(), fetchFn: stubFetch, readKey: (n) => env[n] });
    next = [200, completion({ content: null, tool_calls: [{ id: 'tc-9', type: 'function', function: { name: 'stock', arguments: '{"recherche":"ciment"}' } }] }, 'tool_calls'), 0];
    seen.length = 0;
    const a = await adapter.complete(
      'qwen3-8b',
      { maxOutputTokens: 700, temperature: 0.1, reasoningEffort: 'low' },
      req({ tools: TOOLS, jsonSchema: { type: 'object' }, documents: [{ mime: 'image/png', data: Buffer.from('png'), title: 'facture' }] }),
      sig(),
      'zr',
    );
    const s = seen[0]!;
    expect(s.path).toBe('/v1/chat/completions');
    expect(s.auth).toBe(`Bearer ${KEY}`);
    expect(s.channel).toBe(true);
    expect(s.body).toEqual({
      model: 'qwen3-8b',
      messages: [
        { role: 'system', content: 'SYS\n\nPACK' },
        {
          role: 'user',
          content: [
            { type: 'text', text: 'Document : facture' },
            { type: 'image_url', image_url: { url: `data:image/png;base64,${Buffer.from('png').toString('base64')}` } },
            { type: 'text', text: 'Stock ciment ?' },
          ],
        },
      ],
      tools: [{ type: 'function', function: { name: 'stock', description: 'Stock', parameters: TOOLS[0]!.parameters } }],
      response_format: { type: 'json_schema', json_schema: { name: 'answer', schema: { type: 'object' }, strict: false } },
      max_tokens: 700,
      temperature: 0.1,
      reasoning_effort: 'low',
      stream: false,
    });
    // tool_choice is never sent (Ollama does not support it; the default lets the model choose).
    expect(s.body).not.toHaveProperty('tool_choice');
    expect(JSON.stringify(s.body)).not.toContain(KEY);
    expect(a).toEqual({
      text: '',
      toolCalls: [{ id: 'tc-9', name: 'stock', args: { recherche: 'ciment' } }],
      stopReason: 'tool_use',
      // The asked name, not the engine's path (the price table knows the asked one).
      model: 'qwen3-8b',
      usage: { inputTokens: 900, outputTokens: 60, cachedTokens: 512, cacheWriteTokens: 0 },
    });
  });

  it('maps a tool round: assistant tool_calls, then one "tool" message per result, then the user text', () => {
    const body = buildOpenAiCompatBody('m', {}, req({
      system: '',
      cacheable: '',
      messages: [
        { role: 'user', parts: [{ kind: 'text', text: 'q' }] },
        { role: 'model', parts: [{ kind: 'text', text: 'Je regarde.' }, { kind: 'toolCall', call: { id: 'a1', name: 'stock', args: { recherche: 'x' } } }] },
        { role: 'user', parts: [{ kind: 'toolResult', id: 'a1', name: 'stock', result: { reponse: '12 sacs' } }, { kind: 'text', text: 'et le sable ?' }] },
      ],
    }));
    expect(body.messages).toEqual([
      { role: 'user', content: 'q' },
      { role: 'assistant', content: 'Je regarde.', tool_calls: [{ id: 'a1', type: 'function', function: { name: 'stock', arguments: '{"recherche":"x"}' } }] },
      { role: 'tool', tool_call_id: 'a1', content: '{"reponse":"12 sacs"}' },
      { role: 'user', content: 'et le sable ?' },
    ]);
    expect(body.max_tokens).toBe(1024);
    expect(body).not.toHaveProperty('tools');
    expect(body).not.toHaveProperty('response_format');
  });

  it('parses stop reasons, bad tool arguments, refusals and content parts', () => {
    expect(parseOpenAiCompatAnswer('m', completion({ content: 'ok' }, 'stop')).stopReason).toBe('end_turn');
    expect(parseOpenAiCompatAnswer('m', completion({ content: 'ok' }, 'length')).stopReason).toBe('max_tokens');
    expect(parseOpenAiCompatAnswer('m', completion({ content: '' }, 'content_filter')).stopReason).toBe('refusal');
    expect(parseOpenAiCompatAnswer('m', completion({ content: null, refusal: 'non' }, 'stop')).stopReason).toBe('refusal');
    const bad = parseOpenAiCompatAnswer('m', completion({ tool_calls: [{ id: 'x', function: { name: 'stock', arguments: '{oops' } }] }, 'tool_calls'));
    expect(bad).toMatchObject({ stopReason: 'tool_args_invalid', toolCalls: [{ id: 'x', name: 'stock', args: {} }] });
    expect(parseOpenAiCompatAnswer('m', completion({ content: [{ type: 'text', text: 'a' }, { type: 'text', text: 'b' }] })).text).toBe('ab');
    // No usage block: zero tokens (the caller's reservation still covers the call).
    expect(parseOpenAiCompatAnswer('m', { choices: [{ finish_reason: 'stop', message: { content: 'x' } }] }).usage).toEqual({ inputTokens: 0, outputTokens: 0, cachedTokens: 0, cacheWriteTokens: 0 });
  });

  it('reads the key at call time; no key, no endpoint, a PDF, a thinking level or another tier: refused before any request', async () => {
    const env: Record<string, string | undefined> = {};
    const adapter = openAiCompatAdapter({ endpoints: endpoints(), fetchFn: stubFetch, readKey: (n) => env[n] });
    seen.length = 0;
    const errOf = async (p: Promise<unknown>) => (await p.catch((e: unknown) => e)) as AdapterError;
    expect((await errOf(adapter.complete('m', {}, req(), sig(), 'zr'))).code).toBe('unsupported');
    env.AI_ENDPOINT_ZR_KEY = '   ';
    expect((await errOf(adapter.complete('m', {}, req(), sig(), 'zr'))).code).toBe('unsupported');
    env.AI_ENDPOINT_ZR_KEY = KEY;
    expect((await errOf(adapter.complete('m', {}, req(), sig()))).code).toBe('unsupported');
    expect((await errOf(adapter.complete('m', {}, req(), sig(), 'undeclared'))).code).toBe('unsupported');
    expect((await errOf(adapter.complete('m', {}, req({ documents: [{ mime: 'application/pdf', data: Buffer.from('%PDF'), title: 'f' }] }), sig(), 'zr'))).code).toBe('unsupported');
    expect((await errOf(adapter.complete('m', { thinkingLevel: 'low' }, req(), sig(), 'zr'))).code).toBe('unsupported');
    expect((await errOf(adapter.complete('m', { tier: 'flex' }, req(), sig(), 'zr'))).code).toBe('unsupported');
    expect((await errOf(adapter.complete('../m', {}, req(), sig(), 'zr'))).code).toBe('unsupported');
    expect(seen).toHaveLength(0);
    // Set now: the next call uses it (the endpoint was declared before the key existed).
    next = [200, completion({ content: 'ok' }), 0];
    await adapter.complete('m', {}, req(), sig(), 'zr');
    expect(seen[0]!.auth).toBe(`Bearer ${KEY}`);
  });

  it('HTTP error -> model_error; the endpoint timeout -> model_timeout; the caller abort -> model_timeout; no key in any error', async () => {
    const env = { AI_ENDPOINT_ZR_KEY: KEY };
    const adapter = openAiCompatAdapter({ endpoints: endpoints(), fetchFn: stubFetch, readKey: (n) => env[n as keyof typeof env] });
    next = [500, { error: { message: `upstream echo ${KEY}` } }, 0];
    const e1 = (await adapter.complete('m', {}, req(), sig(), 'zr').catch((e: unknown) => e)) as AdapterError;
    expect(e1).toBeInstanceOf(AdapterError);
    expect(e1.code).toBe('model_error');
    // The endpoint's own timeout (1000 ms here) while the caller's signal stays open.
    next = [200, completion({ content: 'late' }), 3000];
    const t0 = Date.now();
    const e2 = (await adapter.complete('m', {}, req(), sig(), 'zr').catch((e: unknown) => e)) as AdapterError;
    expect(e2.code).toBe('model_timeout');
    expect(Date.now() - t0).toBeLessThan(2900);
    const ac = new AbortController();
    setTimeout(() => ac.abort(), 100);
    const e3 = (await adapter.complete('m', {}, req(), ac.signal, 'zr').catch((e: unknown) => e)) as AdapterError;
    expect(e3.code).toBe('model_timeout');
    for (const e of [e1, e2, e3]) expect(`${e.message} ${String(e.stack)}`).not.toContain(KEY);
  });
});

describe('the router with a named endpoint (test endpoints approved in this file only)', () => {
  const table = (patch: Partial<RouteTable>): RouteTable => ({ ...structuredClone(DEFAULT_ROUTES), ...patch });
  const prices = { ...DEFAULT_PRICES, 'qwen3-8b': { input: 0, output: 0, cachedInput: 0 }, 'big-model': { input: 1, output: 2, cachedInput: 0.1 } };

  it('passes the endpoint name to the adapter, logs and meters the name (never the URL or the key)', async () => {
    const logs: UsageRecord[] = [];
    const oc = fakeAdapter(() => textAnswer('salut'), 'openai_compat');
    const routes = table({ agent_route: { provider: 'openai_compat', model: 'qwen3-8b', endpoint: 'zr', modelSource: 'fixed', options: {}, fallback: null } });
    const r = createRouter({ routes, endpoints: endpoints(), adapters: { openai_compat: oc }, prices, log: (l) => logs.push(l) });
    const a = await r.complete('agent_route', req(), sig(), OPEN);
    expect(oc.calls[0]!.endpoint).toBe('zr');
    expect(a.metering).toMatchObject({ provider: 'openai_compat', model: 'qwen3-8b', endpoint: 'zr', fellBack: false });
    expect(logs[0]).toMatchObject({ provider: 'openai_compat', endpoint: 'zr', outcome: 'ok', costUsd: 0 });
    expect(JSON.stringify(logs)).not.toMatch(/127\.0\.0\.1|sk-|SYS|PACK|ciment/);
  });

  it('an unpriced self-hosted model is refused; an undeclared endpoint in a hand-built table is refused; no call', async () => {
    const oc = fakeAdapter(() => textAnswer('x'), 'openai_compat');
    const unpriced = createRouter({ routes: table({ agent_route: { provider: 'openai_compat', model: 'free-model', endpoint: 'zr', modelSource: 'fixed', options: {}, fallback: null } }), endpoints: endpoints(), adapters: { openai_compat: oc }, prices, log: () => {} });
    await expect(unpriced.complete('agent_route', req(), sig(), OPEN)).rejects.toMatchObject({ code: 'unpriced_model' });
    const undeclared = createRouter({ routes: table({ agent_route: { provider: 'openai_compat', model: 'qwen3-8b', endpoint: 'zr', modelSource: 'fixed', options: {}, fallback: null } }), adapters: { openai_compat: oc }, prices, log: () => {} });
    await expect(undeclared.complete('agent_route', req(), sig(), OPEN)).rejects.toMatchObject({ code: 'provider_not_approved' });
    expect(oc.calls).toHaveLength(0);
  });

  it('fallback: taken from a retaining endpoint to a zero-retention one, never the other way (the error stands)', async () => {
    const down = (): AdapterError => new AdapterError('model_error');
    const ok = fakeAdapter((c) => (c.endpoint === 'zr' ? textAnswer('from zr') : down()), 'openai_compat');
    const toZr = table({ agent_route: { provider: 'openai_compat', model: 'big-model', endpoint: 'keeps', modelSource: 'fixed', options: {}, fallback: { provider: 'openai_compat', model: 'qwen3-8b', endpoint: 'zr', options: {} } } });
    const a = await createRouter({ routes: toZr, endpoints: endpoints(), adapters: { openai_compat: ok }, prices, log: () => {} }).complete('agent_route', req(), sig(), OPEN);
    expect(a).toMatchObject({ text: 'from zr', attempt: 'fallback', reason: 'provider_error' });
    expect(a.metering).toMatchObject({ endpoint: 'zr', fellBack: true });

    const both = fakeAdapter(() => down(), 'openai_compat');
    const toKeeps = table({ agent_route: { provider: 'openai_compat', model: 'qwen3-8b', endpoint: 'zr', modelSource: 'fixed', options: {}, fallback: { provider: 'openai_compat', model: 'big-model', endpoint: 'keeps', options: {} } } });
    await expect(createRouter({ routes: toKeeps, endpoints: endpoints(), adapters: { openai_compat: both }, prices, log: () => {} }).complete('agent_route', req(), sig(), OPEN)).rejects.toMatchObject({ code: 'model_error' });
    expect(both.calls.map((c) => c.endpoint)).toEqual(['zr']);
    // From a zero-retention endpoint to Gemini (a vendor API counts as retaining): not taken either.
    const google = fakeAdapter(() => textAnswer('x'), 'google');
    const toGoogle = table({ agent_route: { provider: 'openai_compat', model: 'qwen3-8b', endpoint: 'zr', modelSource: 'fixed', options: {}, fallback: { provider: 'google', model: 'gemini-4-hydrogen', options: {} } } });
    await expect(createRouter({ routes: toGoogle, endpoints: endpoints(), adapters: { openai_compat: fakeAdapter(() => down(), 'openai_compat'), google }, prices, log: () => {} }).complete('agent_route', req(), sig(), OPEN)).rejects.toMatchObject({ code: 'model_error' });
    expect(google.calls).toHaveLength(0);
  });

  it('end to end through the real adapter and the stub server', async () => {
    const env = { AI_ENDPOINT_ZR_KEY: KEY };
    const eps = endpoints();
    const adapter = openAiCompatAdapter({ endpoints: eps, fetchFn: stubFetch, readKey: (n) => env[n as keyof typeof env] });
    const routes = table({ agent_summary: { provider: 'openai_compat', model: 'qwen3-8b', endpoint: 'zr', modelSource: 'fixed', options: { maxOutputTokens: 300 }, fallback: null } });
    next = [200, completion({ content: 'Il reste 12 sacs.' }), 0];
    seen.length = 0;
    const a = await createRouter({ routes, endpoints: eps, adapters: { openai_compat: adapter }, prices, log: () => {} }).complete('agent_summary', req(), sig(), OPEN);
    expect(a).toMatchObject({ text: 'Il reste 12 sacs.', provider: 'openai_compat', metering: { endpoint: 'zr', inputTokens: 900, outputTokens: 60 } });
    expect(seen[0]).toMatchObject({ path: '/v1/chat/completions', auth: `Bearer ${KEY}`, channel: true, body: { model: 'qwen3-8b', max_tokens: 300 } });
  });
});
