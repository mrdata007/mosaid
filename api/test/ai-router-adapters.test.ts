// The router's adapters against FAKES (fake fetch, fake SDK, fake ModelClient): no network, no key, no
// cost. Checks the wire request (host, headers, body), the answer / tool-call / usage mapping, the Ergo
// rules (reasoning_effort required and never 'none', output budget >= 8192), the SigV4-signed Converse call
// (IAM keys) and the Bearer / Chat Completions option, that the existing
// clients are wrapped unchanged, and that no key or content reaches an error.
import { afterEach, describe, expect, it, vi } from 'vitest';
import { anthropicModelClient, buildRequest, type MessagesApi } from '../src/ai/anthropic.js';
import { isAiChannel } from '../src/ai/channel.js';
import { ModelCallError, type ModelClient, type ModelRequest } from '../src/ai/client.js';
import { bedrockAdapter, bedrockChatUrl, buildBedrockChatBody, buildConverseBody, conversePath } from '../src/ai/router/adapters/bedrock.js';
import { canonicalUri, signV4 } from '../src/ai/router/adapters/sigv4.js';
import { realGeminiClient } from '../src/ai/gemini.js';
import { buildGoogleBody, GEMINI_MODEL_RE, googleAdapter, GOOGLE_GENERATE_BASE, type HttpFetch } from '../src/ai/router/adapters/google.js';
import { DEFAULT_ROUTES } from '../src/ai/router/routes.js';
import { anthropicAdapter, googleInteractionsAdapter } from '../src/ai/router/adapters/model-client.js';
import { realAdaptersFromEnv } from '../src/ai/router/index.js';
import { AdapterError, adapterErrorDetailText, type ChatRequest, type ToolDeclaration } from '../src/ai/router/types.js';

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
      // The visible text parts as received (none here: the only text part is a thought).
      textParts: [],
      toolCalls: [{ id: 'g1', name: 'stock', args: { recherche: 'ciment' } }],
      stopReason: 'tool_use',
      model: 'gemini-4-hydrogen',
      usage: { inputTokens: 1200, outputTokens: 340, thoughtsTokens: 300, cachedTokens: 800, cacheWriteTokens: 0 },
    });
  });

  it('gemini-helium (Mosaid IA since 2026-12-18): thinking level low, never temperature / topP / topK / thinkingBudget', async () => {
    expect(GEMINI_MODEL_RE.test('gemini-helium')).toBe(true);
    const f = fakeFetch({ candidates: [{ finishReason: 'STOP', content: { parts: [{ text: 'ok' }] } }], usageMetadata: { promptTokenCount: 10, candidatesTokenCount: 2 } });
    for (const w of ['text_chat', 'actions_read', 'agent_route', 'agent_plan', 'agent_summary'] as const) {
      const route = DEFAULT_ROUTES[w];
      expect(route.model).toBe('gemini-helium');
      const a = await googleAdapter(f.fn, KEY).complete(route.model!, route.options, req({ tools: TOOLS }), sig());
      expect(a).toMatchObject({ text: 'ok', model: 'gemini-helium' });
      const c = f.calls.at(-1)!;
      expect(c.url).toBe(`${GOOGLE_GENERATE_BASE}gemini-helium:generateContent`);
      const gc = c.body.generationConfig as Record<string, unknown>;
      expect(gc).toEqual({ maxOutputTokens: w === 'agent_plan' ? 3072 : 2048, thinkingConfig: { thinkingLevel: 'low' } });
      const wire = JSON.stringify(c.body);
      for (const field of ['temperature', 'topP', 'topK', 'thinkingBudget', 'top_p', 'top_k', 'thinking_budget']) expect(wire).not.toContain(field);
    }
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
    // The cause: HTTP status (0 = network, no answer), no status word in an empty body.
    expect([e1.status, e1.reason, e2.status, e2.reason]).toEqual([429, undefined, 0, undefined]);
  });

  describe('why a call failed: HTTP status and Google status word only', () => {
    const PROMPT = 'Combien de ciment ?';
    const errorBody = (code: number, status: unknown) => ({
      error: { code, status, message: `Quota exceeded for key ${KEY}, prompt: ${PROMPT}`, details: [{ reason: 'RATE_LIMIT_EXCEEDED', metadata: { key: KEY } }] },
    });
    const failing = (status: number, body: unknown, badJson = false): HttpFetch => async () => ({
      ok: false, status, json: async () => { if (badJson) throw new Error(`not json ${KEY}`); return body; },
    });
    const leaks = (e: AdapterError) => {
      const all = JSON.stringify({ ...e, message: e.message, stack: e.stack, keys: Object.keys(e) });
      for (const s of [KEY, PROMPT, 'Quota exceeded', 'RATE_LIMIT_EXCEEDED']) expect(all).not.toContain(s);
    };

    it.each([
      [429, 'RESOURCE_EXHAUSTED'],
      [503, 'UNAVAILABLE'],
      [400, 'INVALID_ARGUMENT'],
      [403, 'PERMISSION_DENIED'],
      [404, 'NOT_FOUND'],
      [500, 'INTERNAL'],
    ] as const)('HTTP %i -> model_error with status %i and reason %s, nothing else from the body', async (status, word) => {
      const e = await errOf(googleAdapter(failing(status, errorBody(status, word)), KEY).complete('gemini-helium', { thinkingLevel: 'low' }, req(), sig()));
      expect(e).toBeInstanceOf(AdapterError);
      expect(e).toMatchObject({ code: 'model_error', status, reason: word, message: 'model_error' });
      expect(adapterErrorDetailText(e)).toBe(`HTTP ${status} ${word}`);
      leaks(e);
    });

    it('a status word that is not an upper-case word, or no JSON body: status only', async () => {
      for (const bad of [`RESOURCE_EXHAUSTED ${KEY}`, 'resource_exhausted', 42, { x: 1 }, 'AB', 'A'.repeat(41)]) {
        const e = await errOf(googleAdapter(failing(429, errorBody(429, bad)), KEY).complete('gemini-helium', {}, req(), sig()));
        expect(e).toMatchObject({ code: 'model_error', status: 429 });
        expect(e.reason).toBeUndefined();
        leaks(e);
      }
      const e = await errOf(googleAdapter(failing(502, null, true), KEY).complete('gemini-helium', {}, req(), sig()));
      expect(e).toMatchObject({ code: 'model_error', status: 502 });
      expect(e.reason).toBeUndefined();
      leaks(e);
      expect(adapterErrorDetailText(e)).toBe('HTTP 502');
    });

    it('network failure = status 0 ("network"); our own timeout = model_timeout without a status', async () => {
      const net: HttpFetch = async () => { throw new Error(`ECONNRESET ${KEY} ${PROMPT}`); };
      const e = await errOf(googleAdapter(net, KEY).complete('gemini-helium', {}, req(), sig()));
      expect(e).toMatchObject({ code: 'model_error', status: 0 });
      expect(adapterErrorDetailText(e)).toBe('network');
      leaks(e);
      const ac = new AbortController();
      const slow: HttpFetch = async () => { ac.abort(); throw new Error('aborted'); };
      const t = await errOf(googleAdapter(slow, KEY).complete('gemini-helium', {}, req(), ac.signal));
      expect(t.code).toBe('model_timeout');
      expect(t.status).toBeUndefined();
      expect(adapterErrorDetailText(t)).toBeNull();
    });

    it('AdapterError itself refuses an unsafe reason or status', () => {
      const e = new AdapterError('model_error', undefined, { status: 1.5, reason: 'not a word' });
      expect(e.status).toBeUndefined();
      expect(e.reason).toBeUndefined();
      expect(e.message).toBe('model_error');
    });
  });
});

