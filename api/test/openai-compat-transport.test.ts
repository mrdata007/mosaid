// Exercise the production factory with an isolated global fetch stub. All credentials are synthetic.
import { afterEach, describe, expect, it, vi } from 'vitest';
import { isAiChannel } from '../src/ai/channel.js';
import { realOpenAiCompatAdapter } from '../src/ai/router/adapters/openai-compat.js';
import { loadEndpoints } from '../src/ai/router/endpoints.js';
import { AdapterError, type ChatAdapter, type ChatRequest, type Endpoint } from '../src/ai/router/types.js';

const endpoint: Endpoint = {
  name: 'localgemma', baseUrl: 'https://inference.example.invalid/gemma/v1/', apiKeyEnv: 'AI_ENDPOINT_GEMMA_KEY',
  kind: 'self_hosted', zeroRetention: true,
};
const request: ChatRequest = {
  system: 'route', cacheable: '', messages: [{ role: 'user', parts: [{ kind: 'text', text: 'Test prompt' }] }],
};
const complete = (adapter: ChatAdapter, signal = new AbortController().signal) =>
  adapter.complete('gemma-test', {}, request, signal, endpoint.name);

function stub() {
  const fetchFn = vi.fn(async (_url: string, _init: RequestInit) => Response.json({
    choices: [{ finish_reason: 'stop', message: { content: 'ok' } }],
    usage: { prompt_tokens: 18, completion_tokens: 2 },
  }));
  vi.stubGlobal('fetch', fetchFn);
  return fetchFn;
}

afterEach(() => { vi.unstubAllGlobals(); });

describe('named OpenAI-compatible transport', () => {
  it('uses only the declared URL, rejects redirects and reads the current credential only for the header', async () => {
    const fetchFn = stub();
    const channel: boolean[] = [];
    const env: Record<string, string> = {};
    const endpoints = loadEndpoints(JSON.stringify([endpoint]), { production: true });
    const adapter = realOpenAiCompatAdapter(endpoints, env, true);
    await expect(complete(adapter)).rejects.toMatchObject({ code: 'unsupported' });
    expect(fetchFn).not.toHaveBeenCalled();
    fetchFn.mockImplementationOnce(async () => {
      channel.push(isAiChannel());
      return Response.json({ choices: [{ finish_reason: 'stop', message: { content: 'ok' } }] });
    });
    for (const key of ['dummy-first', 'dummy-rotated']) {
      env[endpoint.apiKeyEnv] = key;
      await expect(complete(adapter)).resolves.toMatchObject({ model: 'gemma-test', text: 'ok' });
      const [url, init] = fetchFn.mock.lastCall!;
      expect(url).toBe('https://inference.example.invalid/gemma/v1/chat/completions');
      expect(init).toMatchObject({
        method: 'POST', redirect: 'error',
        headers: { Authorization: 'Bearer ' + key, 'Content-Type': 'application/json' },
      });
      expect(init.body).not.toContain(key);
      expect(JSON.parse(String(init.body))).toMatchObject({ model: 'gemma-test', stream: false });
    }
    expect(channel).toEqual([true]);
    expect(fetchFn).toHaveBeenCalledTimes(2);
  });

  it.each([
    { baseUrl: 'http://localhost:8000/v1' }, { baseUrl: 'http://127.0.0.1/v1' }, { baseUrl: 'http://[::1]/v1' },
    { baseUrl: 'http://remote.example.invalid/v1' }, { baseUrl: 'https://user:pass@host.invalid/v1' },
    { baseUrl: 'https://host.invalid/v1?token=bad' }, { baseUrl: 'https://host.invalid/v1#frag' },
    { baseUrl: 'https://host.invalid/v1?' }, { baseUrl: 'https://host.invalid/v1#' },
    { name: 'other' }, { apiKeyEnv: 'UNRELATED_KEY' }, { apiKeyEnv: 'AI_ENDPOINT_' }, { apiKeyEnv: 'AI_ENDPOINT_lowercase' },
  ])('rejects an invalid hand-built endpoint before credential access in production (%j)', async patch => {
    const fetchFn = stub();
    const read = vi.fn(() => 'never-read');
    const adapter = realOpenAiCompatAdapter(new Map([[endpoint.name, { ...endpoint, ...patch }]]), read, true);
    await expect(complete(adapter)).rejects.toMatchObject({ code: 'unsupported' });
    expect(read).not.toHaveBeenCalled();
    expect(fetchFn).not.toHaveBeenCalled();
  });

  it('asks the supplied reader only for the selected key and keeps reader failures private', async () => {
    const fetchFn = stub();
    const read = vi.fn((_name: string) => 'dummy-new').mockImplementationOnce(() => {
      throw new Error('could not load dummy-private');
    });
    const adapter = realOpenAiCompatAdapter(new Map([[endpoint.name, endpoint]]), read, true);
    await expect(complete(adapter)).rejects.toMatchObject({ code: 'unsupported', message: 'unsupported' });
    expect(fetchFn).not.toHaveBeenCalled();
    await expect(complete(adapter)).resolves.toMatchObject({ text: 'ok' });
    expect(read.mock.calls).toEqual([[endpoint.apiKeyEnv], [endpoint.apiKeyEnv]]);
    expect(fetchFn.mock.lastCall?.[1].headers).toMatchObject({ Authorization: 'Bearer dummy-new' });
  });

  it('rechecks a development loopback table when used by a production adapter', async () => {
    const fetchFn = stub();
    const endpoints = loadEndpoints(JSON.stringify([{ ...endpoint, baseUrl: 'http://127.0.0.1:8123/v1' }]));
    const env = { [endpoint.apiKeyEnv]: 'dummy' };
    await expect(complete(realOpenAiCompatAdapter(endpoints, env, true))).rejects.toMatchObject({ code: 'unsupported' });
    expect(fetchFn).not.toHaveBeenCalled();
    await complete(realOpenAiCompatAdapter(endpoints, env, false));
    expect(fetchFn.mock.lastCall?.[0]).toBe('http://127.0.0.1:8123/v1/chat/completions');
  });

  it('refuses malformed credentials and cancelled calls without starting a request', async () => {
    const fetchFn = stub();
    const env = { [endpoint.apiKeyEnv]: 'dummy\r\nInjected: value' };
    const adapter = realOpenAiCompatAdapter(new Map([[endpoint.name, endpoint]]), env, true);
    await expect(complete(adapter)).rejects.toMatchObject({ code: 'unsupported' });
    env[endpoint.apiKeyEnv] = 'dummy';
    await expect(complete(adapter, AbortSignal.abort())).rejects.toMatchObject({ code: 'model_timeout' });
    expect(fetchFn).not.toHaveBeenCalled();
  });

  it('never retries a failed fetch or exposes upstream details', async () => {
    const fetchFn = stub();
    const env = { [endpoint.apiKeyEnv]: 'dummy-private' };
    const adapter = realOpenAiCompatAdapter(new Map([[endpoint.name, endpoint]]), env, true);
    fetchFn.mockRejectedValueOnce(new Error('upstream echoed dummy-private and Test prompt'));
    const failure = await complete(adapter).catch((error: unknown) => error);
    expect(failure).toBeInstanceOf(AdapterError);
    expect(failure).toMatchObject({ code: 'model_error' });
    expect(String((failure as Error).stack)).not.toMatch(/dummy-private|Test prompt|upstream echoed/);
    expect(fetchFn).toHaveBeenCalledTimes(1);
  });
});
