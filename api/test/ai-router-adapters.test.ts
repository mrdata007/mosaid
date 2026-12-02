// The router's adapters against FAKES (fake fetch, fake SDK, fake ModelClient): no network, no key, no
// cost. Checks the wire request (host, headers, body), the answer / tool-call / usage mapping, the Ergo
// rules (reasoning_effort required and never 'none', max_completion_tokens >= 8192), that the existing
// clients are wrapped unchanged, and that no key or content reaches an error.
import { describe, expect, it } from 'vitest';
import { anthropicModelClient, buildRequest, type MessagesApi } from '../src/ai/anthropic.js';
import { isAiChannel } from '../src/ai/channel.js';
import { ModelCallError, type ModelClient, type ModelRequest } from '../src/ai/client.js';
import { bedrockAdapter, bedrockChatUrl, buildBedrockBody } from '../src/ai/router/adapters/bedrock.js';
import { buildGoogleBody, googleAdapter, GOOGLE_GENERATE_BASE, type HttpFetch } from '../src/ai/router/adapters/google.js';
import { anthropicAdapter, googleInteractionsAdapter } from '../src/ai/router/adapters/model-client.js';
import { realAdaptersFromEnv } from '../src/ai/router/index.js';
import { AdapterError, type ChatRequest, type ToolDeclaration } from '../src/ai/router/types.js';

const KEY = 'test-key-not-real-0123456789';
const sig = () => new AbortController().signal;
const TOOLS: ToolDeclaration[] = [{ name: 'stock', description: 'Stock', parameters: { type: 'object', properties: { recherche: { type: 'string' } } } }];
const req = (over: Partial<ChatRequest> = {}): ChatRequest => ({
  system: 'SYS',
  cacheable: 'PACK',
  messages: [{ role: 'user', parts: [{ kind: 'text', text: 'Combien de ciment ?' }] }],
  ...over,
});

function fakeFetch(answer: unknown, opts: { ok?: boolean; throws?: boolean } = {}) {
  const calls: { url: string; headers: Record<string, string>; body: Record<string, unknown>; channel: boolean }[] = [];
  const fn: HttpFetch = async (url, init) => {
    calls.push({ url, headers: init.headers, body: JSON.parse(init.body) as Record<string, unknown>, channel: isAiChannel() });
    if (opts.throws) throw new Error(`network down ${KEY}`);
    return { ok: opts.ok ?? true, status: opts.ok === false ? 429 : 200, json: async () => answer };
  };
  return { fn, calls };
}

const errOf = async (p: Promise<unknown>): Promise<AdapterError> => (await p.catch((e: unknown) => e)) as AdapterError;