describe('bedrock Converse + SigV4 (Ergo-1.0, IAM keys)', () => {
  const creds = { accessKeyId: 'AKIDTESTNOTREAL', secretAccessKey: 'secret/NOT+REAL+test0123456789abcdef' };
  const now = () => new Date('2026-12-02T13:45:00Z');
  const sigv4 = (over: object = {}) => ({ region: 'eu-west-3', auth: { kind: 'sigv4' as const, ...creds, ...over }, now });
  const ok = {
    output: { message: { role: 'assistant', content: [{ reasoningContent: { reasoningText: { text: 'x' } } }, { text: 'Je regarde.' }, { toolUse: { toolUseId: 't1', name: 'stock', input: { recherche: 'ciment' } } }] } },
    stopReason: 'tool_use',
    usage: { inputTokens: 500, outputTokens: 120, totalTokens: 2620, cacheReadInputTokens: 1800, cacheWriteInputTokens: 200 },
    metrics: { latencyMs: 640 },
  };

  it('POST /model/<id>/converse on bedrock-runtime.<region>, signed for service "bedrock"; the secret never leaves the signature', async () => {
    const f = fakeFetch(ok);
    const a = await bedrockAdapter(f.fn, sigv4()).complete('global.amazon.ergo-1.0', { reasoningEffort: 'medium', maxOutputTokens: 1000 }, req({ tools: TOOLS }), sig());
    const c = f.calls[0]!;
    expect(c.url).toBe('https://bedrock-runtime.eu-west-3.amazonaws.com/model/global.amazon.ergo-1.0/converse');
    expect(c.channel).toBe(true);
    expect(c.headers['X-Amz-Date']).toBe('20261202T134500Z');
    expect(c.headers.Authorization).toMatch(/^AWS4-HMAC-SHA256 Credential=AKIDTESTNOTREAL\/20261202\/eu-west-3\/bedrock\/aws4_request, SignedHeaders=accept;content-type;host;x-amz-date, Signature=[0-9a-f]{64}$/);
    // The signature is the one SigV4 gives for exactly this request.
    const body = JSON.stringify(c.body);
    const expected = signV4({ method: 'POST', host: 'bedrock-runtime.eu-west-3.amazonaws.com', path: '/model/global.amazon.ergo-1.0/converse', headers: { 'Content-Type': 'application/json', Accept: 'application/json' }, body, region: 'eu-west-3', service: 'bedrock', credentials: creds, now: now() });
    expect(c.headers.Authorization).toBe(expected.Authorization);
    expect(JSON.stringify(c)).not.toContain(creds.secretAccessKey);
    expect(c.body).toEqual({
      messages: [{ role: 'user', content: [{ text: 'Combien de ciment ?' }] }],
      system: [{ text: 'SYS' }, { text: 'PACK' }, { cachePoint: { type: 'default' } }],
      inferenceConfig: { maxTokens: 8192 },
      toolConfig: { tools: [{ toolSpec: { name: 'stock', description: 'Stock', inputSchema: { json: TOOLS[0]!.parameters } } }] },
      additionalModelRequestFields: { reasoning_effort: 'medium' },
    });
    // Converse counts cache reads / writes apart from inputTokens.
    expect(a).toEqual({ text: 'Je regarde.', toolCalls: [{ id: 't1', name: 'stock', args: { recherche: 'ciment' } }], stopReason: 'tool_use', model: 'global.amazon.ergo-1.0', usage: { inputTokens: 2500, outputTokens: 120, cachedTokens: 1800, cacheWriteTokens: 200 } });
  });

  it("a ':' in the model id is sent as %3A and encoded again in the canonical URI; temporary credentials sign the token", async () => {
    expect(conversePath('amazon.nova-pro-v1:0')).toBe('/model/amazon.nova-pro-v1%3A0/converse');
    expect(canonicalUri(conversePath('amazon.nova-pro-v1:0'))).toBe('/model/amazon.nova-pro-v1%253A0/converse');
    const f = fakeFetch(ok);
    await bedrockAdapter(f.fn, sigv4({ sessionToken: 'TOKEN-NOT-REAL' })).complete('amazon.nova-pro-v1:0', { reasoningEffort: 'low' }, req(), sig());
    expect(f.calls[0]!.url).toBe('https://bedrock-runtime.eu-west-3.amazonaws.com/model/amazon.nova-pro-v1%3A0/converse');
    expect(f.calls[0]!.headers['X-Amz-Security-Token']).toBe('TOKEN-NOT-REAL');
    expect(f.calls[0]!.headers.Authorization).toContain('SignedHeaders=accept;content-type;host;x-amz-date;x-amz-security-token,');
  });

  it('structured output (outputConfig.textFormat, schema as a string), tool history, tier, a larger budget kept', () => {
    const b = buildConverseBody({ reasoningEffort: 'high', maxOutputTokens: 20_000, tier: 'flex', temperature: 0.2 }, req({
      cacheable: '',
      jsonSchema: { type: 'object', additionalProperties: false },
      messages: [
        { role: 'user', parts: [{ kind: 'text', text: 'q' }] },
        { role: 'model', parts: [{ kind: 'toolCall', call: { id: 'c1', name: 'stock', args: { recherche: 'x' } } }] },
        { role: 'user', parts: [{ kind: 'toolResult', id: 'c1', name: 'stock', result: { reponse: '12' } }] },
      ],
    }));
    expect(b).toEqual({
      messages: [
        { role: 'user', content: [{ text: 'q' }] },
        { role: 'assistant', content: [{ toolUse: { toolUseId: 'c1', name: 'stock', input: { recherche: 'x' } } }] },
        { role: 'user', content: [{ toolResult: { toolUseId: 'c1', content: [{ json: { reponse: '12' } }] } }] },
      ],
      system: [{ text: 'SYS' }],
      inferenceConfig: { maxTokens: 20_000, temperature: 0.2 },
      outputConfig: { textFormat: { type: 'json_schema', structure: { jsonSchema: { schema: '{"type":"object","additionalProperties":false}', name: 'answer' } } } },
      additionalModelRequestFields: { reasoning_effort: 'high' },
      serviceTier: { type: 'flex' },
    });
  });

  it('stop reasons; a non-object tool input = tool_args_invalid', async () => {
    const answer = async (data: object) => bedrockAdapter(fakeFetch(data).fn, sigv4()).complete('global.amazon.ergo-1.0', { reasoningEffort: 'low' }, req(), sig());
    expect((await answer({ output: { message: { content: [{ text: 'a' }] } }, stopReason: 'end_turn' })).stopReason).toBe('end_turn');
    expect((await answer({ output: { message: { content: [{ text: 'a' }] } }, stopReason: 'max_tokens' })).stopReason).toBe('max_tokens');
    expect((await answer({ output: { message: { content: [] } }, stopReason: 'content_filtered' })).stopReason).toBe('refusal');
    expect((await answer({ output: { message: { content: [{ toolUse: { toolUseId: 'x', name: 'stock', input: 'oops' } }] } }, stopReason: 'tool_use' })).stopReason).toBe('tool_args_invalid');
  });

  it('Ergo rules before any call: effort required, never none / minimal; no batch; text only; bad model or region refused', async () => {
    const f = fakeFetch(ok);
    const ad = bedrockAdapter(f.fn, sigv4());
    const code = async (model: string, o: Parameters<typeof ad.complete>[1], r = req()) => (await errOf(ad.complete(model, o, r, sig()))).code;
    expect(await code('global.amazon.ergo-1.0', {})).toBe('unsupported');
    expect(await code('global.amazon.ergo-1.0', { reasoningEffort: 'none' })).toBe('unsupported');
    expect(await code('global.amazon.ergo-1.0', { reasoningEffort: 'minimal' })).toBe('unsupported');
    expect(await code('global.amazon.ergo-1.0', { reasoningEffort: 'low', tier: 'batch' })).toBe('unsupported');
    expect(await code('global.amazon.ergo-1.0', { reasoningEffort: 'low' }, req({ documents: [{ mime: 'image/png', data: Buffer.from('p'), title: 'p' }] }))).toBe('unsupported');
    expect(await code('us.amazon/ergo', { reasoningEffort: 'low' })).toBe('unsupported');
    expect(f.calls).toHaveLength(0);
    expect(() => bedrockAdapter(f.fn, { region: 'evil.com/x', auth: { kind: 'sigv4', ...creds } })).toThrow('config_invalid: AWS_REGION');
  });

  it('HTTP error: unbilled, no credential in the error', async () => {
    const e = await errOf(bedrockAdapter(fakeFetch({ message: 'The security token included in the request is invalid' }, { ok: false }).fn, sigv4()).complete('global.amazon.ergo-1.0', { reasoningEffort: 'low' }, req(), sig()));
    expect(e).toMatchObject({ code: 'model_error', usage: { inputTokens: 0, outputTokens: 0 } });
    expect(e.message).not.toContain(creds.secretAccessKey);
    expect(e.message).not.toContain(creds.accessKeyId);
  });
});

