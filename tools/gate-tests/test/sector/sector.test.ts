import { mkdirSync, mkdtempSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import Anthropic from '@anthropic-ai/sdk';
import { describe, expect, it, vi } from 'vitest';
import { loadPacksFor } from '../../../../knowledge/src/load.js';
import { buildReadPrompt } from '../../../../knowledge/src/prompt.js';
import type { PdfTool } from '../../src/tender/pdf.js';
import { buildSchema, readDoc } from '../../src/sector/reader.js';
import { estimateUnit, usageCostUSD, worstCaseUSD } from '../../src/sector/cost.js';
import { main, type RunDeps } from '../../src/sector/run.js';
import { parseTruth } from '../../src/sector/truth.js';

const PACK = `sector: btp
version: "1"
doc_types:
  - code: avis_ao
    label_fr: Avis d'appel d'offres
    looks_like: "Un avis publié par un maître d'ouvrage"
    fields:
      - { key: reference, label_fr: Numéro, kind: text, required: true }
      - { key: deadline_date, label_fr: Date limite, kind: date, required: true }
      - { key: caution_provisoire, label_fr: Caution provisoire, kind: amount_centimes, required: false }
`;

/** Tiny knowledge root: an empty commun pack and a btp pack with one doc type (avis_ao). */
function knowledgeRoot(): string {
  const root = mkdtempSync(join(tmpdir(), 'sector-knowledge-'));
  mkdirSync(join(root, 'commun'));
  writeFileSync(join(root, 'commun', 'pack.yaml'), 'sector: commun\nversion: "1"\n');
  mkdirSync(join(root, 'btp'));
  writeFileSync(join(root, 'btp', 'pack.yaml'), PACK);
  return root;
}

const HEAD = 'file,doc_type,group,field_key,value';
const rows = (file: string, group: string, ref: string): string =>
  [`${file},avis_ao,${group},reference,${ref}`, `${file},avis_ao,${group},deadline_date,12/03/2026`, `${file},avis_ao,${group},caution_provisoire,"12 000,00"`].join('\n');

/** Set with printed docs p1, p2 and handwritten h1, each with its truth rows. */
function fixtureSet(extra = ''): string {
  const set = mkdtempSync(join(tmpdir(), 'sector-set-'));
  writeFileSync(join(set, 'truth.csv'), [HEAD, rows('p1.pdf', 'printed', 'AO 01/2026'), rows('p2.pdf', 'printed', 'AO 02/2026'), rows('h1.pdf', 'handwritten', 'AO 03/2026'), extra].filter(Boolean).join('\n') + '\n');
  return set;
}

const TRUTH_REF: Record<string, string> = { 'p1.pdf': 'AO 01/2026', 'p2.pdf': 'AO 02/2026', 'h1.pdf': 'AO 03/2026' };

/** The fake PDF tool puts the file name into the "JPEG", so the fake client knows which document it was given. */
const fakePdf = (unreadable: string[] = []): PdfTool => ({
  pageSizes: (p) => {
    if (unreadable.some((u) => p.endsWith(u))) throw new Error('corrupt file');
    return [{ width: 1000, height: 1000 }];
  },
  render: (p) => Buffer.from(p.split(/[\\/]/).pop()!),
});

interface Req {
  model: string;
  system: string;
  messages: { content: { type: string; text?: string; source?: { data: string }; cache_control?: unknown }[] }[];
}

/** `right(model, file)` decides whether the fake model reads that document correctly. */
function fakeClient(right: (model: string, file: string) => boolean) {
  const parse = vi.fn(async (req: Req): Promise<Record<string, unknown>> => {
    const img = req.messages[0]!.content.find((c) => c.type === 'image')!;
    const file = Buffer.from(img.source!.data, 'base64').toString();
    const ok = right(req.model, file);
    return {
      stop_reason: 'end_turn',
      parsed_output: { reference: ok ? TRUTH_REF[file]! : 'AO 99/2099', deadline_date: '12/03/2026', caution_provisoire: '12 000,00' },
      usage: { input_tokens: 10_000, output_tokens: 1_000 },
      content: [],
    };
  });
  return { client: { messages: { parse } } as unknown as Anthropic, parse };
}

function deps(over: Partial<RunDeps> = {}, unreadable: string[] = []): RunDeps & { lines: string[]; outDir: string } {
  const lines: string[] = [];
  const outDir = mkdtempSync(join(tmpdir(), 'sector-out-'));
  return {
    createClient: () => {
      throw new Error('client must not be created');
    },
    pdf: fakePdf(unreadable),
    env: { ANTHROPIC_API_KEY: 'test-key' },
    log: (s) => lines.push(s),
    error: (s) => lines.push(`ERR ${s}`),
    outDir,
    now: () => new Date('2026-11-18T10:00:00Z'),
    knowledgeRoot: knowledgeRoot(),
    ...over,
    lines,
  } as RunDeps & { lines: string[]; outDir: string };
}

const inputTokensOf = (t: string): number => Number(/claude-haiku-5-5: \d+ pages sent, ~([\d,]+) input/.exec(t)![1]!.replace(/,/g, ''));
const text = (d: { lines: string[] }): string => d.lines.join('\n');
const report = (outDir: string, ext: 'md' | 'json'): string => readFileSync(join(outDir, readdirSync(outDir).find((f) => f.endsWith(ext))!), 'utf8');

describe('truth.csv', () => {
  const dt = loadPacksFor(knowledgeRoot(), ['btp']).flatMap((p) => p.doc_types);
  it('groups rows per file and keeps values as printed', () => {
    const [a] = parseTruth(`${HEAD}\n${rows('a.pdf', 'printed', 'AO 1')}\n`, dt);
    expect(a).toMatchObject({ file: 'a.pdf', docType: 'avis_ao', group: 'printed', truth: { reference: 'AO 1', deadline_date: '12/03/2026', caution_provisoire: '12 000,00' } });
  });
  it('names file and row for an unknown doc type, field or group', () => {
    expect(() => parseTruth(`${HEAD}\na.pdf,facture_x,printed,reference,1\n`, dt)).toThrow(/row 2.*a\.pdf.*facture_x/);
    expect(() => parseTruth(`${HEAD}\na.pdf,avis_ao,printed,montant_inconnu,1\n`, dt)).toThrow(/row 2.*a\.pdf.*montant_inconnu/);
    expect(() => parseTruth(`${HEAD}\na.pdf,avis_ao,printed,reference,1\nb.pdf,avis_ao,scanned,reference,1\n`, dt)).toThrow(/row 3.*b\.pdf.*group/);
    expect(() => parseTruth('file,doc_type\n', dt)).toThrow(/missing column/);
  });
});

describe('reader', () => {
  const [pack] = loadPacksFor(knowledgeRoot(), ['btp']).slice(1);
  const dt = pack!.doc_types[0]!;
  it('builds the schema from the doc type fields', () => {
    const schema = buildSchema(dt);
    expect(Object.keys(schema.shape)).toEqual(dt.fields.map((f) => f.key));
    expect(schema.safeParse({ reference: 'x', deadline_date: null, caution_provisoire: null }).success).toBe(true);
    expect(schema.safeParse({ reference: 5, deadline_date: null, caution_provisoire: null }).success).toBe(false);
  });
  it('sends pages as images, the cacheable part with cache_control, and the pack system prompt', async () => {
    const { client, parse } = fakeClient(() => true);
    const prompt = buildReadPrompt(loadPacksFor(knowledgeRoot(), ['btp']), 'avis_ao', []);
    const r = await readDoc(client, 'claude-haiku-5-5', dt, prompt, [() => Buffer.from('p1.pdf'), () => Buffer.from('p1.pdf')]);
    expect(r).toMatchObject({ ok: true, inputTokens: 10_000 });
    const req = parse.mock.calls[0]![0] as unknown as Req & { tools?: unknown };
    expect(req.tools).toBeUndefined();
    expect(req.system).toBe(prompt.system);
    // pack text first (cached prefix), pages after it: pages never sit inside the cached prefix
    expect(req.messages[0]!.content.map((c) => c.type)).toEqual(['text', 'image', 'image']);
    expect(req.messages[0]!.content[0]).toMatchObject({ text: prompt.cacheable, cache_control: { type: 'ephemeral' } });
    expect(req.messages[0]!.content.slice(1).some((c) => c.cache_control !== undefined)).toBe(false);
  });
  it('never throws: refusal, API error and image error become failures', async () => {
    const prompt = buildReadPrompt(loadPacksFor(knowledgeRoot(), ['btp']), 'avis_ao', []);
    const page = [() => Buffer.from('p1.pdf')];
    const a = fakeClient(() => true);
    a.parse.mockResolvedValueOnce({ stop_reason: 'refusal', parsed_output: null, usage: { input_tokens: 5, output_tokens: 1 }, content: [] });
    expect(await readDoc(a.client, 'm', dt, prompt, page)).toMatchObject({ ok: false, reason: 'refusal', inputTokens: 5 });
    const b = fakeClient(() => true);
    b.parse.mockRejectedValueOnce(new Anthropic.APIConnectionError({ message: 'offline' }));
    expect(await readDoc(b.client, 'm', dt, prompt, page)).toMatchObject({ ok: false, reason: 'api_error' });
    const c = fakeClient(() => true);
    expect(
      await readDoc(c.client, 'm', dt, prompt, [
        () => {
          throw new Error('no python');
        },
      ]),
    ).toMatchObject({ ok: false, reason: 'image_error' });
    expect(c.parse).not.toHaveBeenCalled();
  });
});

describe('sector-test run', () => {
  it('no --confirm-spend: prints the estimate, creates no client, exit 0', async () => {
    const d = deps({ env: {} });
    expect(await main(['--sector', 'btp', '--set', fixtureSet()], d)).toBe(0);
    expect(text(d)).toMatch(/to read: 3, pages: 3/);
    expect(text(d)).toMatch(/Printed: 2, handwritten: 1/);
    // 3 pages x 1,296 image tokens + 3 x the real prompt (chars / 3)
    expect(text(d)).toMatch(/claude-haiku-5-5: 3 pages sent, ~[\d,]+ input \+ ~4,500 output tokens/);
    expect(inputTokensOf(text(d))).toBeGreaterThan(3 * 1296);
    expect(text(d)).toMatch(/No API call made/);
    expect(readdirSync(d.outDir)).toEqual([]);
  });

  it('empty set folder: says "No files yet", exit 0', async () => {
    const d = deps({ env: {} });
    expect(await main(['--sector', 'btp', '--set', mkdtempSync(join(tmpdir(), 'sector-empty-'))], d)).toBe(0);
    expect(text(d)).toMatch(/No files yet/);
  });

  it('truth names a field the pack does not declare: exit 1 before any client, names file and field', async () => {
    const d = deps();
    const set = fixtureSet('weird.pdf,avis_ao,printed,champ_inconnu,1');
    expect(await main(['--sector', 'btp', '--set', set, '--confirm-spend'], d)).toBe(1);
    expect(text(d)).toMatch(/weird\.pdf.*champ_inconnu|champ_inconnu.*weird\.pdf/);
    expect(text(d)).not.toMatch(/client must not be created/);
    expect(readdirSync(d.outDir)).toEqual([]);
  });

  it('rejects an unknown sector, model and bad flags', async () => {
    expect(await main(['--set', fixtureSet()], deps())).toBe(1);
    expect(await main(['--sector', 'zzz', '--set', fixtureSet()], deps())).toBe(1);
    expect(await main(['--sector', 'btp', '--set', fixtureSet(), '--models', 'gpt-9'], deps())).toBe(1);
    expect(await main(['--sector', 'btp', '--set', fixtureSet(), '--max-usd', '-1'], deps())).toBe(1);
  });

  it('refuses to spend without a key', async () => {
    const d = deps({ env: {} });
    expect(await main(['--sector', 'btp', '--set', fixtureSet(), '--confirm-spend'], d)).toBe(1);
    expect(text(d)).toMatch(/ANTHROPIC_API_KEY is not set/);
  });

  it('a file the PDF tool cannot open is INCOMPLETE, others still run', async () => {
    const { client, parse } = fakeClient(() => true);
    const d = deps({ createClient: () => client }, ['p2.pdf']);
    expect(await main(['--sector', 'btp', '--set', fixtureSet(), '--confirm-spend', '--models', 'claude-haiku-5-5'], d)).toBe(1);
    expect(parse).toHaveBeenCalledTimes(2);
    expect(report(d.outDir, 'md')).toMatch(/- printed: INCOMPLETE.*cannot_open/);
  });

  it('budget cap stops before a call whose worst case passes --max-usd', async () => {
    const { client, parse } = fakeClient(() => true);
    const d = deps({ createClient: () => client });
    expect(await main(['--sector', 'btp', '--set', fixtureSet(), '--confirm-spend', '--models', 'claude-opus-5-5', '--max-usd', '0.05'], d)).toBe(1);
    expect(parse).not.toHaveBeenCalled();
    expect(text(d)).toMatch(/INCOMPLETE.*budget/);
  });

  it('verdict PASS when all docs meet the marks, exit 0', async () => {
    const { client, parse } = fakeClient(() => true);
    const d = deps({ createClient: () => client });
    expect(await main(['--sector', 'btp', '--set', fixtureSet(), '--confirm-spend'], d)).toBe(0);
    expect(parse).toHaveBeenCalledTimes(3);
    expect(report(d.outDir, 'md')).toMatch(/- printed: PASS\n- handwritten: PASS/);
  });

  it('verdict FAIL when a document misses the marks, exit 1', async () => {
    const { client } = fakeClient((_m, f) => f !== 'p1.pdf');
    const d = deps({ createClient: () => client });
    expect(await main(['--sector', 'btp', '--set', fixtureSet(), '--confirm-spend', '--models', 'claude-haiku-5-5'], d)).toBe(1);
    expect(report(d.outDir, 'md')).toMatch(/- printed: FAIL/);
  });

  it('INCOMPLETE when --limit is used, even if everything read is right', async () => {
    const { client } = fakeClient(() => true);
    const d = deps({ createClient: () => client });
    expect(await main(['--sector', 'btp', '--set', fixtureSet(), '--confirm-spend', '--limit', '2'], d)).toBe(1);
    expect(report(d.outDir, 'md')).toMatch(/- printed: INCOMPLETE.*--limit 2/);
  });

  it('a doc type with no truth rows is listed as "non testé" and does not make a group INCOMPLETE', async () => {
    const root = knowledgeRoot();
    writeFileSync(join(root, 'btp', 'pack.yaml'), PACK + PACK.split('doc_types:\n')[1]!.replace(/avis_ao/, 'cps'));
    const { client } = fakeClient(() => true);
    const d = deps({ createClient: () => client, knowledgeRoot: root });
    expect(await main(['--sector', 'btp', '--set', fixtureSet(), '--confirm-spend'], d)).toBe(0);
    const md = report(d.outDir, 'md');
    expect(md).toMatch(/- printed: PASS/);
    expect(md).toMatch(/Non testé \(no truth rows\): cps/);
  });

  it('a group planned but never tested (budget cut) is INCOMPLETE, not NONE', async () => {
    const { client } = fakeClient(() => true);
    const d = deps({ createClient: () => client });
    expect(await main(['--sector', 'btp', '--set', fixtureSet(), '--confirm-spend', '--max-usd', '0.0001'], d)).toBe(1);
    expect(report(d.outDir, 'md')).toMatch(/- handwritten: INCOMPLETE/);
  });

  it('counts cache writes and reads in cost: spend, per-document cost and totals', async () => {
    const { client, parse } = fakeClient(() => true);
    parse.mockImplementation(async (req: Req) => {
      const file = Buffer.from(req.messages[0]!.content.find((c) => c.type === 'image')!.source!.data, 'base64').toString();
      return {
        stop_reason: 'end_turn',
        parsed_output: { reference: TRUTH_REF[file]!, deadline_date: '12/03/2026', caution_provisoire: '12 000,00' },
        usage: { input_tokens: 100, cache_creation_input_tokens: 50_000, cache_read_input_tokens: 0, output_tokens: 1_000 },
        content: [],
      };
    });
    const d = deps({ createClient: () => client });
    expect(await main(['--sector', 'btp', '--set', fixtureSet(), '--confirm-spend', '--models', 'claude-haiku-5-5'], d)).toBe(0);
    // per call: (100 x 0.1 + 50,000 x 0.1 x 1.25 + 1,000 x 0.5) / 1e6 = $0.00676, three calls = $0.020
    expect(text(d)).toMatch(/Total cost: \$0\.020/);
    expect(report(d.outDir, 'md')).toMatch(/\| #1 \| printed \| 50100 \| 1000 \| \$0\.007 \|/);
  });

  it('a bigger pack raises the estimate (prompt measured from the real text)', async () => {
    const big = knowledgeRoot();
    const glossary = Array.from({ length: 200 }, (_, i) => `  - { term: terme${i}, meaning: "une définition assez longue pour compter dans le prompt numéro ${i}" }`).join('\n');
    writeFileSync(join(big, 'btp', 'pack.yaml'), PACK.replace('doc_types:', `glossary:\n${glossary}\ndoc_types:`));
    const small = deps({ env: {} });
    const large = deps({ env: {}, knowledgeRoot: big });
    const set = fixtureSet();
    await main(['--sector', 'btp', '--set', set], small);
    await main(['--sector', 'btp', '--set', set], large);
    expect(inputTokensOf(text(large))).toBeGreaterThan(inputTokensOf(text(small)) + 3 * 1000);
  });

  it('printed and handwritten get separate verdicts; exit code follows printed only', async () => {
    const { client, parse } = fakeClient((_m, f) => f !== 'h1.pdf');
    const d = deps({ createClient: () => client });
    expect(await main(['--sector', 'btp', '--set', fixtureSet(), '--confirm-spend'], d)).toBe(0);
    expect(report(d.outDir, 'md')).toMatch(/- printed: PASS\n- handwritten: FAIL/);
    // the handwritten failure does not push the ladder up: one call per document, Haiku only
    expect(parse.mock.calls.map((c) => (c[0] as Req).model)).toEqual(Array(3).fill('claude-haiku-5-5'));
  });

  it('stops at the first model that passes per doc type, and the report holds no document content', async () => {
    const { client, parse } = fakeClient((m) => m === 'claude-sonnet-5-5');
    const d = deps({ createClient: () => client });
    expect(await main(['--sector', 'btp', '--set', fixtureSet(), '--confirm-spend'], d)).toBe(0);
    const models = parse.mock.calls.map((c) => (c[0] as Req).model);
    expect(models).toEqual([...Array(3).fill('claude-haiku-5-5'), ...Array(3).fill('claude-sonnet-5-5')]);
    expect(readdirSync(d.outDir).sort()).toEqual(['sector-test-btp-2026-11-18T10-00-00-000Z.json', 'sector-test-btp-2026-11-18T10-00-00-000Z.md']);
    for (const ext of ['md', 'json'] as const) {
      const body = report(d.outDir, ext);
      for (const secret of ['p1.pdf', 'h1.pdf', 'AO 01/2026', 'AO 99/2099', '12 000,00', '12/03/2026']) expect(body).not.toContain(secret);
    }
  });
});

describe('sector cost', () => {
  it('prices cache writes at 1.25x and reads at 0.1x input', () => {
    // 50,000 tokens stays under Haiku's 100k long-prompt tier: $0.1 per million
    expect(usageCostUSD('claude-haiku-5-5', { input: 0, cacheWrite: 50_000, cacheRead: 0, output: 0 })).toBeCloseTo(0.00625, 8);
    expect(usageCostUSD('claude-haiku-5-5', { input: 0, cacheWrite: 0, cacheRead: 50_000, output: 0 })).toBeCloseTo(0.0005, 8);
    expect(usageCostUSD('claude-haiku-5-5', { input: 50_000, cacheWrite: 0, cacheRead: 0, output: 50_000 })).toBeCloseTo(0.03, 8);
    // total input over 100k switches the whole call to the long tier
    expect(usageCostUSD('claude-haiku-5-5', { input: 0, cacheWrite: 1_000_000, cacheRead: 0, output: 0 })).toBeCloseTo(0.625, 6);
  });
  it('worst case assumes the whole prompt is a cache write plus the full output cap', () => {
    const e = estimateUnit([{ width: 1000, height: 1000 }], 3000);
    const plain = usageCostUSD('claude-sonnet-5-5', { input: e.inputTokens, cacheWrite: 0, cacheRead: 0, output: 8000 });
    expect(worstCaseUSD('claude-sonnet-5-5', e)).toBeGreaterThan(plain);
    expect(worstCaseUSD('claude-sonnet-5-5', e)).toBeCloseTo((e.inputTokens * 2 * 1.25 + 8000 * 10) / 1e6, 8);
  });
});

describe('truth.csv: delimiter, column count, values checked before paying', () => {
  const dt = loadPacksFor(knowledgeRoot(), ['btp']).flatMap((p) => p.doc_types);
  it('reads a French-Excel ";" file (unquoted "12 000,00" kept whole)', () => {
    const csv = 'file;doc_type;group;field_key;value\na.pdf;avis_ao;printed;caution_provisoire;12 000,00\na.pdf;avis_ao;printed;reference;AO 1\n';
    const [a] = parseTruth(csv, dt);
    expect(a!.truth).toEqual({ caution_provisoire: '12 000,00', reference: 'AO 1' });
  });
  it('a row with the wrong column count names the row and says to quote', () => {
    const csv = `${HEAD}\na.pdf,avis_ao,printed,reference,AO 1\na.pdf,avis_ao,printed,caution_provisoire,1 234,56\n`;
    expect(() => parseTruth(csv, dt)).toThrow(/row 3.*quote|quote.*row 3/is);
  });
  it('estimate step: a truth value that does not read under its kind exits 1, naming file, row, field and kind', async () => {
    const d = deps({ env: {} });
    const set = fixtureSet('bad.pdf,avis_ao,printed,caution_provisoire,beaucoup');
    expect(await main(['--sector', 'btp', '--set', set], d)).toBe(1);
    const t = text(d);
    expect(t).toMatch(/bad\.pdf/);
    expect(t).toMatch(/row 11/);
    expect(t).toMatch(/caution_provisoire/);
    expect(t).toMatch(/amount_centimes|montant/);
    expect(t).not.toMatch(/No API call made/);
  });
  it('estimate step: an ambiguous amount ("1.234") is refused too', async () => {
    const d = deps({ env: {} });
    expect(await main(['--sector', 'btp', '--set', fixtureSet('bad.pdf,avis_ao,printed,caution_provisoire,1.234')], d)).toBe(1);
  });
});

describe('report: pack version and incomplete doc types', () => {
  it('md and json print the pack version string', async () => {
    const { client } = fakeClient(() => true);
    const d = deps({ createClient: () => client });
    expect(await main(['--sector', 'btp', '--set', fixtureSet(), '--confirm-spend', '--models', 'claude-haiku-5-5'], d)).toBe(0);
    expect(report(d.outDir, 'md')).toMatch(/commun@1\+btp@1/);
    expect(JSON.parse(report(d.outDir, 'json')).packVersion).toBe('commun@1+btp@1');
  });
  it('a doc type with a document not read never shows "Meets marks: yes"', async () => {
    const { client } = fakeClient(() => true);
    const d = deps({ createClient: () => client }, ['p2.pdf']);
    await main(['--sector', 'btp', '--set', fixtureSet(), '--confirm-spend', '--models', 'claude-haiku-5-5'], d);
    const row = report(d.outDir, 'md').split('\n').find((l) => l.startsWith('| avis_ao | claude-haiku-5-5 | 2 |'))!;
    expect(row).toBeDefined();
    expect(row).not.toMatch(/\| yes \|$/);
    expect(row).toMatch(/\| incomplete \|$/);
  });
});
