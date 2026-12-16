import { appendFileSync, existsSync, mkdirSync, readFileSync, rmdirSync } from 'node:fs';
import { join } from 'node:path';
import { z } from '@erp/contract';
import type { HttpFetch } from '../../src/ai/router/adapters/google.js';

export type EuroModel = 'qwen' | 'glm';
// https://www.hetzner.com/ai/inference-api/ — published EUR per million, excluding VAT.
export const EURO_PRICES = {
  qwen: { input: 0.055, output: 0.33, cachedInput: 0.01 },
  glm: { input: 0.1, output: 0.4, cachedInput: 0.025 },
} as const;
// Keep the original higher limits for reservations only. No cache discount
// when reserving, and no release after a cheaper response.
const reservationUnits = {
  qwen: { input: 655, output: 3927 },
  glm: { input: 1190, output: 4760 },
} as const;
const reservedCost = (model: EuroModel, input: number, output: number) =>
  input * reservationUnits[model].input + output * reservationUnits[model].output;
const units = 10_000_000_000; // Four decimals per million. No rounding per call.
const ceiling = 5 * units;
const cost = (model: EuroModel, input: number, output: number, cached = 0) => {
  const p = EURO_PRICES[model];
  return (input - cached) * Math.round(p.input * 10000) + output * Math.round(p.output * 10000)
    + cached * Math.round(p.cachedInput * 10000);
};

const count = z.number().int().positive();
const reserve = z.object({
  model: z.enum(['qwen', 'glm']), input: count.max(400_000), output: count.max(4096),
}).strict();
const receipt = z.object({
  prompt_tokens: count, completion_tokens: count, total_tokens: count.optional(),
  prompt_tokens_details: z.object({ cached_tokens: z.number().int().nonnegative().optional() }).nullish(),
  completion_tokens_details: z.object({ reasoning_tokens: z.number().int().nonnegative().optional() }).nullish(),
}).transform(u => ({
  input: u.prompt_tokens, output: u.completion_tokens, cached: u.prompt_tokens_details?.cached_tokens ?? 0,
  reasoning: u.completion_tokens_details?.reasoning_tokens ?? 0,
  total: u.total_tokens ?? u.prompt_tokens + u.completion_tokens,
}));
const paid = z.object({
  input: count, output: count, cached: z.number().int().nonnegative(), reasoning: z.number().int().nonnegative(), total: count,
}).strict();
function checkedCost(r: z.infer<typeof reserve>, p: z.infer<typeof paid>) {
  // OpenAI-compatible completion_tokens already includes reasoning tokens.
  if (p.total !== p.input + p.output || p.input > r.input || p.output > r.output ||
      p.cached > p.input || p.reasoning > p.output) throw new Error('usage_unknown');
  return cost(r.model, p.input, p.output, p.cached);
}

const file = (dir: string) => join(dir, 'euro-budget.jsonl');
function journal(dir: string) {
  const raw = existsSync(file(dir)) ? readFileSync(file(dir), 'utf8') : '';
  const lines = raw.split('\n');
  if (lines.pop() !== '') throw new Error('usage_unknown');
  let spent = 0;
  let reserved = 0;
  let calls = 0;
  for (let i = 0; i < lines.length; i += 2) {
    const r = reserve.parse(JSON.parse(lines[i]!));
    reserved += reservedCost(r.model, r.input, r.output);
    if (reserved > ceiling) throw new Error('evaluation_limit');
    calls++;
    if (i + 1 < lines.length) spent += checkedCost(r, paid.parse(JSON.parse(lines[i + 1]!)));
  }
  return { spent, reserved, calls, unknownCalls: lines.length % 2 };
}

export function euroTotals(directory: string) {
  const { spent, reserved, calls, unknownCalls } = journal(directory);
  return { spentEur: spent / units, reservedEur: reserved / units, calls, unknownCalls };
}

const part = z.discriminatedUnion('type', [
  z.object({ type: z.literal('text'), text: z.string() }),
  z.object({ type: z.literal('image_url'), image_url: z.object({ url: z.string() }) }),
]);
// Restrict the wire format to one non-streamed generation. In particular no
// n, best_of, alternate generation limits, external media or audio requests.
const request = z.object({
  model: z.string().min(1), stream: z.literal(false), max_tokens: count.max(4096),
  messages: z.array(z.object({ content: z.union([z.string(), z.null(), z.array(part)]) })).min(1).max(128),
  tools: z.array(z.unknown()).optional(), response_format: z.object({}).optional(),
  temperature: z.number().optional(), reasoning_effort: z.string().optional(),
}).strict();

function estimate(body: string, models: Record<EuroModel, string>) {
  const bytes = Buffer.byteLength(body, 'utf8');
  if (bytes > 128 * 1024) throw new Error('evaluation_limit');
  const b = request.parse(JSON.parse(body));
  const model = b.model === models.qwen ? 'qwen' : b.model === models.glm ? 'glm' : null;
  if (!model || !models.qwen || !models.glm || models.qwen === models.glm) throw new Error('evaluation_input');
  let images = 0;
  for (const message of b.messages) {
    if (!Array.isArray(message.content)) continue;
    for (const p of message.content) {
      if (p.type !== 'image_url') continue;
      const data = /^data:image\/png;base64,([a-zA-Z0-9+/]+=*)$/.exec(p.image_url.url);
      if (!data || ++images > 1) throw new Error('evaluation_input');
      const png = Buffer.from(data[1]!, 'base64');
      if (png.length < 24 || png.subarray(0, 8).toString('hex') !== '89504e470d0a1a0a' ||
          png.readUInt32BE(16) > 1024 || png.readUInt32BE(20) > 1024) throw new Error('evaluation_input');
    }
  }
  // Count the entire UTF-8 wire payload twice, plus template and vision headroom.
  const input = 2 * bytes + 4096 + 64 * b.messages.length + images * 16384;
  return reserve.parse({ model, input, output: b.max_tokens });
}

/** One shared, append-only journal for smoke, both models, repairs and restarts.
 * An incomplete pair or a stale exclusive lock stops all future dispatch. */
export function euroBudgeted(send: HttpFetch, directory: string, models: Record<EuroModel, string>): HttpFetch {
  const lock = join(directory, 'euro-budget.lock');
  const record = (row: object) => appendFileSync(file(directory), JSON.stringify(row) + '\n', { flush: true, mode: 0o600 });
  return async (url, init) => {
    if (url !== 'https://inference.hetzner.com/v1/chat/completions' || init.method !== 'POST') throw new Error('evaluation_input');
    const r = estimate(init.body, models);
    mkdirSync(directory, { recursive: true, mode: 0o700 });
    mkdirSync(lock, { mode: 0o700 });
    try {
      const prior = journal(directory);
      if (prior.unknownCalls) throw new Error('usage_unknown');
      // Never release a reservation, even on a cache hit or a short completion.
      if (prior.reserved + reservedCost(r.model, r.input, r.output) > ceiling) throw new Error('evaluation_limit');
      init.signal.throwIfAborted();
      record(r);
      const options = { ...init, redirect: 'error' as const };
      const response = await send(url, options);
      if (!response.ok) throw new Error('usage_unknown');
      const data = await response.json();
      const parsed = z.object({ usage: receipt }).safeParse(data);
      if (!parsed.success) throw new Error('usage_unknown');
      checkedCost(r, parsed.data.usage);
      record(parsed.data.usage);
      return { ok: true, status: response.status, json: async () => data };
    } finally {
      rmdirSync(lock);
    }
  };
}