describe('bedrock Chat Completions + Bearer API key (option)', () => {
  const bearer = { region: 'eu-central-1', auth: { kind: 'bearer' as const, apiKey: KEY }, api: 'chat_completions' as const };
  const ok = {
    choices: [{ finish_reason: 'tool_calls', message: { content: null, tool_calls: [{ id: 'b1', type: 'function', function: { name: 'stock', arguments: '{"recherche":"ciment"}' } }] } }],
    usage: { prompt_tokens: 2000, completion_tokens: 500, prompt_tokens_details: { cached_tokens: 1500 } },
  };

  it('bedrock-runtime /openai/v1/chat/completions, Bearer key, reasoning_effort, max_completion_tokens >= 8192, tools, schema, tier', async () => {
    const f = fakeFetch(ok);
    const a = await bedrockAdapter(f.fn, bearer).complete('us.amazon.ergo-1.0', { reasoningEffort: 'xhigh', tier: 'flex', maxOutputTokens: 1000 }, req({ tools: TOOLS, jsonSchema: { type: 'object' } }), sig());
    const c = f.calls[0]!;
    expect(c.url).toBe('https://bedrock-runtime.eu-central-1.amazonaws.com/openai/v1/chat/completions');
    expect(c.url).toBe(bedrockChatUrl('eu-central-1'));
    expect(c.headers.Authorization).toBe(`Bearer ${KEY}`);
    expect(c.body).toMatchObject({
      model: 'us.amazon.ergo-1.0',
      messages: [{ role: 'system', content: 'SYS' }, { role: 'system', content: 'PACK' }, { role: 'user', content: [{ type: 'text', text: 'Combien de ciment ?' }] }],
      tools: [{ type: 'function', function: { name: 'stock' } }],
      response_format: { type: 'json_schema', json_schema: { name: 'answer', schema: { type: 'object' }, strict: true } },
      reasoning_effort: 'xhigh',
      max_completion_tokens: 8192,
      service_tier: 'flex',
    });
    expect(a).toEqual({ text: '', toolCalls: [{ id: 'b1', name: 'stock', args: { recherche: 'ciment' } }], stopReason: 'tool_use', model: 'us.amazon.ergo-1.0', usage: { inputTokens: 2000, outputTokens: 500, cachedTokens: 1500, cacheWriteTokens: 0 } });
  });

  it('maps a tool-call history; standard tier sends no service_tier', () => {
    const b = buildBedrockChatBody('global.amazon.ergo-1.0', { reasoningEffort: 'low' }, req({
      cacheable: '',
      messages: [
        { role: 'user', parts: [{ kind: 'text', text: 'q' }] },
        { role: 'model', parts: [{ kind: 'toolCall', call: { id: 'c1', name: 'stock', args: { recherche: 'x' } } }] },
        { role: 'user', parts: [{ kind: 'toolResult', id: 'c1', name: 'stock', result: { reponse: '12' } }] },
      ],
    }));
    expect(b).not.toHaveProperty('service_tier');
    expect(b.messages).toEqual([
      { role: 'system', content: 'SYS' },
      { role: 'user', content: [{ type: 'text', text: 'q' }] },
      { role: 'assistant', content: null, tool_calls: [{ id: 'c1', type: 'function', function: { name: 'stock', arguments: '{"recherche":"x"}' } }] },
      { role: 'tool', tool_call_id: 'c1', content: '{"reponse":"12"}' },
    ]);
  });

  it('bad tool arguments -> tool_args_invalid; refusal; length; HTTP error keyless', async () => {
    const run = (data: object) => bedrockAdapter(fakeFetch(data).fn, bearer).complete('us.amazon.ergo-1.0', { reasoningEffort: 'low' }, req({ tools: TOOLS }), sig());
    const a = await run({ choices: [{ finish_reason: 'tool_calls', message: { tool_calls: [{ id: 'x', function: { name: 'stock', arguments: '{oops' } }] } }], usage: { prompt_tokens: 10, completion_tokens: 2 } });
    expect(a).toMatchObject({ stopReason: 'tool_args_invalid', toolCalls: [{ id: 'x', name: 'stock', args: {} }] });
    expect((await run({ choices: [{ finish_reason: 'stop', message: { content: '', refusal: 'no' } }] })).stopReason).toBe('refusal');
    expect(await run({ choices: [{ finish_reason: 'length', message: { content: 'abc' } }] })).toMatchObject({ text: 'abc', stopReason: 'max_tokens' });
    const e = await errOf(bedrockAdapter(fakeFetch({}, { ok: false }).fn, bearer).complete('us.amazon.ergo-1.0', { reasoningEffort: 'low' }, req(), sig()));
    expect(e.code).toBe('model_error');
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
    expect(Object.keys(realAdaptersFromEnv({ AWS_BEARER_TOKEN_BEDROCK: KEY, AWS_REGION: 'eu-central-1', ANTHROPIC_API_KEY: KEY })).sort()).toEqual(['anthropic', 'bedrock']);
    // IAM keys (SigV4) need both halves and a region.
    expect(Object.keys(realAdaptersFromEnv({ AWS_ACCESS_KEY_ID: 'AKIDTEST', AWS_REGION: 'eu-west-3' }))).toEqual([]);
    expect(Object.keys(realAdaptersFromEnv({ AWS_ACCESS_KEY_ID: 'AKIDTEST', AWS_SECRET_ACCESS_KEY: 'x', AWS_REGION: 'eu-west-3' }))).toEqual(['bedrock']);
  });
});