describe('google (generateContent, any Gemini model)', () => {
  it('fixed host, key in a header only, thinking level, tools, schema, documents in the first user turn', async () => {
    const f = fakeFetch({
      candidates: [{ finishReason: 'STOP', content: { parts: [{ text: 'pense', thought: true }, { functionCall: { id: 'g1', name: 'stock', args: { recherche: 'ciment' } } }] } }],
      usageMetadata: { promptTokenCount: 1200, candidatesTokenCount: 40, thoughtsTokenCount: 300, cachedContentTokenCount: 800 },
    });
    const a = await googleAdapter(f.fn, KEY).complete(
      'gemini-4-hydrogen',
      { thinkingLevel: 'low', maxOutputTokens: 2048, temperature: 0.2 },
      req({ tools: TOOLS, jsonSchema: { type: 'object' }, documents: [{ mime: 'image/png', data: Buffer.from('png'), title: 'page 1' }] }),
      sig(),
    );
    const c = f.calls[0]!;
    expect(c.url).toBe(`${GOOGLE_GENERATE_BASE}gemini-4-hydrogen:generateContent`);
    expect(c.url).not.toContain(KEY);
    expect(c.headers['x-goog-api-key']).toBe(KEY);
    expect(c.channel).toBe(true);
    expect(c.body).toMatchObject({
      systemInstruction: { parts: [{ text: 'SYS\n\nPACK' }] },
      tools: [{ functionDeclarations: [{ name: 'stock' }] }],
      generationConfig: { maxOutputTokens: 2048, temperature: 0.2, thinkingConfig: { thinkingLevel: 'low' }, responseMimeType: 'application/json', responseJsonSchema: { type: 'object' } },
    });
    const first = (c.body.contents as { parts: Record<string, unknown>[] }[])[0]!.parts;
    expect(first[0]).toEqual({ text: 'Document : page 1' });
    expect(first[1]).toEqual({ inlineData: { mimeType: 'image/png', data: Buffer.from('png').toString('base64') } });
    expect(a).toEqual({
      text: '',
      toolCalls: [{ id: 'g1', name: 'stock', args: { recherche: 'ciment' } }],
      stopReason: 'tool_use',
      model: 'gemini-4-hydrogen',
      usage: { inputTokens: 1200, outputTokens: 340, cachedTokens: 800, cacheWriteTokens: 0 },
    });
  });

  it('maps a tool-call history and stop reasons', async () => {
    const body = buildGoogleBody({}, req({ messages: [
      { role: 'user', parts: [{ kind: 'text', text: 'q' }] },
      { role: 'model', parts: [{ kind: 'toolCall', call: { id: '1', name: 'stock', args: { recherche: 'x' } } }] },
      { role: 'user', parts: [{ kind: 'toolResult', id: '1', name: 'stock', result: { reponse: '12' } }] },
    ] }));
    expect(body.contents).toEqual([
      { role: 'user', parts: [{ text: 'q' }] },
      { role: 'model', parts: [{ functionCall: { name: 'stock', args: { recherche: 'x' } } }] },
      { role: 'user', parts: [{ functionResponse: { name: 'stock', response: { reponse: '12' } } }] },
    ]);
    for (const [finish, stop] of [['MAX_TOKENS', 'max_tokens'], ['SAFETY', 'refusal'], ['MALFORMED_FUNCTION_CALL', 'tool_args_invalid'], ['STOP', 'end_turn']]) {
      const f = fakeFetch({ candidates: [{ finishReason: finish, content: { parts: [{ text: 'x' }] } }] });
      expect((await googleAdapter(f.fn, KEY).complete('gemini-4-neon', {}, req(), sig())).stopReason).toBe(stop);
    }
  });

  it('refuses a bad model name or tier before any call; HTTP / network errors carry no key', async () => {
    const f = fakeFetch({});
    expect((await errOf(googleAdapter(f.fn, KEY).complete('../../x', {}, req(), sig()))).code).toBe('unsupported');
    expect((await errOf(googleAdapter(f.fn, KEY).complete('gemini-4-neon', { tier: 'flex' }, req(), sig()))).code).toBe('unsupported');
    expect(f.calls).toHaveLength(0);
    const e1 = await errOf(googleAdapter(fakeFetch({}, { ok: false }).fn, KEY).complete('gemini-4-neon', {}, req(), sig()));
    const e2 = await errOf(googleAdapter(fakeFetch({}, { throws: true }).fn, KEY).complete('gemini-4-neon', {}, req(), sig()));
    for (const e of [e1, e2]) {
      expect(e).toBeInstanceOf(AdapterError);
      expect(e.code).toBe('model_error');
      expect(e.message).not.toContain(KEY);
    }
  });
});

