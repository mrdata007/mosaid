// The real Gemini client, with a FAKE fetch (no network, no cost): request shape, SSE parsing, usage
// mapping, errors and billing of cut calls. The provider router. The config: no key = no client.
import { describe, expect, it } from 'vitest';
import { ModelCallError, PRICED_MODELS, estimateUsage, providerOf, routedModelClient, type ModelClient, type ModelRequest } from '../src/ai/client.js';
import { GEMINI_API_URL, buildInteraction, geminiModelClient, usageFrom, type FetchFn } from '../src/ai/gemini.js';
import { loadConfig } from '../src/config.js';

const req: ModelRequest = {
  model: 'gemini-4-neon',
  system: 'SYS',
  cacheable: 'PACK',
  perCall: 'EXAMPLES',
  instruction: 'LIS',
  documents: [{ mime: 'application/pdf', data: Buffer.from('%PDF-1.4 x'), title: 'RC.pdf' }],
  maxOutputTokens: 16000,
};

const sse = (events: [string, unknown][]) => events.map(([e, d]) => `event: ${e}\ndata: ${typeof d === 'string' ? d : JSON.stringify(d)}\n\n`).join('');

function stream(text: string, failAfter?: number): ReadableStream<Uint8Array> {
  const bytes = new TextEncoder().encode(text);
  let sent = false;
  return new ReadableStream({
    pull(c) {
      if (!sent) {
        sent = true;
        c.enqueue(failAfter === undefined ? bytes : bytes.slice(0, failAfter));
        if (failAfter === undefined) c.close();
      } else {
        c.error(new Error('socket hang up'));
      }
    },
  });
}

function fake(res: () => Promise<{ ok: boolean; status: number; body: ReadableStream<Uint8Array> | null }>) {
  const calls: { url: string; init: Parameters<FetchFn>[1] }[] = [];
  const f: FetchFn = async (url, init) => {
    calls.push({ url, init });
    return res();
  };
  return { f, calls };
}

const ok = (body: string) => async () => ({ ok: true, status: 200, body: stream(body) });

const good = sse([
  ['interaction.created', { interaction: { id: 'i1', status: 'in_progress', model: 'gemini-4-neon' } }],
  ['step.start', { index: 0, step: { type: 'thought' } }],
  ['step.delta', { index: 0, delta: { type: 'text', text: 'SECRET THOUGHT' } }],
  ['step.stop', { index: 0 }],
  ['step.start', { index: 1, step: { type: 'model_output' } }],
  ['step.delta', { index: 1, delta: { type: 'text', text: '{"a":' } }],
  ['step.delta', { index: 1, delta: { type: 'text', text: '1}' } }],
  ['step.stop', { index: 1 }],
  [
    'interaction.completed',
    {
      interaction: {
        id: 'i1',
        status: 'completed',
        model: 'gemini-4-neon',
        usage: { total_input_tokens: 50000, total_cached_tokens: 8000, total_output_tokens: 3000, total_thought_tokens: 2000 },
      },
    },
  ],
  ['done', '[DONE]'],
]);

describe('buildInteraction', () => {
  it('system + pack in system_instruction; titled PDFs, company part and instruction as input; no tool, not stored', () => {
    const b = buildInteraction(req) as Record<string, unknown>;
    expect(b.model).toBe('gemini-4-neon');
    expect(b.system_instruction).toBe('SYS\n\nPACK');
    expect(b.input).toEqual([
      { type: 'text', text: 'Document : RC.pdf' },
      { type: 'document', mime_type: 'application/pdf', data: Buffer.from('%PDF-1.4 x').toString('base64') },
      { type: 'text', text: 'EXAMPLES' },
      { type: 'text', text: 'LIS' },
    ]);
    expect(b.generation_config).toEqual({ max_output_tokens: 16000, thinking_level: 'medium', thinking_summaries: 'none' });
    expect(b.stream).toBe(true);
    expect(b.store).toBe(false);
    expect(b).not.toHaveProperty('tools');
  });
  it('empty pack / company part: no empty block', () => {
    const b = buildInteraction({ ...req, cacheable: '', perCall: '', documents: [] }) as { system_instruction: string; input: unknown[] };
    expect(b.system_instruction).toBe('SYS');
    expect(b.input).toEqual([{ type: 'text', text: 'LIS' }]);
  });
});

