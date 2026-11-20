import { mkdirSync, mkdtempSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type Anthropic from '@anthropic-ai/sdk';
import { describe, expect, it, vi } from 'vitest';
import { escalationReasons, iceValid, typeFromTitle, type Signals } from '../../src/doc/cascade.js';
import { CASCADE_PROMPT, readDoc } from '../../src/doc/reader.js';
import { main, type RunDeps } from '../../src/doc/run.js';
import type { DocAnswer } from '../../src/doc/score.js';

const HEADER = 'file,pages,type,supplier,doc_number,date,supplier_ICE,total_HT,TVA,total_TTC,notes,checked_by_ali';
const ICE_OK = '001561191000066'; // python-stdnum doctest: valid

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
  const root = mkdtempSync(join(tmpdir(), 'g-doc-c-'));
  mkdirSync(join(root, 'pages'));
  writeFileSync(join(root, 'pages', 'S__a__p1.png'), png(1000, 1000));
  writeFileSync(join(root, 'pages', 'S__a__p2.png'), png(1000, 1000));
  writeFileSync(join(root, 'pages', 'S__b__p1.png'), png(1000, 1000));
  writeFileSync(
    join(root, 'labels.csv'),
    `${HEADER}\nS/a.pdf,2,facture,Acme,F1,2025-01-02,${ICE_OK},,,1200.00,,x\nS/b.pdf,1,BL,Acme,B7,2025-01-03,,,,,,x\n`,
  );
  return root;
}

const sure: Signals = { confidence: 'high', title_printed: 'FACTURE', total_ht: 1000, tva: 200 };
const inv: DocAnswer = { doc_type: 'facture', doc_number: 'F1', date: '2025-01-02', supplier_ice: ICE_OK, total_ttc: 1200 };

describe('escalation rule', () => {
  it('checks the ICE like python-stdnum (15 digits, mod 97 = 0)', () => {
    expect(iceValid('001561191000066')).toBe(true);
    expect(iceValid('00 21 36 09 30 00 040')).toBe(true);
    expect(iceValid('001561191000065')).toBe(false);
    expect(iceValid('12345')).toBe(false);
    expect(iceValid('00156119100006A')).toBe(false);
  });

  it('maps printed titles to types, accents and case ignored', () => {
    expect(typeFromTitle('FACTURE N° 12')).toBe('facture');
    expect(typeFromTitle('Facture proforma')).toBe('facture');
    expect(typeFromTitle('AVOIR')).toBe('facture');
    expect(typeFromTitle('Bon de Livraison')).toBe('BL');
    expect(typeFromTitle('BON DE COMMANDE')).toBe('BC');
    expect(typeFromTitle('Ordre de virement')).toBe('règlement');
    expect(typeFromTitle('Reçu')).toBe('reçu');
    expect(typeFromTitle('DEVIS')).toBe('devis');
    expect(typeFromTitle('Relevé d’identité bancaire')).toBe('RIB');
    expect(typeFromTitle('Attestation')).toBeNull();
    expect(typeFromTitle(null)).toBeNull();
  });

  it('keeps a sure, consistent answer and flags each kind of doubt', () => {
    expect(escalationReasons(inv, sure)).toEqual([]);
    expect(escalationReasons(inv, { ...sure, confidence: 'medium' })).toEqual(['low_confidence']);
    expect(escalationReasons({ ...inv, doc_type: 'other' }, { ...sure, title_printed: null })).toEqual(['type_other']);
    expect(escalationReasons({ ...inv, doc_type: 'devis' }, sure)).toEqual(['type_vs_title']);
    expect(escalationReasons({ ...inv, doc_number: null, date: null }, sure)).toEqual(['missing_number', 'missing_date']);
    expect(escalationReasons({ ...inv, total_ttc: null }, sure)).toEqual(['missing_total']);
    expect(escalationReasons(inv, { ...sure, tva: 180 })).toEqual(['vat_mismatch']);
    expect(escalationReasons(inv, { ...sure, tva: 200.04 })).toEqual([]);
    expect(escalationReasons({ ...inv, supplier_ice: '001561191000065' }, sure)).toEqual(['ice_invalid']);
    // A BL without a total is normal; no title is no signal; HT/TVA missing is no signal.
    const bl: DocAnswer = { doc_type: 'BL', doc_number: 'B7', date: '2025-01-03', supplier_ice: null, total_ttc: null };
    expect(escalationReasons(bl, { confidence: 'high', title_printed: null, total_ht: null, tva: null })).toEqual([]);
  });
});

