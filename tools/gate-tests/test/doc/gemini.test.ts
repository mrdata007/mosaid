import { mkdirSync, mkdtempSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import { callCostUSD, estimateDoc, geminiPageTokens, providerOf, worstCaseCallUSD } from '../../src/doc/cost.js';
import { GEMINI_URL, readDocGemini } from '../../src/doc/gemini.js';
import { DOC_JSON_SCHEMA, type FetchFn } from '../../src/doc/mistral.js';
import { PROMPT } from '../../src/doc/reader.js';
import { main, type RunDeps } from '../../src/doc/run.js';

const HEADER = 'file,pages,type,supplier,doc_number,date,supplier_ICE,total_HT,TVA,total_TTC,notes,checked_by_ali';
const KEY = 'gemini-test-key-DO-NOT-LEAK';

function png(width: number, height: number): Buffer {
  const h = Buffer.alloc(33);
  Buffer.from('89504e470d0a1a0a', 'hex').copy(h, 0);
  h.writeUInt32BE(13, 8);
  h.write('IHDR', 12, 'ascii');
  h.writeUInt32BE(width, 16);
  h.writeUInt32BE(height, 20);
  return h;
}

function fixtureSet(): string {
  const root = mkdtempSync(join(tmpdir(), 'g-doc-g-'));
  mkdirSync(join(root, 'pages'));
  writeFileSync(join(root, 'pages', 'S__a__p1.png'), png(1000, 1000));
  writeFileSync(join(root, 'pages', 'S__a__p2.png'), png(1000, 1000));
  writeFileSync(join(root, 'pages', 'S__b__p1.png'), png(1000, 1000));
  writeFileSync(
    join(root, 'labels.csv'),
    `${HEADER}\nS/a.pdf,2,facture,Acme,F1,2025-01-02,001825580000084,,,1200.00,,x\nS/b.pdf,1,BL,Acme,B7,2025-01-03,,,,,,x\n`,
  );
  return root;
}

const GOOD: Record<number, object> = {
  2: { doc_type: 'facture', supplier_name: 'Acme', supplier_ice: '001825580000084', doc_number: 'F1', date: '2025-01-02', total_ttc: 1200 },
  1: { doc_type: 'BL', supplier_name: 'Acme', supplier_ice: null, doc_number: 'B7', date: '2025-01-03', total_ttc: null },
};

type Req = { url: string; init: { headers: Record<string, string>; body: string } };

function fakeFetch(reply?: (n: number) => { status?: number; text?: string | null }) {
  const calls: Req[] = [];
  const fn = vi.fn(async (url: string, init: Req['init']) => {
    calls.push({ url, init });
    const body = JSON.parse(init.body) as { input: { type: string }[] };
    const n = body.input.filter((c) => c.type === 'image').length;
    const r = reply?.(calls.length) ?? {};
    const status = r.status ?? 200;
    const text = r.text === undefined ? JSON.stringify(GOOD[n]) : r.text;
    const json = {
      object: 'interaction',
      status: 'completed',
      steps: text === null ? [] : [{ type: 'thought' }, { type: 'model_output', content: [{ type: 'text', text }] }],
      usage: { total_input_tokens: 3000, total_output_tokens: 100, total_thought_tokens: 900 },
    };
    return { ok: status < 400, status, json: async () => json, text: async () => 'err' };
  });
  return { fetch: fn as unknown as FetchFn, calls, fn };
}

function deps(over: Partial<RunDeps> = {}): RunDeps & { lines: string[] } {
  const lines: string[] = [];
  return {
    createClient: () => {
      throw new Error('Claude client must not be created for a Gemini run');
    },
    loadImage: () => Buffer.from([0xff, 0xd8, 0xff, 0xd9]),
    env: { GEMINI_API_KEY: KEY },
    log: (s) => lines.push(s),
    error: (s) => lines.push(`ERR ${s}`),
    outDir: mkdtempSync(join(tmpdir(), 'g-doc-g-out-')),
    now: () => new Date('2026-11-20T10:00:00Z'),
    ...over,
    lines,
  } as RunDeps & { lines: string[] };
}

describe('gemini cost', () => {
  it('prices Neon, counts 258 tokens per 768 px tile, and uses the larger output cap for the worst case', () => {
    expect(providerOf('gemini-4-neon')).toBe('gemini');
    expect(callCostUSD('gemini-4-neon', 1_000_000, 1_000_000)).toBeCloseTo(18);
    expect(geminiPageTokens(300, 300)).toBe(258);
    expect(geminiPageTokens(1000, 1000)).toBe(4 * 258);
    expect(estimateDoc([{ width: 1000, height: 1000 }], 'gemini-4-neon')).toEqual({ inputTokens: 1000 + 4 * 258, outputTokens: 4000 });
    expect(worstCaseCallUSD('gemini-4-neon', { inputTokens: 0, outputTokens: 1 })).toBeCloseTo((16_000 * 15) / 1e6);
  });
});

describe('readDocGemini', () => {
  it('posts the pages + prompt to the Interactions API with a JSON schema, store off, key in the header only', async () => {
    const f = fakeFetch();
    const pages = [
      { path: 'p1', width: 10, height: 20 },
      { path: 'p2', width: 10, height: 20 },
    ];
    const r = await readDocGemini(f.fetch, KEY, 'gemini-4-neon', pages, () => Buffer.from([1, 2, 3]));
    // Thinking tokens are counted as output (billed as output).
    expect(r).toMatchObject({ ok: true, inputTokens: 3000, outputTokens: 1000, answer: { doc_type: 'facture', total_ttc: 1200 } });
    const { url, init } = f.calls[0]!;
    expect(url).toBe(GEMINI_URL);
    expect(init.headers['x-goog-api-key']).toBe(KEY);
    expect(url).not.toContain(KEY);
    const body = JSON.parse(init.body);
    expect(body).toMatchObject({ model: 'gemini-4-neon', store: false });
    expect(body.tools).toBeUndefined();
    expect(body.response_format).toEqual({ type: 'text', mime_type: 'application/json', schema: DOC_JSON_SCHEMA });
    expect(body.input.map((c: { type: string }) => c.type)).toEqual(['image', 'image', 'text']);
    expect(body.input[0]).toEqual({ type: 'image', data: 'AQID', mime_type: 'image/jpeg' });
    expect(body.input[2].text).toBe(PROMPT);
    expect(init.body).not.toContain(KEY);
  });

  it('retries 429 and turns empty, non-JSON, off-schema answers and errors into failures', async () => {
    const page = [{ path: 'p', width: 1, height: 1 }];
    const load = () => Buffer.from([1]);
    const sleep = vi.fn(async () => {});
    const busy = fakeFetch((n) => (n === 1 ? { status: 429 } : {}));
    expect(await readDocGemini(busy.fetch, KEY, 'm', page, load, { sleep })).toMatchObject({ ok: true, answer: { doc_type: 'BL' } });
    expect(sleep).toHaveBeenCalledTimes(1);
    expect(await readDocGemini(fakeFetch(() => ({ text: null })).fetch, KEY, 'm', page, load)).toMatchObject({ ok: false, reason: 'parse_failed', outputTokens: 1000 });
    expect(await readDocGemini(fakeFetch(() => ({ text: 'hello' })).fetch, KEY, 'm', page, load)).toMatchObject({ ok: false, reason: 'parse_failed' });
    expect(await readDocGemini(fakeFetch(() => ({ text: '{"doc_type":"invoice"}' })).fetch, KEY, 'm', page, load)).toMatchObject({ ok: false, reason: 'parse_failed' });
    expect(await readDocGemini(fakeFetch(() => ({ status: 400 })).fetch, KEY, 'm', page, load)).toMatchObject({ ok: false, reason: 'api_error' });
    const noImage = () => {
      throw new Error('no python');
    };
    const f = fakeFetch();
    expect(await readDocGemini(f.fetch, KEY, 'm', page, noImage)).toMatchObject({ ok: false, reason: 'image_error' });
    expect(f.fn).not.toHaveBeenCalled();
  });
});

describe('g-doc run with Gemini', () => {
  it('estimate needs no key and makes no call; spending needs GEMINI_API_KEY', async () => {
    const f = fakeFetch();
    const d = deps({ env: {}, fetch: f.fetch });
    expect(await main(['--set', fixtureSet(), '--models', 'gemini'], d)).toBe(0);
    expect(d.lines.join('\n')).toMatch(/gemini-4-neon: 3 pages/);
    expect(d.lines.join('\n')).toMatch(/GEMINI_API_KEY/);
    expect(f.fn).not.toHaveBeenCalled();
    const e = deps({ env: {} });
    expect(await main(['--set', fixtureSet(), '--models', 'gemini', '--confirm-spend'], e)).toBe(1);
    expect(e.lines.join('\n')).toMatch(/GEMINI_API_KEY is not set/);
  });

  it('runs Neon, builds no Claude client, writes a report without the key or document content', async () => {
    const f = fakeFetch();
    const d = deps({ fetch: f.fetch });
    expect(await main(['--set', fixtureSet(), '--models', 'gemini', '--confirm-spend'], d)).toBe(0);
    expect(f.fn).toHaveBeenCalledTimes(2);
    expect(d.lines.join('\n')).toMatch(/Cheapest model that passes: gemini-4-neon/);
    const files = readdirSync(d.outDir).sort();
    const md = readFileSync(join(d.outDir, files[1]!), 'utf8');
    const json = readFileSync(join(d.outDir, files[0]!), 'utf8');
    for (const secret of [KEY, 'Acme', '001825580000084', 'S__a__p1']) {
      expect(md).not.toContain(secret);
      expect(json).not.toContain(secret);
      expect(d.lines.join('\n')).not.toContain(secret);
    }
  });
});