describe('geminiModelClient', () => {
  it('fixed host, key in header only; answer = model_output text (never thoughts); usage mapped', async () => {
    const { f, calls } = fake(ok(good));
    const ac = new AbortController();
    const a = await geminiModelClient(f, 'test-key-not-real').complete(req, ac.signal);
    expect(calls).toHaveLength(1);
    expect(calls[0]!.url).toBe('https://generativelanguage.googleapis.com/v1beta/interactions');
    expect(calls[0]!.url).toBe(GEMINI_API_URL);
    expect(calls[0]!.init.headers['x-goog-api-key']).toBe('test-key-not-real');
    expect(calls[0]!.init.body).not.toContain('test-key-not-real');
    expect(calls[0]!.init.signal).toBe(ac.signal);
    expect(a.text).toBe('{"a":1}');
    expect(a.stopReason).toBe('end_turn');
    expect(a.model).toBe('gemini-4-neon');
    // input without the cached part; thinking added to output.
    expect(a.usage).toEqual({ inputTokens: 42000, outputTokens: 5000, cacheWriteTokens: 0, cacheReadTokens: 8000 });
  });

  it('incomplete -> max_tokens (flag tronque); blocked -> refusal', async () => {
    const withStatus = (s: string) =>
      sse([
        ['interaction.created', { interaction: { id: 'i' } }],
        ['interaction.completed', { interaction: { status: s, model: 'gemini-4-neon', usage: { total_input_tokens: 10, total_output_tokens: 5 } } }],
      ]);
    const c1 = geminiModelClient(fake(ok(withStatus('incomplete'))).f, 'k');
    expect((await c1.complete(req, new AbortController().signal)).stopReason).toBe('max_tokens');
    const c2 = geminiModelClient(fake(ok(withStatus('blocked'))).f, 'k');
    expect((await c2.complete(req, new AbortController().signal)).stopReason).toBe('refusal');
  });

  it('failed status: model_error billed with the tokens Google counted', async () => {
    const body = sse([
      ['interaction.created', { interaction: { id: 'i' } }],
      ['interaction.completed', { interaction: { status: 'failed', usage: { total_input_tokens: 900, total_output_tokens: 10 } } }],
    ]);
    const e = await geminiModelClient(fake(ok(body)).f, 'k').complete(req, new AbortController().signal).catch((x) => x);
    expect(e).toBeInstanceOf(ModelCallError);
    expect(e.code).toBe('model_error');
    expect(e.usage).toEqual({ inputTokens: 900, outputTokens: 10, cacheWriteTokens: 0, cacheReadTokens: 0 });
  });

  it('HTTP error before the stream (429 / 400 / 500): model_error, not billed', async () => {
    for (const status of [400, 429, 500]) {
      const e = await geminiModelClient(fake(async () => ({ ok: false, status, body: null })).f, 'k')
        .complete(req, new AbortController().signal)
        .catch((x) => x);
      expect(e).toBeInstanceOf(ModelCallError);
      expect(e.code).toBe('model_error');
      expect(e.usage).toEqual({ inputTokens: 0, outputTokens: 0, cacheWriteTokens: 0, cacheReadTokens: 0 });
    }
  });

  it('cut after interaction.created (socket dies / error event): billed at the estimate, output at 3 x the cap', async () => {
    const created = sse([['interaction.created', { interaction: { id: 'i' } }]]);
    const e1 = await geminiModelClient(
      fake(async () => ({ ok: true, status: 200, body: stream(created + 'event: step.start\n', created.length) })).f,
      'k',
    )
      .complete(req, new AbortController().signal)
      .catch((x) => x);
    expect(e1).toBeInstanceOf(ModelCallError);
    expect(e1.code).toBe('model_error');
    expect(e1.usage).toEqual(estimateUsage(req));
    expect(e1.usage.outputTokens).toBe(48000);

    const errEv = created + sse([['error', { error: { message: 'Deadline expired', code: 'gateway_timeout' }, event_type: 'error' }]]);
    const e2 = await geminiModelClient(fake(ok(errEv)).f, 'k').complete(req, new AbortController().signal).catch((x) => x);
    expect(e2.code).toBe('model_error');
    expect(e2.usage).toEqual(estimateUsage(req));

    // Stream ends without interaction.completed: same.
    const e3 = await geminiModelClient(fake(ok(created)).f, 'k').complete(req, new AbortController().signal).catch((x) => x);
    expect(e3.usage).toEqual(estimateUsage(req));
  });

  it('aborted before any event: model_timeout with no tokens (routes.ts then counts its estimate)', async () => {
    const ac = new AbortController();
    ac.abort();
    const f: FetchFn = async () => {
      throw Object.assign(new Error('aborted'), { name: 'AbortError' });
    };
    const e = await geminiModelClient(f, 'k').complete(req, ac.signal).catch((x) => x);
    expect(e).toBeInstanceOf(ModelCallError);
    expect(e.code).toBe('model_timeout');
    expect(e.usage.inputTokens + e.usage.outputTokens).toBe(0);
  });

  it('usageFrom: missing / bad numbers count as 0, never negative', () => {
    expect(usageFrom(undefined)).toEqual({ inputTokens: 0, outputTokens: 0, cacheWriteTokens: 0, cacheReadTokens: 0 });
    expect(usageFrom({ total_input_tokens: 5, total_cached_tokens: 9, total_output_tokens: -3 })).toEqual({
      inputTokens: 0,
      outputTokens: 0,
      cacheWriteTokens: 0,
      cacheReadTokens: 9,
    });
  });
});