/** Fake Claude: answers by model and number of images. Sonnet is sure on row 2 (2 images), unsure on row 3. */
function fakeClient(sonnetInputTokens = 4_000) {
  const parse = vi.fn(async (req: { model: string; messages: { content: { type: string; text?: string }[] }[] }) => {
    const n = req.messages[0]!.content.filter((c) => c.type === 'image').length;
    const opus = req.model === 'claude-opus-5-5';
    const answer =
      n === 2
        ? { ...inv, supplier_name: 'Acme', title_printed: 'FACTURE', total_ht: 1000, tva: 200, confidence: 'high' }
        : {
            doc_type: opus ? 'BL' : 'other',
            supplier_name: 'Acme',
            supplier_ice: null,
            doc_number: 'B7',
            date: '2025-01-03',
            total_ttc: null,
            title_printed: null,
            total_ht: null,
            tva: null,
            confidence: opus ? 'high' : 'low',
          };
    const input = opus ? 4_000 : sonnetInputTokens;
    return { stop_reason: 'end_turn', parsed_output: answer, usage: { input_tokens: input, output_tokens: 500 }, content: [] };
  });
  return { client: { messages: { parse } } as unknown as Anthropic, parse };
}

function deps(client: Anthropic): RunDeps & { lines: string[]; outDir: string } {
  const lines: string[] = [];
  return {
    createClient: () => client,
    loadImage: () => Buffer.from([0xff, 0xd8, 0xff, 0xd9]),
    env: { ANTHROPIC_API_KEY: 'test-key' },
    log: (s) => lines.push(s),
    error: (s) => lines.push(`ERR ${s}`),
    outDir: mkdtempSync(join(tmpdir(), 'g-doc-c-out-')),
    now: () => new Date('2026-11-19T10:00:00Z'),
    lines,
  } as RunDeps & { lines: string[]; outDir: string };
}

describe('cascade reader and run', () => {
  it('cascade mode asks for the signals and returns them', async () => {
    const { client, parse } = fakeClient();
    const r = await readDoc(client, 'claude-sonnet-5-5', [{ path: 'p', width: 1, height: 1 }, { path: 'q', width: 1, height: 1 }], () => Buffer.from([1]), 'cascade');
    expect(r).toMatchObject({ ok: true, signals: { confidence: 'high', title_printed: 'FACTURE', total_ht: 1000, tva: 200 } });
    const req = parse.mock.calls[0]![0] as unknown as { messages: { content: { type: string; text?: string }[] }[] };
    expect(req.messages[0]!.content.at(-1)!.text).toBe(CASCADE_PROMPT);
  });

  it('Sonnet reads all, Opus only the flagged row; report compares and holds no content', async () => {
    const { client, parse } = fakeClient();
    const d = deps(client);
    expect(await main(['--set', fixtureSet(), '--cascade', '--confirm-spend', '--max-usd', '3'], d)).toBe(0);
    const calls = parse.mock.calls.map((c) => (c[0] as { model: string }).model);
    expect(calls).toEqual(['claude-sonnet-5-5', 'claude-sonnet-5-5', 'claude-opus-5-5']);
    const text = d.lines.join('\n');
    expect(text).toMatch(/1\/2 documents go to claude-opus-5-5 \(low_confidence 1, type_other 1\)/);
    expect(text).toMatch(/Cheapest model that passes: sonnet -> opus/);
    // 2 Sonnet calls (4000 in + 500 out = $0.013 each) + 1 Opus call ($0.026): counted once each.
    expect(text).toContain('Total cost: $0.052');
    const files = readdirSync(d.outDir).sort();
    const md = readFileSync(join(d.outDir, files[1]!), 'utf8');
    const json = readFileSync(join(d.outDir, files[0]!), 'utf8');
    expect(md).toMatch(/## sonnet -> opus: PASS/);
    expect(md).toMatch(/## claude-sonnet-5-5 \(step 1 alone\): FAIL/);
    expect(md).toMatch(/Escalated rows: 3 \(low_confidence\+type_other\)/);
    for (const secret of ['Acme', ICE_OK, 'S/a.pdf', 'S__a__p1', 'FACTURE']) {
      expect(md).not.toContain(secret);
      expect(json).not.toContain(secret);
    }
  });

  it('does not start the Opus step when its estimate passes the cap', async () => {
    // Sonnet bills 30k in + 500 out = $0.065 per call: both calls fit $0.16 (worst case checked before each),
    // then $0.13 spent + Opus estimate for row 3 (~$0.039) passes $0.16.
    const { client, parse } = fakeClient(30_000);
    const d = deps(client);
    expect(await main(['--set', fixtureSet(), '--cascade', '--confirm-spend', '--max-usd', '0.16'], d)).toBe(0);
    expect(parse.mock.calls.map((c) => (c[0] as { model: string }).model)).toEqual(['claude-sonnet-5-5', 'claude-sonnet-5-5']);
    expect(d.lines.join('\n')).toMatch(/step 2 not run: estimate/);
  });

  it('rejects --cascade with --models and prints a two-step estimate', async () => {
    const { client, parse } = fakeClient();
    expect(await main(['--set', fixtureSet(), '--cascade', '--models', 'claude-opus-5-5'], deps(client))).toBe(1);
    const d = deps(client);
    expect(await main(['--set', fixtureSet(), '--cascade'], d)).toBe(0);
    expect(d.lines.join('\n')).toMatch(/--cascade: step 1 claude-sonnet-5-5 on all documents about/);
    expect(parse).not.toHaveBeenCalled();
  });
});
