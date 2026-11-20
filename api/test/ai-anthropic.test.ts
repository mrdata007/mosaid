// The real model client, with a FAKE SDK `messages` (no network, no cost): request shape, answer and
// usage mapping, errors. And the config: no key = no client.
import Anthropic from '@anthropic-ai/sdk';
import { describe, expect, it } from 'vitest';
import { anthropicModelClient, buildRequest, type MessagesApi } from '../src/ai/anthropic.js';
import { ModelCallError, type ModelRequest } from '../src/ai/client.js';
import { loadConfig } from '../src/config.js';

const req: ModelRequest = {
  model: 'claude-haiku-5-5',
  system: 'SYS',
  cacheable: 'PACK',
  perCall: 'EXAMPLES',
  instruction: 'LIS',
  documents: [{ mime: 'application/pdf', data: Buffer.from('%PDF-1.4 x'), title: 'RC.pdf' }],
  maxOutputTokens: 16000,
};

/** A fake SDK stream. `startedUsage`: the provider began the answer (message_start) before `result` runs. */
function fake(result: () => Promise<unknown>, startedUsage?: object) {
  const calls: { params: unknown; opts: { signal?: AbortSignal; maxRetries?: number } }[] = [];
  const api = {
    messages: {
      stream: (params: unknown, opts: { signal?: AbortSignal }) => {
        calls.push({ params, opts });
        let onEvent: ((e: unknown, snap: unknown) => void) | undefined;
        return {
          on: (name: string, f: (e: unknown, snap: unknown) => void) => {
            if (name === 'streamEvent') onEvent = f;
          },
          finalMessage: async () => {
            if (startedUsage) onEvent?.({ type: 'message_start' }, { usage: startedUsage });
            return result();
          },
        };
      },
    },
  } as unknown as MessagesApi;
  return { api, calls };
}

const message = {
  model: 'claude-haiku-5-5',
  stop_reason: 'end_turn',
  content: [
    { type: 'thinking', thinking: '', signature: 's' },
    { type: 'text', text: '{"a":' },
    { type: 'text', text: '1}' },
  ],
  usage: { input_tokens: 1200, output_tokens: 300, cache_creation_input_tokens: 900, cache_read_input_tokens: null },
};

describe('buildRequest', () => {
  it('pack cached in system; PDFs, company part and instruction in the user turn; no tool', () => {
    const p = buildRequest(req);
    expect(p.model).toBe('claude-haiku-5-5');
    expect(p.max_tokens).toBe(16000);
    expect(p.system).toEqual([
      { type: 'text', text: 'SYS' },
      { type: 'text', text: 'PACK', cache_control: { type: 'ephemeral' } },
    ]);
    expect(p.messages).toEqual([
      {
        role: 'user',
        content: [
          { type: 'document', source: { type: 'base64', media_type: 'application/pdf', data: Buffer.from('%PDF-1.4 x').toString('base64') }, title: 'RC.pdf' },
          { type: 'text', text: 'EXAMPLES' },
          { type: 'text', text: 'LIS' },
        ],
      },
    ]);
    expect(p).not.toHaveProperty('tools');
    expect(p).not.toHaveProperty('fallbacks');
  });
  it('empty pack / company part: no empty text block (the API refuses them)', () => {
    const p = buildRequest({ ...req, cacheable: '', perCall: '', documents: [] });
    expect(p.system).toEqual([{ type: 'text', text: 'SYS' }]);
    expect(p.messages[0]!.content).toEqual([{ type: 'text', text: 'LIS' }]);
  });
});