describe('provider router', () => {
  const tag = (name: string): ModelClient => ({
    complete: async (r) => ({ text: name, stopReason: 'end_turn', model: r.model, usage: { inputTokens: 1, outputTokens: 1, cacheWriteTokens: 0, cacheReadTokens: 0 } }),
  });
  it('the model name picks the provider; only priced models', () => {
    expect(providerOf('gemini-4-neon')).toBe('gemini');
    expect(providerOf('claude-haiku-5-5')).toBe('anthropic');
    expect(providerOf('gemini-4-carbon')).toBeNull();
    expect(providerOf('gpt-5')).toBeNull();
    expect(PRICED_MODELS).toContain('gemini-4-neon');
  });
  it('routes by model; a provider with no key / an unpriced model fails before any call, not billed', async () => {
    const s = new AbortController().signal;
    const both = routedModelClient({ anthropic: tag('A'), gemini: tag('G') });
    expect((await both.complete(req, s)).text).toBe('G');
    expect((await both.complete({ ...req, model: 'claude-haiku-5-5' }, s)).text).toBe('A');
    const onlyClaude = routedModelClient({ anthropic: tag('A') });
    const e = await onlyClaude.complete(req, s).catch((x) => x);
    expect(e).toBeInstanceOf(ModelCallError);
    expect(e.code).toBe('model_error');
    expect(e.usage.inputTokens + e.usage.outputTokens).toBe(0);
    const e2 = await both.complete({ ...req, model: 'gemini-4-carbon' }, s).catch((x) => x);
    expect(e2.code).toBe('model_error');
  });
  it('timeout estimate: Claude output at the cap, Gemini at 3 x the cap', () => {
    expect(estimateUsage({ ...req, model: 'claude-haiku-5-5' }).outputTokens).toBe(16000);
    expect(estimateUsage(req).outputTokens).toBe(48000);
  });
});

describe('config', () => {
  const base = { DATABASE_URL: 'postgres://x/y', PIN_PEPPER: 'p'.repeat(40), FILES_MASTER_KEY: Buffer.alloc(32, 7).toString('base64') };
  it('no Gemini key or an empty one = no client; a key is kept as is', () => {
    expect(loadConfig(base).geminiApiKey).toBeNull();
    expect(loadConfig({ ...base, GEMINI_API_KEY: '  ' }).geminiApiKey).toBeNull();
    expect(loadConfig({ ...base, GEMINI_API_KEY: 'test-key-not-real' }).geminiApiKey).toBe('test-key-not-real');
  });
});