describe('real adapters never follow a redirect (the key header and the company text stay on the vendor host)', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('Gemini generateContent, Bedrock and the Gemini Interactions client pass redirect: error to fetch', async () => {
    const seen: (RequestInit | undefined)[] = [];
    // A stubbed global fetch: no network, it records the options and fails.
    vi.stubGlobal('fetch', async (_url: string, init?: RequestInit) => {
      seen.push(init);
      throw new TypeError('no network in tests');
    });
    const a = realAdaptersFromEnv({ GEMINI_API_KEY: 'test-key-not-real', AWS_REGION: 'eu-west-3', AWS_ACCESS_KEY_ID: 'AKIDTESTNOTREAL', AWS_SECRET_ACCESS_KEY: 'secret-not-real' });
    const r: ChatRequest = { system: 's', cacheable: '', messages: [{ role: 'user', parts: [{ kind: 'text', text: 'x' }] }] };
    await a.google!.complete('gemini-4-neon', {}, r, new AbortController().signal).catch(() => undefined);
    await a.bedrock!.complete('global.amazon.ergo-1.0', { reasoningEffort: 'low' }, r, new AbortController().signal).catch(() => undefined);
    await realGeminiClient('test-key-not-real')
      .complete({ model: 'gemini-4-neon', system: 's', cacheable: '', perCall: '', instruction: 'x', documents: [], maxOutputTokens: 100 }, new AbortController().signal)
      .catch(() => undefined);
    expect(seen).toHaveLength(3);
    for (const init of seen) expect(init?.redirect).toBe('error');
  });
});