describe('anthropicModelClient', () => {
  it('maps text, stop reason, answering model and all four token counts; passes the abort signal', async () => {
    const { api, calls } = fake(async () => message);
    const ac = new AbortController();
    const a = await anthropicModelClient(api).complete(req, ac.signal);
    expect(a).toEqual({
      text: '{"a":1}',
      stopReason: 'end_turn',
      model: 'claude-haiku-5-5',
      usage: { inputTokens: 1200, outputTokens: 300, cacheWriteTokens: 900, cacheReadTokens: 0 },
    });
    expect(calls[0]!.opts.signal).toBe(ac.signal);
    expect(calls[0]!.opts.maxRetries).toBe(0);
  });
  it('a call cut after the answer started is billed: input as reported, output at the cap', async () => {
    const { api } = fake(async () => {
      throw new Error('stream broke');
    }, { input_tokens: 5000, output_tokens: 1, cache_creation_input_tokens: 700, cache_read_input_tokens: null });
    const err = (await anthropicModelClient(api).complete(req, new AbortController().signal).catch((x: unknown) => x)) as ModelCallError;
    expect(err.code).toBe('model_error');
    expect(err.usage).toEqual({ inputTokens: 5000, outputTokens: 16000, cacheWriteTokens: 700, cacheReadTokens: 0 });
  });
  it('a refusal comes back as a stop reason (routes.ts records model_refused with its tokens)', async () => {
    const { api } = fake(async () => ({ ...message, stop_reason: 'refusal', content: [] }));
    const a = await anthropicModelClient(api).complete(req, new AbortController().signal);
    expect(a.stopReason).toBe('refusal');
    expect(a.usage.inputTokens).toBe(1200);
  });
  it('aborted -> model_timeout; API error -> model_error; never the raw SDK error', async () => {
    const ac = new AbortController();
    ac.abort();
    const t = fake(async () => {
      throw new Anthropic.APIUserAbortError();
    });
    await expect(anthropicModelClient(t.api).complete(req, ac.signal)).rejects.toMatchObject({ code: 'model_timeout' });
    const e = fake(async () => {
      throw new Error('overloaded: secret detail');
    });
    const err = await anthropicModelClient(e.api).complete(req, new AbortController().signal).catch((x: unknown) => x);
    expect(err).toBeInstanceOf(ModelCallError);
    expect((err as ModelCallError).code).toBe('model_error');
    expect((err as Error).message).toBe('model_error');
  });
});

describe('config', () => {
  const base = { DATABASE_URL: 'postgres://x/y', PIN_PEPPER: 'p'.repeat(40), FILES_MASTER_KEY: Buffer.alloc(32, 7).toString('base64') };
  it('no key or an empty key = no client; a key is kept as is', () => {
    expect(loadConfig(base).anthropicApiKey).toBeNull();
    expect(loadConfig({ ...base, ANTHROPIC_API_KEY: '  ' }).anthropicApiKey).toBeNull();
    expect(loadConfig({ ...base, ANTHROPIC_API_KEY: 'test-key-not-real' }).anthropicApiKey).toBe('test-key-not-real');
  });
});

describe('images and JSON schema (shared ModelRequest, inbox)', () => {
  it('an image becomes a titled image block; a schema becomes output_config.format', () => {
    const schema = { type: 'object' };
    const r = buildRequest({ ...req, documents: [{ mime: 'image/png', data: Buffer.from('png'), title: 'p1.png' }], jsonSchema: schema });
    const content = (r.messages[0]!.content as { type: string }[]).map((c) => c.type);
    expect(content.slice(0, 2)).toEqual(['text', 'image']);
    expect(r.output_config).toEqual({ effort: 'medium', format: { type: 'json_schema', schema } });
    expect(buildRequest(req).output_config).toEqual({ effort: 'medium' });
  });
});

describe('document type guard', () => {
  it('a document type outside the interface is refused before any call (not billed)', async () => {
    const { api, calls } = fake(async () => {
      throw new Error('must not be called');
    });
    const bad = { ...req, documents: [{ mime: 'image/gif', data: Buffer.from('x'), title: 'x.gif' }] } as unknown as ModelRequest;
    const e = await anthropicModelClient(api).complete(bad, new AbortController().signal).catch((x) => x);
    expect(e).toBeInstanceOf(ModelCallError);
    expect(e.code).toBe('model_error');
    expect(e.usage.inputTokens + e.usage.outputTokens).toBe(0);
    expect(calls).toHaveLength(0);
  });
});