describe('QA fixes and inbox needs', () => {
  const s = () => new AbortController().signal;
  it('a final interaction with no usage is counted at the estimate, never at zero (completed and failed)', async () => {
    const noUsage = (st: string) =>
      sse([
        ['interaction.created', { interaction: { id: 'i' } }],
        ['interaction.completed', { interaction: { status: st } }],
      ]);
    const a = await geminiModelClient(fake(ok(noUsage('completed'))).f, 'k').complete(req, s());
    expect(a.usage).toEqual(estimateUsage(req));
    const e = await geminiModelClient(fake(ok(noUsage('failed'))).f, 'k').complete(req, s()).catch((x) => x);
    expect(e.code).toBe('model_error');
    expect(e.usage).toEqual(estimateUsage(req));
  });

  it('a stream with no final newline still delivers its last event; CRLF lines work', async () => {
    const body = good.replace(/\n/g, '\r\n').replace(/(\r\n)+$/, '');
    const cutDone = body.slice(0, body.lastIndexOf('event: done')).replace(/(\r\n)+$/, '');
    const a = await geminiModelClient(fake(ok(cutDone)).f, 'k').complete(req, s());
    expect(a.text).toBe('{"a":1}');
    expect(a.stopReason).toBe('end_turn');
  });

  it('[DONE] before interaction.completed: cut, billed at the estimate', async () => {
    const body = sse([['interaction.created', { interaction: { id: 'i' } }], ['done', '[DONE]']]);
    const e = await geminiModelClient(fake(ok(body)).f, 'k').complete(req, s()).catch((x) => x);
    expect(e.code).toBe('model_error');
    expect(e.usage).toEqual(estimateUsage(req));
  });

  it('error event before interaction.created: model_error, not billed', async () => {
    const body = sse([['error', { error: { message: 'bad', code: 'invalid' }, event_type: 'error' }]]);
    const e = await geminiModelClient(fake(ok(body)).f, 'k').complete(req, s()).catch((x) => x);
    expect(e.code).toBe('model_error');
    expect(e.usage.inputTokens + e.usage.outputTokens).toBe(0);
  });

  it('no text deltas: the answer is read from the final steps (model_output only)', async () => {
    const body = sse([
      ['interaction.created', { interaction: { id: 'i' } }],
      [
        'interaction.completed',
        {
          interaction: {
            status: 'completed',
            usage: { total_input_tokens: 10, total_output_tokens: 2 },
            steps: [
              { type: 'thought', content: [{ type: 'text', text: 'NO' }] },
              { type: 'model_output', content: [{ type: 'text', text: 'OK' }] },
            ],
          },
        },
      ],
    ]);
    expect((await geminiModelClient(fake(ok(body)).f, 'k').complete(req, s())).text).toBe('OK');
  });

  it('never follows a redirect (the key header would go with it)', async () => {
    const { f, calls } = fake(ok(good));
    await geminiModelClient(f, 'k').complete(req, s());
    expect(calls[0]!.init.redirect).toBe('error');
  });

  it('images and a JSON schema (inbox): image parts and response_format on Gemini', () => {
    const schema = { type: 'object', properties: { class: { type: 'string' } } };
    const b = buildInteraction({
      ...req,
      documents: [{ mime: 'image/jpeg', data: Buffer.from('jpg'), title: 'p1.jpg' }],
      jsonSchema: schema,
    }) as { input: unknown[]; response_format: unknown };
    expect(b.input[1]).toEqual({ type: 'image', mime_type: 'image/jpeg', data: Buffer.from('jpg').toString('base64') });
    expect(b.response_format).toEqual({ type: 'text', mime_type: 'application/json', schema });
    expect(buildInteraction(req)).not.toHaveProperty('response_format');
  });
});
