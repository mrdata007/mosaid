import { mkdirSync, mkdtempSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import { callCostUSD, estimateDoc, mistralPageTokens, providerOf } from '../../src/doc/cost.js';
import { DOC_JSON_SCHEMA, readDocMistral, type FetchFn } from '../../src/doc/mistral.js';
import { PROMPT } from '../../src/doc/reader.js';
import { main, type RunDeps } from '../../src/doc/run.js';

const HEADER = 'file,pages,type,supplier,doc_number,date,supplier_ICE,total_HT,TVA,total_TTC,notes,checked_by_ali';
const KEY = 'mistral-test-key-DO-NOT-LEAK';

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
  const root = mkdtempSync(join(tmpdir(), 'g-doc-m-'));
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

/** Fake Mistral: answers by number of images; `good` decides per model; `reply` can override status or content. */
function fakeFetch(good: (model: string) => boolean, reply?: (n: number) => { status?: number; content?: unknown }) {
  const calls: Req[] = [];
  const fn = vi.fn(async (url: string, init: Req['init']) => {
    calls.push({ url, init });
    const body = JSON.parse(init.body) as { model: string; messages: { content: { type: string }[] }[] };
    const n = body.messages[0]!.content.filter((c) => c.type === 'image_url').length;
    const answer = good(body.model) ? GOOD[n] : { ...GOOD[n], doc_type: 'other' };
    const r = reply?.(calls.length) ?? {};
    const status = r.status ?? 200;
    const json = {
      choices: [{ finish_reason: 'stop', message: { content: r.content ?? JSON.stringify(answer) } }],
      usage: { prompt_tokens: 3000, completion_tokens: 100 },
    };
    return { ok: status < 400, status, json: async () => json, text: async () => 'err' };
  });
  return { fetch: fn as unknown as FetchFn, calls, fn };
}

function deps(over: Partial<RunDeps> = {}): RunDeps & { lines: string[] } {
  const lines: string[] = [];
  return {
    createClient: () => {
      throw new Error('Claude client must not be created for a Mistral run');
    },
    loadImage: () => Buffer.from([0xff, 0xd8, 0xff, 0xd9]),
    env: { MISTRAL_API_KEY: KEY },
    log: (s) => lines.push(s),
    error: (s) => lines.push(`ERR ${s}`),
    outDir: mkdtempSync(join(tmpdir(), 'g-doc-m-out-')),
    now: () => new Date('2026-11-19T10:00:00Z'),
    ...over,
    lines,
  } as RunDeps & { lines: string[] };
}

describe('mistral cost', () => {
  it('knows the provider, EU price and an upper-bound page estimate', () => {
    expect(providerOf('mistral-small-2603')).toBe('mistral');
    expect(providerOf('claude-opus-5-5')).toBe('anthropic');
    expect(callCostUSD('mistral-small-2603', 1_000_000, 1_000_000)).toBeCloseTo((0.15 + 0.6) * 1.1);
    expect(callCostUSD('mistral-large-4-0', 1_000_000, 1_000_000)).toBeCloseTo((0.7 + 2.1) * 1.1);
    // 1000x1000: 63 rows x (63 patches + 1 break)
    expect(mistralPageTokens(1000, 1000)).toBe(63 * 64);
    expect(estimateDoc([{ width: 1000, height: 1000 }], 'mistral-large-4-0').inputTokens).toBe(1000 + 63 * 64);
  });
});

describe('readDocMistral', () => {
  it('posts every page as a base64 image + the prompt to the EU endpoint with a strict schema', async () => {
    const f = fakeFetch(() => true);
    const pages = [
      { path: 'p1', width: 10, height: 20 },
      { path: 'p2', width: 10, height: 20 },
    ];
    const r = await readDocMistral(f.fetch, KEY, 'mistral-small-2603', pages, () => Buffer.from([1, 2, 3]));
    expect(r).toMatchObject({ ok: true, inputTokens: 3000, outputTokens: 100, answer: { doc_type: 'facture', total_ttc: 1200 } });
    const { url, init } = f.calls[0]!;
    expect(url).toBe('https://api.eu.mistral.ai/v1/chat/completions');
    expect(init.headers.Authorization).toBe(`Bearer ${KEY}`);
    const body = JSON.parse(init.body);
    expect(body.tools).toBeUndefined();
    expect(body).toMatchObject({ temperature: 0, top_p: 1 });
    expect(body.response_format).toEqual({ type: 'json_schema', json_schema: { name: 'doc_answer', schema: DOC_JSON_SCHEMA, strict: true } });
    expect(body.messages[0].content.map((c: { type: string }) => c.type)).toEqual(['image_url', 'image_url', 'text']);
    expect(body.messages[0].content[0].image_url).toBe('data:image/jpeg;base64,AQID');
    expect(body.messages[0].content[2].text).toBe(PROMPT);
    expect(DOC_JSON_SCHEMA).not.toHaveProperty('$schema');
  });

  it('reads chunked content, retries 429, and turns bad answers and errors into failures', async () => {
    const page = [{ path: 'p', width: 1, height: 1 }];
    const load = () => Buffer.from([1]);
    const chunks = fakeFetch(() => true, () => ({
      content: [{ type: 'thinking', thinking: [] }, { type: 'text', text: JSON.stringify(GOOD[1]) }],
    }));
    expect(await readDocMistral(chunks.fetch, KEY, 'm', page, load)).toMatchObject({ ok: true, answer: { doc_type: 'BL' } });

    const sleep = vi.fn(async () => {});
    const busy = fakeFetch(() => true, (n) => (n === 1 ? { status: 429 } : {}));
    expect(await readDocMistral(busy.fetch, KEY, 'm', page, load, { sleep })).toMatchObject({ ok: true });
    expect(sleep).toHaveBeenCalledTimes(1);

    const down = fakeFetch(() => true, () => ({ status: 503 }));
    expect(await readDocMistral(down.fetch, KEY, 'm', page, load, { sleep, retryDelaysMs: [1] })).toMatchObject({ ok: false, reason: 'api_error' });
    expect(down.fn).toHaveBeenCalledTimes(2);

    const notJson = fakeFetch(() => true, () => ({ content: 'sorry' }));
    expect(await readDocMistral(notJson.fetch, KEY, 'm', page, load)).toMatchObject({ ok: false, reason: 'parse_failed', inputTokens: 3000 });

    const badSchema = fakeFetch(() => true, () => ({ content: JSON.stringify({ doc_type: 'invoice' }) }));
    expect(await readDocMistral(badSchema.fetch, KEY, 'm', page, load)).toMatchObject({ ok: false, reason: 'parse_failed' });

    const offline = vi.fn(async () => {
      throw new Error('offline');
    }) as unknown as FetchFn;
    expect(await readDocMistral(offline, KEY, 'm', page, load)).toMatchObject({ ok: false, reason: 'api_error' });

    const bad = fakeFetch(() => true);
    const noImage = () => {
      throw new Error('no python');
    };
    expect(await readDocMistral(bad.fetch, KEY, 'm', page, noImage)).toMatchObject({ ok: false, reason: 'image_error' });
    expect(bad.fn).not.toHaveBeenCalled();
  });
});

describe('g-doc run with Mistral', () => {
  it('estimate mode for --models mistral makes no call and needs no key', async () => {
    const f = fakeFetch(() => true);
    const d = deps({ env: {}, fetch: f.fetch });
    expect(await main(['--set', fixtureSet(), '--models', 'mistral'], d)).toBe(0);
    const text = d.lines.join('\n');
    expect(text).toMatch(/mistral-small-2603: 3 pages/);
    expect(text).toMatch(/mistral-large-4-0: 3 pages/);
    expect(text).toMatch(/EU endpoint/);
    expect(f.fn).not.toHaveBeenCalled();
  });

  it('stops a model after 3 API errors in a row and does not climb further', async () => {
    const root = mkdtempSync(join(tmpdir(), 'g-doc-m5-'));
    mkdirSync(join(root, 'pages'));
    const rows = ['a', 'b', 'c', 'd', 'e'].map((x) => {
      writeFileSync(join(root, 'pages', `S__${x}__p1.png`), png(1000, 1000));
      return `S/${x}.pdf,1,BL,Acme,B7,2025-01-03,,,,,,x`;
    });
    writeFileSync(join(root, 'labels.csv'), `${HEADER}\n${rows.join('\n')}\n`);
    const f = fakeFetch(() => true, () => ({ status: 400 }));
    const d = deps({ fetch: f.fetch });
    expect(await main(['--set', root, '--models', 'mistral', '--confirm-spend'], d)).toBe(0);
    expect(f.fn).toHaveBeenCalledTimes(3);
    expect(d.lines.join('\n')).toMatch(/mistral-small-2603: INCOMPLETE.*3 API errors in a row/);
  });

  it('refuses to spend without MISTRAL_API_KEY', async () => {
    const d = deps({ env: { ANTHROPIC_API_KEY: 'x' } });
    expect(await main(['--set', fixtureSet(), '--models', 'mistral', '--confirm-spend'], d)).toBe(1);
    expect(d.lines.join('\n')).toMatch(/MISTRAL_API_KEY is not set/);
  });

  it('climbs Small -> Large, builds no Claude client, compares with an earlier report, never leaks the key', async () => {
    const set = fixtureSet();
    const f = fakeFetch((m) => m === 'mistral-large-4-0');
    const earlierDir = mkdtempSync(join(tmpdir(), 'g-doc-earlier-'));
    const earlier = join(earlierDir, 'r.json');
    const all = { correct: 2, n: 2, rate: 1 };
    const one = { correct: 1, n: 1, rate: 1 };
    writeFileSync(
      earlier,
      JSON.stringify({
        results: [
          {
            model: 'claude-opus-5-5',
            verdict: 'PASS',
            incompleteWhy: [],
            all: { type: all, ttc: one, ice: one, date: all, number: all },
            checked: {},
            docs: [{}, {}],
            inputTokens: 0,
            outputTokens: 0,
            costUSD: 0.09,
            pagesSent: 3,
          },
        ],
      }),
    );
    const d = deps({ fetch: f.fetch });
    expect(await main(['--set', set, '--models', 'mistral', '--confirm-spend', '--compare', earlier], d)).toBe(0);
    const models = f.calls.map((c) => JSON.parse(c.init.body).model);
    expect(models).toEqual(['mistral-small-2603', 'mistral-small-2603', 'mistral-large-4-0', 'mistral-large-4-0']);
    expect(d.lines.join('\n')).toMatch(/Cheapest model that passes: mistral-large-4-0/);
    const files = readdirSync(d.outDir).sort();
    const md = readFileSync(join(d.outDir, files[1]!), 'utf8');
    const json = readFileSync(join(d.outDir, files[0]!), 'utf8');
    expect(md).toMatch(/## Side by side/);
    expect(md).toMatch(/\| claude-opus-5-5 \| earlier \| PASS \| \$0\.045 \|/);
    expect(md).toMatch(/\| mistral-small-2603 \| this run \| FAIL \|/);
    expect(md).toMatch(/\| mistral-large-4-0 \| this run \| PASS \|/);
    for (const secret of [KEY, 'Acme', '001825580000084', 'S__a__p1']) {
      expect(md).not.toContain(secret);
      expect(json).not.toContain(secret);
      expect(d.lines.join('\n')).not.toContain(secret);
    }
  });
});
