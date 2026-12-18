import { inflateSync } from 'node:zlib';
import { describe, expect, it, vi } from 'vitest';
import { fakeAdapter, textAnswer, type FakeScript } from '../../src/ai/router/adapters/fake.js';
import { createRouter, type CallPolicy } from '../../src/ai/router/router.js';
import { DEFAULT_ROUTES } from '../../src/ai/router/routes.js';
import { AdapterError, NO_CHAT_USAGE, type Route } from '../../src/ai/router/types.js';
import { smoke } from './smoke.js';

const signal = new AbortController().signal;
const allow: CallPolicy['reserve'] = async () => 'ok';
const tool = { id: '1', name: 'count_boxes', args: { count: 5 } };
const answer: FakeScript = ({ req }) => {
  if (req.tools) return { ...textAnswer(''), stopReason: 'tool_use', toolCalls: [tool] };
  if (req.jsonSchema) return textAnswer('{"count":5}');
  return textAnswer(req.documents ? 'Blue' : 'خَمْسَة');
};

function setup(script: FakeScript, overrides: Partial<Route> = {}) {
  const fake = fakeAdapter(script);
  const agent_plan: Route = {
    // fallback: null stated (the default agent_plan has the Hydrogen fallback since 2026-12-18; the smoke refuses any).
    ...DEFAULT_ROUTES.agent_plan, provider: 'fake', model: 'sample', options: { maxOutputTokens: 123 }, fallback: null, ...overrides,
  };
  const router = createRouter({ routes: { ...DEFAULT_ROUTES, agent_plan }, prices: {}, adapters: { fake }, log() {} });
  return { router, calls: fake.calls };
}

describe('offline feature smoke', () => {
  it('reserves each routed probe and saves just the outcomes and metering', async () => {
    const { router, calls } = setup(answer);
    const reserve = vi.fn(allow);
    const save = vi.fn();
    const results = await smoke(router, reserve, signal, save);
    expect(results.map(r => r.feature)).toEqual(['tools', 'json', 'image', 'arabic']);
    expect(results.every(r => r.pass && r.inputTokens === 100 && r.outputTokens === 20)).toBe(true);
    expect(save.mock.calls).toEqual(results.map(r => [r]));
    expect(reserve).toHaveBeenCalledTimes(4);
    expect(calls).toHaveLength(4);
    for (const { req } of calls) {
      expect(req.maxOutputTokens).toBe(123);
      expect(req.messages).toEqual(calls[0]!.req.messages);
    }
    expect(calls[1]!.req.jsonSchema).toMatchObject({ additionalProperties: false, required: ['count'] });
    const png = calls[2]!.req.documents![0]!.data;
    expect(png.subarray(1, 4).toString()).toBe('PNG');
    const pixels = inflateSync(png.subarray(41, 41 + png.readUInt32BE(33)));
    expect(pixels.toString('hex')).toEqual(('00' + '0000ff'.repeat(64)).repeat(64));
  });

  it('rejects extra tool calls or fields, wrong image colours and non-Arabic answers without retries', async () => {
    const { router, calls } = setup(({ req }) => {
      if (req.tools) return { ...textAnswer(''), stopReason: 'tool_use', toolCalls: [tool, tool] };
      if (req.jsonSchema) return textAnswer('{"count":5,"private":true}');
      return textAnswer(req.documents ? 'red' : 'five');
    });
    const results = await smoke(router, allow, signal);
    expect(results.every(r => !r.pass && r.reason === 'unexpected_output')).toBe(true);
    expect(JSON.stringify(results)).not.toContain('private');
    expect(calls).toHaveLength(4);
  });

  it('halts before the first unreserved call, cancellation or fallback', async () => {
    const { router, calls } = setup(answer);
    await expect(smoke(router, async () => 'budget_exceeded', signal)).rejects.toThrow('budget_exceeded');
    await expect(smoke(router, allow, AbortSignal.abort())).rejects.toThrow();
    expect(calls).toHaveLength(0);
    const fallback = setup(answer, { fallback: DEFAULT_ROUTES.agent_plan });
    await expect(smoke(fallback.router, allow, signal)).rejects.toThrow('invalid_smoke_route');
    expect(fallback.calls).toHaveLength(0);
  });

  it('records metered errors and stops on missing usage before another reservation', async () => {
    const { router, calls } = setup(({ req }) => req.tools
      ? new AdapterError('model_refused', textAnswer('').usage) : textAnswer('private', NO_CHAT_USAGE));
    const save = vi.fn();
    await expect(smoke(router, allow, signal, save)).rejects.toThrow('missing_usage');
    expect(calls).toHaveLength(2);
    expect(save.mock.calls.map(([r]) => r.reason)).toEqual(['model_refused', 'missing_usage']);
    expect(JSON.stringify(save.mock.calls)).not.toContain('private');
  });
});
