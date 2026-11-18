import { mkdirSync, mkdtempSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import Anthropic from '@anthropic-ai/sdk';
import { describe, expect, it, vi } from 'vitest';
import { discoverTenders, kindOf, labelsTemplate, LABEL_COLUMNS, parseLabels } from '../../src/tender/labels.js';
import type { PdfTool } from '../../src/tender/pdf.js';
import { PROMPTS, readKind } from '../../src/tender/reader.js';
import { main, type RunDeps } from '../../src/tender/run.js';
import { normTime, sameLines, samePapers, scoreTender, summarize } from '../../src/tender/score.js';

const HEADER = LABEL_COLUMNS.join(',');
const ROW = 'T-001,2026-03-12,10h30,"12 000,00",1500000,A3 classe 4,none,2026-03-12,1,60,declaration_honneur;attestation_fiscale,1|m3|120;2|U|4,x';

/** Invented set: tender "T-001" with RC (2 pages), CPS (3 pages), BPU (1 page); empty files, a stray file, a second tender with no label. */
function fixtureSet(withLabels = true): string {
  const root = mkdtempSync(join(tmpdir(), 'g-tender-'));
  mkdirSync(join(root, 'T-001'));
  for (const f of ['RC.pdf', 'CPS.pdf', 'BPU.pdf', 'notes.pdf']) writeFileSync(join(root, 'T-001', f), '');
  mkdirSync(join(root, 'T-002'));
  writeFileSync(join(root, 'T-002', 'RC.pdf'), '');
  if (withLabels) writeFileSync(join(root, 'labels.csv'), `${HEADER}\n${ROW}\n`);
  return root;
}

const PAGES: Record<string, number> = { 'RC.pdf': 2, 'CPS.pdf': 3, 'BPU.pdf': 1 };
const fakePdf: PdfTool = {
  pageSizes: (p) => Array.from({ length: PAGES[p.split(/[\\/]/).pop()!] ?? 1 }, () => ({ width: 1000, height: 1000 })),
  render: () => Buffer.from([0xff, 0xd8, 0xff, 0xd9]),
};

const GOOD = {
  RC: {
    deadline_date: '2026-03-12',
    deadline_time: '10:30',
    caution_provisoire: 12000,
    estimation: 1500000,
    qualification: 'A3, classe 4',
    visite: 'none',
    ouverture_date: '2026-03-12',
    papers: ['attestation_fiscale', 'declaration_honneur'],
  },
  CPS: { penalty_per_mille: 1, payment_days: 60 },
  BPU: { price_lines: [{ no: '2', unit: 'u', quantity: 4 }, { no: '1', unit: 'M3', quantity: 120 }] },
};

function kindOfRequest(req: { messages: { content: { type: string; text?: string }[] }[] }): 'RC' | 'CPS' | 'BPU' {
  const text = req.messages[0]!.content.find((c) => c.type === 'text')!.text!;
  return (['RC', 'CPS', 'BPU'] as const).find((k) => PROMPTS[k] === text)!;
}

function fakeClient(good: (model: string) => boolean) {
  const parse = vi.fn(async (req: { model: string; messages: { content: { type: string; text?: string }[] }[] }): Promise<Record<string, unknown>> => {
    const k = kindOfRequest(req);
    const answer = GOOD[k];
    return {
      stop_reason: 'end_turn',
      parsed_output: good(req.model) ? answer : k === 'CPS' ? { ...answer, payment_days: 90 } : answer,
      usage: { input_tokens: 10_000, output_tokens: 1_000 },
      content: [],
    };
  });
  return { client: { messages: { parse } } as unknown as Anthropic, parse };
}

function deps(over: Partial<RunDeps> = {}): RunDeps & { lines: string[]; outDir: string } {
  const lines: string[] = [];
  const outDir = mkdtempSync(join(tmpdir(), 'g-tender-out-'));
  return {
    createClient: () => {
      throw new Error('client must not be created');
    },
    pdf: fakePdf,
    env: { ANTHROPIC_API_KEY: 'test-key' },
    log: (s) => lines.push(s),
    error: (s) => lines.push(`ERR ${s}`),
    outDir,
    now: () => new Date('2026-11-18T10:00:00Z'),
    ...over,
    lines,
  } as RunDeps & { lines: string[]; outDir: string };
}

describe('labels', () => {
  it('parses a full row and keeps blanks as null', () => {
    const [l] = parseLabels(`${HEADER}\n${ROW}\n`);
    expect(l).toMatchObject({ tender: 'T-001', caution: 12000, estimation: 1500000, visite: 'none', penalty: 1, payment_days: 60, checkedByAli: true });
    expect(l!.price_lines).toEqual([{ no: '1', unit: 'm3', quantity: 120 }, { no: '2', unit: 'U', quantity: 4 }]);
    const [b] = parseLabels(labelsTemplate(['X']));
    expect(b).toMatchObject({ tender: 'X', caution: null, papers: null, price_lines: null, checkedByAli: false });
  });
  it('rejects a missing column and a bad number', () => {
    expect(() => parseLabels('tender\nA\n')).toThrow(/missing column/);
    expect(() => parseLabels(`${HEADER}\nA,,,abc,,,,,,,,,\n`)).toThrow(/bad number/);
  });
  it('finds RC / CPS / BPU by file name', () => {
    expect(kindOf('RC.pdf')).toBe('RC');
    expect(kindOf('12_CPS-lot1.PDF')).toBe('CPS');
    expect(kindOf('bpu.png')).toBe('BPU');
    expect(kindOf('CRCS.pdf')).toBeNull();
    expect(kindOf('notes.pdf')).toBeNull();
  });
  it('discovers tenders and reports stray files', () => {
    const { tenders, problems } = discoverTenders(fixtureSet());
    expect(tenders.map((t) => [t.name, t.files.map((f) => f.kind)])).toEqual([['T-001', ['BPU', 'CPS', 'RC']], ['T-002', ['RC']]]);
    expect(problems.join()).toMatch(/notes\.pdf/);
  });
});

describe('scoring helpers', () => {
  it('normalises times, papers and price lines', () => {
    expect(normTime('10h30')).toBe('10:30');
    expect(normTime('9 h')).toBe('09:00');
    expect(normTime('25:00')).toBeNull();
    expect(samePapers(['b', 'A'], ['a', 'b'])).toBe(true);
    expect(samePapers(['a'], ['a', 'b'])).toBe(false);
    expect(sameLines([{ no: '1', unit: 'M3', quantity: 2 }], [{ no: '1', unit: 'm3', quantity: 2 }])).toBe(true);
    expect(sameLines([{ no: '1', unit: 'm3', quantity: 3 }], [{ no: '1', unit: 'm3', quantity: 2 }])).toBe(false);
  });
  it('scores right, wrong, unread and missing files differently', () => {
    const [l] = parseLabels(`${HEADER}\n${ROW}\n`);
    const ok = scoreTender(l!, GOOD);
    expect(Object.values(ok).every((v) => v === true)).toBe(true);
    const bad = scoreTender(l!, { RC: GOOD.RC, CPS: { penalty_per_mille: 2, payment_days: 60 }, BPU: 'unread' });
    expect(bad.penalty).toBe(false);
    expect(bad.payment_days).toBe(true);
    expect(bad.price_lines).toBeNull();
    const failed = scoreTender(l!, { RC: null });
    expect(failed.caution).toBe(false);
    expect(failed.penalty).toBeNull();
    const [blank] = parseLabels(labelsTemplate(['X']));
    expect(Object.values(scoreTender(blank!, GOOD)).every((v) => v === null)).toBe(true);
    expect(summarize([ok, bad]).penalty).toEqual({ correct: 1, n: 2, rate: 0.5 });
  });
});

describe('readKind', () => {
  it('sends every page as an image plus the kind prompt, no tools', async () => {
    const { client, parse } = fakeClient(() => true);
    const r = await readKind(client, 'claude-haiku-5-5', 'CPS', [() => Buffer.from([1]), () => Buffer.from([2])]);
    expect(r).toMatchObject({ ok: true, inputTokens: 10_000, answer: { payment_days: 60 } });
    const req = parse.mock.calls[0]![0] as unknown as Record<string, unknown> & { messages: { content: { type: string }[] }[] };
    expect(req.tools).toBeUndefined();
    expect(req.messages[0]!.content.map((c) => c.type)).toEqual(['image', 'image', 'text']);
  });
  it('turns refusal, empty output, API and image errors into failures', async () => {
    const page = [() => Buffer.from([1])];
    const a = fakeClient(() => true);
    a.parse.mockResolvedValueOnce({ stop_reason: 'refusal', parsed_output: null, usage: { input_tokens: 5, output_tokens: 1 }, content: [] });
    expect(await readKind(a.client, 'm', 'RC', page)).toMatchObject({ ok: false, reason: 'refusal', inputTokens: 5 });
    const b = fakeClient(() => true);
    b.parse.mockResolvedValueOnce({ stop_reason: 'max_tokens', parsed_output: null, usage: { input_tokens: 5, output_tokens: 8000 }, content: [] });
    expect(await readKind(b.client, 'm', 'RC', page)).toMatchObject({ ok: false, reason: 'parse_failed' });
    const c = fakeClient(() => true);
    c.parse.mockRejectedValueOnce(new Anthropic.APIConnectionError({ message: 'offline' }));
    expect(await readKind(c.client, 'm', 'RC', page)).toMatchObject({ ok: false, reason: 'api_error' });
    const d = fakeClient(() => true);
    const r = await readKind(d.client, 'm', 'RC', [
      () => {
        throw new Error('no python');
      },
    ]);
    expect(r).toMatchObject({ ok: false, reason: 'image_error', detail: 'no python' });
    expect(d.parse).not.toHaveBeenCalled();
  });
});

describe('g-tender run', () => {
  it('missing or empty folder: says "No files yet", exit 0, no client', async () => {
    const d1 = deps();
    expect(await main(['--set', join(tmpdir(), 'does-not-exist-g-tender')], d1)).toBe(0);
    expect(d1.lines.join('\n')).toMatch(/No files yet/);
    const d2 = deps();
    expect(await main(['--set', mkdtempSync(join(tmpdir(), 'g-tender-empty-'))], d2)).toBe(0);
    expect(d2.lines.join('\n')).toMatch(/No files yet.*empty/);
    const d3 = deps();
    expect(await main(['--set', mkdtempSync(join(tmpdir(), 'g-tender-empty-')), '--confirm-spend'], d3)).toBe(0);
  });

  it('estimate mode: prints per-model estimate, excludes unlabelled tenders, never creates a client', async () => {
    const d = deps({ env: {} });
    expect(await main(['--set', fixtureSet()], d)).toBe(0);
    const text = d.lines.join('\n');
    expect(text).toMatch(/Tenders to read: 1, files: 3, pages in files: 6, labelled: 1, checked by Ali: 1/);
    // 6 pages x 1296 tokens + 3 x 1000 prompt
    expect(text).toMatch(/claude-haiku-5-5: 6 pages sent, ~10,776 input \+ ~4,500 output tokens/);
    expect(text).toMatch(/no row in labels\.csv/);
    expect(text).toMatch(/No API call made/);
    expect(readdirSync(d.outDir)).toEqual([]);
  });

  it('reads the set from MOSAID_TENDER_SET', async () => {
    const set = fixtureSet();
    const d = deps({ env: { MOSAID_TENDER_SET: set } });
    expect(await main([], d)).toBe(0);
    expect(d.lines[0]).toContain(set);
  });

  it('--make-labels writes a template once and never overwrites', async () => {
    const set = fixtureSet(false);
    const d = deps();
    expect(await main(['--set', set, '--make-labels'], d)).toBe(0);
    const text = readFileSync(join(set, 'labels.csv'), 'utf8');
    expect(text.split('\n')[0]).toBe(HEADER);
    expect(text).toContain('T-001,,,,,,,,,,,,');
    expect(await main(['--set', set, '--make-labels'], deps())).toBe(1);
  });

  it('refuses to spend without a key or without labels', async () => {
    const d = deps({ env: {} });
    expect(await main(['--set', fixtureSet(), '--confirm-spend'], d)).toBe(1);
    expect(d.lines.join('\n')).toMatch(/ANTHROPIC_API_KEY is not set/);
    const e = deps();
    expect(await main(['--set', fixtureSet(false), '--confirm-spend'], e)).toBe(1);
    expect(e.lines.join('\n')).toMatch(/labels\.csv is missing/);
  });

  it('climbs the ladder, stops at the first model that passes; report has no tender content', async () => {
    const { client, parse } = fakeClient((m) => m === 'claude-sonnet-5-5');
    const d = deps({ createClient: () => client });
    expect(await main(['--set', fixtureSet(), '--confirm-spend'], d)).toBe(0);
    const models = parse.mock.calls.map((c) => (c[0] as { model: string }).model);
    expect(models).toEqual([...Array(3).fill('claude-haiku-5-5'), ...Array(3).fill('claude-sonnet-5-5')]);
    expect(d.lines.join('\n')).toMatch(/Cheapest model that passes: claude-sonnet-5-5/);
    const files = readdirSync(d.outDir).sort();
    expect(files).toEqual(['g-tender-report-2026-11-18T10-00-00-000Z.json', 'g-tender-report-2026-11-18T10-00-00-000Z.md']);
    const md = readFileSync(join(d.outDir, files[1]!), 'utf8');
    const json = readFileSync(join(d.outDir, files[0]!), 'utf8');
    expect(md).toMatch(/claude-haiku-5-5: FAIL/);
    expect(md).toMatch(/claude-sonnet-5-5: PASS/);
    for (const secret of ['T-001', 'T-002', '12000', '1500000', 'A3', 'declaration_honneur', 'RC.pdf']) {
      expect(md).not.toContain(secret);
      expect(json).not.toContain(secret);
    }
  });

  it('stops before a tender whose worst case would pass --max-usd', async () => {
    const { client, parse } = fakeClient(() => false);
    const d = deps({ createClient: () => client });
    expect(await main(['--set', fixtureSet(), '--confirm-spend', '--models', 'claude-opus-5-5', '--max-usd', '0.2'], d)).toBe(0);
    expect(parse).not.toHaveBeenCalled();
    expect(d.lines.join('\n')).toMatch(/INCOMPLETE.*budget/);
  });

  it('caps pages per call, says so, and rejects bad flags', async () => {
    const { client, parse } = fakeClient(() => true);
    const d = deps({ createClient: () => client });
    expect(await main(['--set', fixtureSet(), '--confirm-spend', '--max-pages', '1', '--models', 'claude-haiku-5-5'], d)).toBe(0);
    for (const c of parse.mock.calls) {
      expect((c[0] as { messages: { content: { type: string }[] }[] }).messages[0]!.content.filter((x) => x.type === 'image')).toHaveLength(1);
    }
    expect(d.lines.join('\n')).toMatch(/capped at 1 .*CPS \(3 pages\).*RC \(2 pages\)/);
    expect(await main(['--set', fixtureSet(), '--models', 'gpt-9'], deps())).toBe(1);
    expect(await main(['--set', fixtureSet(), '--max-usd', '-1'], deps())).toBe(1);
  });
});