describe('bedrock (Chat Completions, Ergo-1.0)', () => {
  const ok = {
    choices: [{ finish_reason: 'tool_calls', message: { content: null, tool_calls: [{ id: 'b1', type: 'function', function: { name: 'stock', arguments: '{"recherche":"ciment"}' } }] } }],
    usage: { prompt_tokens: 2000, completion_tokens: 500, prompt_tokens_details: { cached_tokens: 1500 } },
  };

  it('bedrock-runtime host for the region, Bearer key, reasoning_effort, max_completion_tokens >= 8192, tools, schema, tier', async () => {
    const f = fakeFetch(ok);
    const a = await bedrockAdapter(f.fn, KEY, 'us-east-1').complete('us.amazon.ergo-1.0', { reasoningEffort: 'low', tier: 'flex', maxOutputTokens: 1000 }, req({ tools: TOOLS, jsonSchema: { type: 'object' } }), sig());
    const c = f.calls[0]!;
    expect(c.url).toBe('https://bedrock-runtime.us-east-1.amazonaws.com/openai/v1/chat/completions');
    expect(c.headers.Authorization).toBe(`Bearer ${KEY}`);
    expect(c.channel).toBe(true);
    expect(c.body).toMatchObject({
      model: 'us.amazon.ergo-1.0',
      messages: [{ role: 'system', content: 'SYS' }, { role: 'system', content: 'PACK' }, { role: 'user', content: [{ type: 'text', text: 'Combien de ciment ?' }] }],
      tools: [{ type: 'function', function: { name: 'stock' } }],
      response_format: { type: 'json_schema', json_schema: { name: 'answer', schema: { type: 'object' }, strict: true } },
      reasoning_effort: 'low',
      max_completion_tokens: 8192,
      service_tier: 'flex',
    });
    expect(a).toEqual({ text: '', toolCalls: [{ id: 'b1', name: 'stock', args: { recherche: 'ciment' } }], stopReason: 'tool_use', model: 'us.amazon.ergo-1.0', usage: { inputTokens: 2000, outputTokens: 500, cachedTokens: 1500, cacheWriteTokens: 0 } });
  });

  it('global profile; a larger budget is kept; standard tier sends no service_tier', () => {
    const b = buildBedrockBody('global.amazon.ergo-1.0', { reasoningEffort: 'high', maxOutputTokens: 20_000 }, req());
    expect(b).toMatchObject({ model: 'global.amazon.ergo-1.0', reasoning_effort: 'high', max_completion_tokens: 20_000 });
    expect(b).not.toHaveProperty('service_tier');
    expect(bedrockChatUrl('eu-west-3')).toBe('https://bedrock-runtime.eu-west-3.amazonaws.com/openai/v1/chat/completions');
  });

  it('maps a tool-call history, PDFs and images', () => {
    const b = buildBedrockBody('us.amazon.ergo-1.0', { reasoningEffort: 'low' }, req({
      cacheable: '',
      documents: [{ mime: 'application/pdf', data: Buffer.from('%PDF'), title: 'avis.pdf' }, { mime: 'image/jpeg', data: Buffer.from('jpg'), title: 'page 2' }],
      messages: [
        { role: 'user', parts: [{ kind: 'text', text: 'q' }] },
        { role: 'model', parts: [{ kind: 'toolCall', call: { id: 'c1', name: 'stock', args: { recherche: 'x' } } }] },
        { role: 'user', parts: [{ kind: 'toolResult', id: 'c1', name: 'stock', result: { reponse: '12' } }] },
      ],
    }));
    expect(b.messages).toEqual([
      { role: 'system', content: 'SYS' },
      { role: 'user', content: [
        { type: 'file', file: { filename: 'avis.pdf', file_data: `data:application/pdf;base64,${Buffer.from('%PDF').toString('base64')}` } },
        { type: 'text', text: 'Document : page 2' },
        { type: 'image_url', image_url: { url: `data:image/jpeg;base64,${Buffer.from('jpg').toString('base64')}` } },
        { type: 'text', text: 'q' },
      ] },
      { role: 'assistant', content: null, tool_calls: [{ id: 'c1', type: 'function', function: { name: 'stock', arguments: '{"recherche":"x"}' } }] },
      { role: 'tool', tool_call_id: 'c1', content: '{"reponse":"12"}' },
    ]);
  });

  it('Ergo rules: no reasoning_effort or "none" is refused before any call; a batch tier too; bad region refused at build', async () => {
    const f = fakeFetch(ok);
    const ad = bedrockAdapter(f.fn, KEY, 'us-east-1');
    expect((await errOf(ad.complete('us.amazon.ergo-1.0', {}, req(), sig()))).code).toBe('unsupported');
    expect((await errOf(ad.complete('us.amazon.ergo-1.0', { reasoningEffort: 'none' }, req(), sig()))).code).toBe('unsupported');
    expect((await errOf(ad.complete('us.amazon.ergo-1.0', { reasoningEffort: 'low', tier: 'batch' }, req(), sig()))).code).toBe('unsupported');
    expect((await errOf(ad.complete('us.amazon/ergo', { reasoningEffort: 'low' }, req(), sig()))).code).toBe('unsupported');
    expect(f.calls).toHaveLength(0);
    expect(() => bedrockAdapter(f.fn, KEY, 'evil.com/x')).toThrow('config_invalid: AWS_REGION');
  });

  it('bad tool arguments -> tool_args_invalid (escalation catches it); refusal; length; HTTP error unbilled and keyless', async () => {
    const bad = fakeFetch({ choices: [{ finish_reason: 'tool_calls', message: { tool_calls: [{ id: 'x', function: { name: 'stock', arguments: '{oops' } }] } }], usage: { prompt_tokens: 10, completion_tokens: 2 } });
    const a = await bedrockAdapter(bad.fn, KEY, 'us-east-1').complete('us.amazon.ergo-1.0', { reasoningEffort: 'low' }, req({ tools: TOOLS }), sig());
    expect(a.stopReason).toBe('tool_args_invalid');
    expect(a.toolCalls).toEqual([{ id: 'x', name: 'stock', args: {} }]);
    const refused = fakeFetch({ choices: [{ finish_reason: 'stop', message: { content: '', refusal: 'no' } }] });
    expect((await bedrockAdapter(refused.fn, KEY, 'us-east-1').complete('us.amazon.ergo-1.0', { reasoningEffort: 'low' }, req(), sig())).stopReason).toBe('refusal');
    const cut = fakeFetch({ choices: [{ finish_reason: 'length', message: { content: 'abc' } }] });
    expect(await bedrockAdapter(cut.fn, KEY, 'us-east-1').complete('us.amazon.ergo-1.0', { reasoningEffort: 'low' }, req(), sig())).toMatchObject({ text: 'abc', stopReason: 'max_tokens' });
    const e = await errOf(bedrockAdapter(fakeFetch({}, { ok: false }).fn, KEY, 'us-east-1').complete('us.amazon.ergo-1.0', { reasoningEffort: 'low' }, req(), sig()));
    expect(e).toMatchObject({ code: 'model_error', usage: { inputTokens: 0, outputTokens: 0 } });
    expect(e.message).not.toContain(KEY);
  });
});

