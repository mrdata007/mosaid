import { afterEach, expect, it, vi } from 'vitest';
import { fakeAdapter, textAnswer } from '../../src/ai/router/adapters/fake.js';
import { createRouter, createSyntheticHetznerRouter } from '../../src/ai/router/router.js';
import { DEFAULT_PRICES, DEFAULT_ROUTES } from '../../src/ai/router/routes.js';
import { loadEndpoints } from '../../src/ai/router/endpoints.js';
import { realOpenAiCompatAdapter } from '../../src/ai/router/adapters/openai-compat.js';
import { evaluationRouter, reviewed } from './hetzner.js';

afterEach(() => { vi.unstubAllEnvs(); vi.unstubAllGlobals(); });
const model = 'gemini-4-hydrogen'; // Priced stand-in, no HTTP or credentials.
const request = { system: '', cacheable: '', messages: [{ role: 'user' as const, parts: [{ kind: 'text' as const, text: 'test' }] }] };
const signal = new AbortController().signal;
const policy = { aiOn: true, reserve: async () => 'ok' as const };

it('uses the real routing policy for a synthetic trial without changing server approvals', async () => {
  vi.stubEnv('TEST_DATABASE_URL', undefined);
  const fake = fakeAdapter(() => textAnswer('answer'));
  const adapter = { ...fake, provider: 'openai_compat' as const };
  const log = vi.fn();
  const trial = evaluationRouter(model, adapter, log);
  const target = trial.route('agent_plan');
  expect(target).toMatchObject({ model, provider: 'openai_compat', endpoint: 'hetzner', fallback: null });
  expect(target.options.thinkingLevel).toBeUndefined();
  const routes = { ...DEFAULT_ROUTES, agent_plan: target, text_chat: target };
  const endpoint = { name: 'hetzner', kind: 'provider', zeroRetention: true,
    baseUrl: 'https://inference.hetzner.com/v1', apiKeyEnv: 'AI_ENDPOINT_HETZNER_KEY' };
  const deps = { routes, prices: DEFAULT_PRICES, adapters: { openai_compat: adapter },
    endpoints: loadEndpoints(JSON.stringify([endpoint])), log };
  await expect(createRouter(deps).complete('agent_plan', request, signal, { policy })).rejects.toMatchObject({ code: 'provider_not_approved' });
  await expect(createSyntheticHetznerRouter(deps).complete('text_chat', request, signal, { policy })).rejects.toMatchObject({ code: 'provider_not_approved' });
  expect(() => createSyntheticHetznerRouter({ ...deps, endpoints: loadEndpoints(JSON.stringify([
    { ...endpoint, baseUrl: 'https://other.example.test/v1' },
  ])) })).toThrow('evaluation_endpoint');
  expect(fake.calls).toHaveLength(0);
  await expect(trial.complete('agent_plan', request, signal, { policy })).resolves.toMatchObject({ text: 'answer' });
  expect(fake.calls).toHaveLength(1);
  vi.stubEnv('NODE_ENV', 'production');
  expect(() => evaluationRouter(model, adapter, log)).toThrow('synthetic_only');
  vi.stubEnv('NODE_ENV', 'test');
  vi.stubEnv('TEST_DATABASE_URL', 'disallowed');
  expect(() => evaluationRouter(model, adapter, log)).toThrow('synthetic_only');
});

it('sends only verified namespaced model IDs to the fixed test destination', async () => {
  vi.stubEnv('TEST_DATABASE_URL', undefined);
  const sent: string[] = [];
  const read = vi.fn(() => 'synthetic-test-value');
  vi.stubGlobal('fetch', async (url: string, init: RequestInit) => {
    expect(url).toBe('https://inference.hetzner.com/v1/chat/completions');
    expect(init.redirect).toBe('error');
    sent.push(JSON.parse(String(init.body)).model);
    return { ok: true, status: 200, json: async () => ({
      choices: [{ finish_reason: 'stop', message: { content: 'answer' } }],
      usage: { prompt_tokens: 12, completion_tokens: 3 },
    }) };
  });
  const config = { name: 'hetzner', kind: 'provider', zeroRetention: true,
    baseUrl: 'https://inference.hetzner.com/v1', apiKeyEnv: 'AI_ENDPOINT_HETZNER_KEY' };
  const adapter = realOpenAiCompatAdapter(loadEndpoints(JSON.stringify([config])), read, true);
  for (const id of Object.values(reviewed.models)) {
    const router = evaluationRouter(id, adapter, () => {});
    await expect(router.complete('agent_plan', request, signal, { policy })).resolves.toMatchObject({ text: 'answer' });
  }
  expect(sent).toEqual(['Qwen/Qwen4-35B-A3B', 'zai-org/GLM-5.3-Flash']);
  await expect(adapter.complete('other/unverified', {}, request, signal, 'hetzner')).rejects.toMatchObject({ code: 'unsupported' });
  vi.stubEnv('NODE_ENV', 'production');
  await expect(adapter.complete(reviewed.models.qwen, {}, request, signal, 'hetzner')).rejects.toMatchObject({ code: 'unsupported' });
  expect(read).toHaveBeenCalledTimes(2);
});