describe('Bedrock regions: EU only (Paris, Frankfurt)', () => {
  const creds = { kind: 'sigv4' as const, accessKeyId: 'AKIDTESTNOTREAL', secretAccessKey: 'secret-not-real' };
  const noFetch: HttpFetch = async () => {
    throw new Error('must not be called');
  };

  it('eu-west-3 and eu-central-1 are accepted; us-east-1 and any other region are refused when the adapter is built', () => {
    for (const region of ['eu-west-3', 'eu-central-1']) expect(() => bedrockAdapter(noFetch, { region, auth: creds })).not.toThrow();
    for (const region of ['us-east-1', 'eu-west-1', 'ap-southeast-1', 'us-west-2']) {
      expect(() => bedrockAdapter(noFetch, { region, auth: creds }), region).toThrow('config_invalid: AWS_REGION');
    }
    expect(() => realAdaptersFromEnv({ AWS_REGION: 'us-east-1', AWS_ACCESS_KEY_ID: 'AKIDTESTNOTREAL', AWS_SECRET_ACCESS_KEY: 'secret-not-real' })).toThrow('config_invalid: AWS_REGION');
  });

  it('a region changed after the build is refused at call time, before any request', async () => {
    const cfg = { region: 'eu-west-3', auth: creds };
    const ad = bedrockAdapter(noFetch, cfg);
    cfg.region = 'us-east-1';
    const r: ChatRequest = { system: 's', cacheable: '', messages: [{ role: 'user', parts: [{ kind: 'text', text: 'x' }] }] };
    await expect(ad.complete('eu.anthropic.claude-sonnet-4-5-20250929-v1:0', { reasoningEffort: 'low' }, r, new AbortController().signal)).rejects.toMatchObject({ code: 'unsupported' });
  });
});