describe('existing clients wrapped unchanged', () => {
  function fakeClient(answer: () => Promise<unknown>) {
    const calls: ModelRequest[] = [];
    const client: ModelClient = {
      complete: async (r) => {
        calls.push(r);
        return answer() as never;
      },
    };
    return { client, calls };
  }

  it('anthropic: the same ModelRequest the workflows build today; Claude usage mapped with cache tokens', async () => {
    const f = fakeClient(async () => ({ text: '{}', stopReason: 'end_turn', model: 'claude-opus-5-5', usage: { inputTokens: 100, outputTokens: 50, cacheWriteTokens: 900, cacheReadTokens: 300 } }));
    const a = await anthropicAdapter(f.client).complete('claude-opus-5-5', { reasoningEffort: 'medium', maxOutputTokens: 4000 }, req({ jsonSchema: { type: 'object' } }), sig());
    expect(f.calls[0]).toEqual({ model: 'claude-opus-5-5', system: 'SYS', cacheable: 'PACK', perCall: '', instruction: 'Combien de ciment ?', documents: [], maxOutputTokens: 4000, jsonSchema: { type: 'object' } });
    expect(a.usage).toEqual({ inputTokens: 1300, outputTokens: 50, cachedTokens: 300, cacheWriteTokens: 900 });
  });

  it('anthropic through the real client with a fake SDK: the wire request is exactly buildRequest()', async () => {
    const params: unknown[] = [];
    const api = {
      messages: {
        stream: (p: unknown) => {
          params.push(p);
          return { on: () => {}, finalMessage: async () => ({ model: 'claude-haiku-5-5', stop_reason: 'end_turn', content: [{ type: 'text', text: 'ok' }], usage: { input_tokens: 1, output_tokens: 1 } }) };
        },
      },
    } as unknown as MessagesApi;
    await anthropicAdapter(anthropicModelClient(api)).complete('claude-haiku-5-5', {}, req(), sig());
    expect(params[0]).toEqual(buildRequest({ model: 'claude-haiku-5-5', system: 'SYS', cacheable: 'PACK', perCall: '', instruction: 'Combien de ciment ?', documents: [], maxOutputTokens: 4000 }));
  });

  it('refuses what the wrapped clients cannot do (tools, other effort / thinking, multi-turn, other tier) before any call', async () => {
    const f = fakeClient(async () => ({}));
    const an = anthropicAdapter(f.client);
    const gi = googleInteractionsAdapter(f.client);
    const cases: [typeof an, Parameters<typeof an.complete>[1], ChatRequest][] = [
      [an, {}, req({ tools: TOOLS })],
      [an, { reasoningEffort: 'high' }, req()],
      [an, { tier: 'flex' }, req()],
      [an, {}, req({ messages: [{ role: 'user', parts: [{ kind: 'text', text: 'a' }] }, { role: 'model', parts: [{ kind: 'text', text: 'b' }] }] })],
      [gi, { thinkingLevel: 'low' }, req()],
    ];
    for (const [ad, o, r] of cases) expect((await errOf(ad.complete('m', o, r, sig()))).code).toBe('unsupported');
    expect(f.calls).toHaveLength(0);
  });

  it('a billed failure keeps its tokens', async () => {
    const f = fakeClient(async () => {
      throw new ModelCallError('model_timeout', { inputTokens: 10, outputTokens: 4000, cacheWriteTokens: 0, cacheReadTokens: 0 });
    });
    expect(await errOf(googleInteractionsAdapter(f.client).complete('gemini-4-neon', { thinkingLevel: 'high' }, req(), sig()))).toMatchObject({ code: 'model_timeout', usage: { inputTokens: 10, outputTokens: 4000 } });
  });
});

describe('adapters from the environment', () => {
  it('a real adapter only with its key (Bedrock needs key + region); nothing is called here', () => {
    expect(Object.keys(realAdaptersFromEnv({}))).toEqual([]);
    expect(Object.keys(realAdaptersFromEnv({ GEMINI_API_KEY: KEY })).sort()).toEqual(['google', 'google_interactions']);
    expect(Object.keys(realAdaptersFromEnv({ AWS_BEARER_TOKEN_BEDROCK: KEY }))).toEqual([]);
    expect(Object.keys(realAdaptersFromEnv({ AWS_BEARER_TOKEN_BEDROCK: KEY, AWS_REGION: 'us-east-1', ANTHROPIC_API_KEY: KEY })).sort()).toEqual(['anthropic', 'bedrock']);
  });
});
