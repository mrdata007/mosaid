import { mkdirSync, mkdtempSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import Anthropic from '@anthropic-ai/sdk';
import { describe, expect, it, vi } from 'vitest';
import { PROMPT, readDoc } from '../../src/doc/reader.js';
import { main, type RunDeps } from '../../src/doc/run.js';

const HEADER = 'file,pages,type,supplier,doc_number,date,supplier_ICE,total_HT,TVA,total_TTC,notes,checked_by_ali';

function png(width: number, height: number): Buffer {
  const h = Buffer.alloc(33);
  Buffer.from('89504e470d0a1a0a', 'hex').copy(h, 0);
  h.writeUInt32BE(13, 8);
  h.write('IHDR', 12, 'ascii');
  h.writeUInt32BE(width, 16);
  h.writeUInt32BE(height, 20);
  return h;
}

/** A tiny set: 2 documents (row 2: 2 pages, checked; row 3: 1 page) + an originals/ folder that must stay unread. */
function fixtureSet(): string {
  const root = mkdtempSync(join(tmpdir(), 'g-doc-'));
  mkdirSync(join(root, 'pages'));
  mkdirSync(join(root, 'originals'));
  writeFileSync(join(root, 'originals', 'SECRET.txt'), 'never read');
  writeFileSync(join(root, 'pages', 'S__a__p1.png'), png(1000, 1000));
  writeFileSync(join(root, 'pages', 'S__a__p2.png'), png(1000, 1000));
  writeFileSync(join(root, 'pages', 'S__b__p1.png'), png(1000, 1000));
  writeFileSync(
    join(root, 'labels.csv'),
    `${HEADER}\nS/a.pdf,2,facture,Acme,F1,2025-01-02,001825580000084,,,1200.00,,x\nS/b.pdf,1,BL,Acme,B7,2025-01-03,,,,,,\n`,
  );
  return root;
}

const GOOD: Record<number, unknown> = {
  2: { doc_type: 'facture', supplier_name: 'Acme', supplier_ice: '001825580000084', doc_number: 'F1', date: '2025-01-02', total_ttc: 1200 },
  3: { doc_type: 'BL', supplier_name: 'Acme', supplier_ice: null, doc_number: 'B7', date: '2025-01-03', total_ttc: null },
};

/** Fake client: answers by number of images (2 images = row 2, 1 image = row 3). `good` decides per model. */
function fakeClient(good: (model: string) => boolean) {
  const parse = vi.fn(async (req: { model: string; messages: { content: { type: string }[] }[] }) => {
    const images = req.messages[0]!.content.filter((c) => c.type === 'image').length;
    const answer = images === 2 ? GOOD[2] : GOOD[3];
    return {
      stop_reason: 'end_turn',
      parsed_output: good(req.model) ? answer : { ...(answer as object), doc_type: 'other' },
      usage: { input_tokens: 10_000, output_tokens: 1_000 },
      content: [],
    };
  });
  return { client: { messages: { parse } } as unknown as Anthropic, parse };
}

function deps(over: Partial<RunDeps> = {}): RunDeps & { lines: string[]; outDir: string } {
  const lines: string[] = [];
  const outDir = mkdtempSync(join(tmpdir(), 'g-doc-out-'));
  return {
    createClient: () => {
      throw new Error('client must not be created');
    },
    loadImage: () => Buffer.from([0xff, 0xd8, 0xff, 0xd9]),
    env: { ANTHROPIC_API_KEY: 'test-key' },
    log: (s) => lines.push(s),
    error: (s) => lines.push(`ERR ${s}`),
    outDir,
    now: () => new Date('2026-11-18T10:00:00Z'),
    ...over,
    lines,
  } as RunDeps & { lines: string[]; outDir: string };
}

describe('readDoc', () => {
  it('sends every page as an image plus the prompt, no tools, and returns the answer', async () => {
    const { client, parse } = fakeClient(() => true);
    const load = vi.fn(() => Buffer.from([1, 2, 3]));
    const r = await readDoc(client, 'claude-haiku-5-5', [
      { path: 'p1', width: 10, height: 20 },
      { path: 'p2', width: 10, height: 20 },
    ], load);
    expect(r).toMatchObject({ ok: true, inputTokens: 10_000, outputTokens: 1_000, answer: { doc_type: 'facture', total_ttc: 1200 } });
    expect(load).toHaveBeenCalledWith('p1', 10, 20);
    const req = parse.mock.calls[0]![0] as unknown as Record<string, unknown> & { messages: { content: { type: string; text?: string }[] }[] };
    expect(req.tools).toBeUndefined();
    expect(req.model).toBe('claude-haiku-5-5');
    expect(req.messages[0]!.content.map((c) => c.type)).toEqual(['image', 'image', 'text']);
    expect(req.messages[0]!.content[2]!.text).toBe(PROMPT);
  });

  it('turns refusal, empty output, API errors and image errors into failures', async () => {
    const page = [{ path: 'p', width: 1, height: 1 }];
    const load = () => Buffer.from([1]);
    const refuse = fakeClient(() => true);
    refuse.parse.mockResolvedValueOnce({ stop_reason: 'refusal', parsed_output: null, usage: { input_tokens: 5, output_tokens: 1 }, content: [] });
    expect(await readDoc(refuse.client, 'm', page, load)).toMatchObject({ ok: false, reason: 'refusal', inputTokens: 5 });

    const empty = fakeClient(() => true);
    empty.parse.mockResolvedValueOnce({ stop_reason: 'max_tokens', parsed_output: null, usage: { input_tokens: 5, output_tokens: 8000 }, content: [] });
    expect(await readDoc(empty.client, 'm', page, load)).toMatchObject({ ok: false, reason: 'parse_failed' });

    const down = fakeClient(() => true);
    down.parse.mockRejectedValueOnce(new Anthropic.APIConnectionError({ message: 'offline' }));
    expect(await readDoc(down.client, 'm', page, load)).toMatchObject({ ok: false, reason: 'api_error' });

    const bad = fakeClient(() => true);
    expect(
      await readDoc(bad.client, 'm', page, () => {
        throw new Error('no python');
      }),
    ).toMatchObject({ ok: false, reason: 'image_error', detail: 'no python' });
    expect(bad.parse).not.toHaveBeenCalled();
  });
});

describe('g-doc run', () => {
  it('estimate mode: prints per-model estimate and never creates a client', async () => {
    const d = deps({ env: {} });
    expect(await main(['--set', fixtureSet()], d)).toBe(0);
    const text = d.lines.join('\n');
    expect(text).toMatch(/Documents: 2, pages: 3, checked by Ali: 1/);
    // 3 pages x 1296 visual tokens + 2 docs x 1000 prompt tokens
    expect(text).toMatch(/claude-haiku-5-5: 3 pages, ~5,888 input \+ ~3,000 output tokens/);
    expect(text).toMatch(/claude-opus-5-5/);
    expect(text).toMatch(/No API call made/);
    expect(readdirSync(d.outDir)).toEqual([]);
  });

  it('reads the set from MOSAID_DOC_SET', async () => {
    const set = fixtureSet();
    const d = deps({ env: { MOSAID_DOC_SET: set } });
    expect(await main([], d)).toBe(0);
    expect(d.lines[0]).toContain(set);
  });

  it('refuses to spend without ANTHROPIC_API_KEY', async () => {
    const d = deps({ env: {} });
    expect(await main(['--set', fixtureSet(), '--confirm-spend'], d)).toBe(1);
    expect(d.lines.join('\n')).toMatch(/ANTHROPIC_API_KEY is not set/);
  });

  it('climbs the ladder and stops at the first model that passes; report has no document content', async () => {
    const { client, parse } = fakeClient((m) => m === 'claude-sonnet-5-5');
    const d = deps({ createClient: () => client });
    expect(await main(['--set', fixtureSet(), '--confirm-spend'], d)).toBe(0);
    const models = parse.mock.calls.map((c) => (c[0] as { model: string }).model);
    expect(models).toEqual(['claude-haiku-5-5', 'claude-haiku-5-5', 'claude-sonnet-5-5', 'claude-sonnet-5-5']);
    expect(d.lines.join('\n')).toMatch(/Cheapest model that passes: claude-sonnet-5-5/);
    const files = readdirSync(d.outDir).sort();
    expect(files).toEqual(['g-doc-report-2026-11-18T10-00-00-000Z.json', 'g-doc-report-2026-11-18T10-00-00-000Z.md']);
    const md = readFileSync(join(d.outDir, files[1]!), 'utf8');
    const json = readFileSync(join(d.outDir, files[0]!), 'utf8');
    expect(md).toMatch(/claude-haiku-5-5: FAIL/);
    expect(md).toMatch(/claude-sonnet-5-5: PASS/);
    expect(md).toMatch(/rows checked by Ali only \(1 rows\)/);
    for (const secret of ['Acme', '001825580000084', 'S/a.pdf', 'S__a__p1', 'F1', '1200']) {
      expect(md).not.toContain(secret);
      expect(json).not.toContain(secret);
    }
  });

  it('stops before a call whose worst case would pass --max-usd', async () => {
    const { client, parse } = fakeClient(() => false);
    const d = deps({ createClient: () => client });
    // Opus worst case per call here ~ (3592*4 + 8000*20)/1e6 = $0.174; cap $0.2 allows one call only.
    expect(await main(['--set', fixtureSet(), '--confirm-spend', '--models', 'claude-opus-5-5', '--max-usd', '0.2'], d)).toBe(0);
    expect(parse).toHaveBeenCalledTimes(1);
    expect(d.lines.join('\n')).toMatch(/INCOMPLETE.*budget/);
  });

  it('caps pages per call and rejects bad flags', async () => {
    const { client, parse } = fakeClient(() => true);
    const d = deps({ createClient: () => client });
    expect(await main(['--set', fixtureSet(), '--confirm-spend', '--max-pages', '1', '--models', 'claude-haiku-5-5'], d)).toBe(0);
    for (const c of parse.mock.calls) {
      expect((c[0] as { messages: { content: { type: string }[] }[] }).messages[0]!.content.filter((x) => x.type === 'image')).toHaveLength(1);
    }
    expect(d.lines.join('\n')).toMatch(/capped at 1: row 2 \(2 pages\)/);
    expect(await main(['--set', fixtureSet(), '--models', 'gpt-9'], deps())).toBe(1);
    expect(await main(['--set', fixtureSet(), '--max-usd', '-1'], deps())).toBe(1);
  });
});
