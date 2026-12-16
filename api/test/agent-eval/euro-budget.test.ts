import { appendFileSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { EURO_PRICES, euroBudgeted, euroTotals } from './euro-budget.js';

let dir: string;
beforeEach(() => { dir = mkdtempSync(join(tmpdir(), 'offline-euro-test-')); });
afterEach(() => { rmSync(dir, { recursive: true, force: true }); });
const models = { qwen: 'synthetic-a', glm: 'synthetic-b' };
const url = 'https://inference.hetzner.com/v1/chat/completions';
const input = (extra = {}) => ({
  method: 'POST' as const, signal: new AbortController().signal, headers: { Authorization: 'private-marker' },
  body: JSON.stringify({ model: models.qwen, stream: false, max_tokens: 4096,
    messages: [{ role: 'user', content: 'synthetic-marker مرحبا' }], ...extra }),
});
const usage = {
  prompt_tokens: 100, completion_tokens: 20, total_tokens: 120,
  prompt_tokens_details: { cached_tokens: 40 }, completion_tokens_details: { reasoning_tokens: 12 },
};
const reply = (u: unknown = usage) => ({
  ok: true, status: 200, json: async () => ({ usage: u, choices: ['reply-marker'] }),
});

it('flushes the reservation before the send, prevents overlap and prices cache and reasoning once', async () => {
  const send = vi.fn(async () => {
    expect(euroTotals(dir)).toMatchObject({ calls: 1, unknownCalls: 1, spentEur: 0 });
    return reply();
  });
  const first = euroBudgeted(send, dir, models)(url, input());
  await expect(euroBudgeted(send, dir, models)(url, input())).rejects.toThrow();
  expect(await (await first).json()).toEqual(await reply().json());
  expect(send).toHaveBeenCalledTimes(1);
  expect(send).toHaveBeenCalledWith(url, expect.objectContaining({ redirect: 'error' }));
  await euroBudgeted(async () => reply(), dir, models)(url, input({ model: models.glm }));
  const totals = euroTotals(dir);
  expect(totals).toMatchObject({ calls: 2, unknownCalls: 0 });
  expect(totals.spentEur).toBeCloseTo((60 * (.055 + .100) + 40 * (.010 + .025) + 20 * (.330 + .400)) / 1e6, 12);
  expect(totals.reservedEur).toBeGreaterThan(totals.spentEur);
  expect(readFileSync(join(dir, 'euro-budget.jsonl'), 'utf8')).not.toContain('marker');
});

it('shares the absolute cap across both models, retries and fresh wrappers', async () => {
  const send = vi.fn(async () => reply());
  const make = (model: string) => input({ model, messages: [{ role: 'user', content: 'a'.repeat(125000) }] });
  const request = make(models.glm);
  const amount = (2 * Buffer.byteLength(request.body) + 4096 + 64) * 1190 + 4096 * 4760;
  await euroBudgeted(send, dir, models)(url, make(models.qwen));
  const prior = euroTotals(dir).reservedEur;
  const count = Math.floor((5 - prior) * 1e10 / amount);
  for (let i = 0; i < count; i++) await euroBudgeted(send, dir, models)(url, request);
  await expect(euroBudgeted(send, dir, models)(url, request)).rejects.toThrow('evaluation_limit');
  expect(send).toHaveBeenCalledTimes(count + 1);
  expect(euroTotals(dir).reservedEur).toBeLessThanOrEqual(5);
});

it.each([null, {}, { ...usage, completion_tokens: 0 }, { ...usage, total_tokens: 101 },
  { ...usage, completion_tokens_details: { reasoning_tokens: 21 } },
  { prompt_tokens: 100, completion_tokens: 4097 }, { prompt_tokens: 999999, completion_tokens: 1 },
])('halts on invalid or unbounded provider usage %#', async u => {
  const send = vi.fn(async () => reply(u));
  await expect(euroBudgeted(send, dir, models)(url, input())).rejects.toThrow('usage_unknown');
  await expect(euroBudgeted(send, dir, models)(url, input())).rejects.toThrow('usage_unknown');
  expect(send).toHaveBeenCalledTimes(1);
});

it('keeps a failed transport reserved and refuses a torn journal', async () => {
  const send = vi.fn(async () => { throw new Error('offline'); });
  await expect(euroBudgeted(send, dir, models)(url, input())).rejects.toThrow('offline');
  expect(euroTotals(dir).reservedEur).toBeGreaterThan(0);
  await expect(euroBudgeted(send, dir, models)(url, input())).rejects.toThrow('usage_unknown');
  appendFileSync(join(dir, 'euro-budget.jsonl'), '{');
  await expect(euroBudgeted(send, dir, models)(url, input())).rejects.toThrow('usage_unknown');
  expect(send).toHaveBeenCalledTimes(1);
});

it('allows one bounded inline PNG and refuses unknown targets, media or generation counts', async () => {
  const send = vi.fn(async () => reply());
  const call = euroBudgeted(send, dir, models);
  const png = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+X2H8AAAAASUVORK5CYII=';
  const image = (src: string) => ({ type: 'image_url', image_url: { url: src } });
  const images = (...urls: string[]) => ({ messages: [{ role: 'user', content: urls.map(image) }] });
  await expect(call(url + '/other', input())).rejects.toThrow();
  for (const extra of [{ model: 'other' }, { max_tokens: 4097 }, { n: 2 }, { stream: true },
    images('https://example.invalid/'), images(png, png)]) {
    await expect(call(url, input(extra))).rejects.toThrow();
  }
  expect(send).not.toHaveBeenCalled();
  const req = input(images(png));
  await call(url, req);
  expect(euroTotals(dir).reservedEur).toBe(((2 * Buffer.byteLength(req.body) + 4096 + 64 + 16384) * 655 + 4096 * 3927) / 1e10);
});

it('reports one million of each token class at published ex-VAT rates', () => {
  const total = (p: typeof EURO_PRICES[keyof typeof EURO_PRICES]) => p.input + p.cachedInput + p.output;
  expect(total(EURO_PRICES.qwen)).toBeCloseTo(0.395, 10);
  expect(total(EURO_PRICES.glm)).toBeCloseTo(0.525, 10);
});
