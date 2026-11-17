import { mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import ExcelJS from 'exceljs';
import { beforeAll, describe, expect, it } from 'vitest';
import { buildManifest, writeManifest } from '../../src/voice/manifest.js';
import { DRAFT_MARK, PHRASES } from '../../src/voice/phrases.js';
import { buildSheet } from '../../src/voice/sheet.js';

function tmpDir(): string {
  return mkdtempSync(join(tmpdir(), 'gate-tests-voice-'));
}

describe('PHRASES', () => {
  it('has 10 amounts A01–A10 and 5 alerts L01–L05', () => {
    const amounts = PHRASES.filter((p) => p.kind === 'amount').map((p) => p.id);
    const alerts = PHRASES.filter((p) => p.kind === 'alert').map((p) => p.id);
    expect(amounts).toEqual(['A01', 'A02', 'A03', 'A04', 'A05', 'A06', 'A07', 'A08', 'A09', 'A10']);
    expect(alerts).toEqual(['L01', 'L02', 'L03', 'L04', 'L05']);
  });

  it('states every amount in MAD and includes one with centimes', () => {
    for (const p of PHRASES.filter((x) => x.kind === 'amount')) {
      expect(p.expected_answer).toMatch(/MAD$/);
    }
    expect(PHRASES.some((p) => p.kind === 'amount' && /,\d{2} MAD$/.test(p.expected_answer))).toBe(true);
  });

  it('has non-empty French, Darija draft and expected answer for each phrase', () => {
    for (const p of PHRASES) {
      expect(p.french.trim()).not.toBe('');
      expect(p.darija_draft.trim()).not.toBe('');
      expect(p.expected_answer.trim()).not.toBe('');
    }
  });
});

describe('buildSheet', () => {
  const owners = 5;
  let wb: ExcelJS.Workbook;

  beforeAll(async () => {
    const out = join(tmpDir(), 'sheet.xlsx');
    await buildSheet(owners, PHRASES, out);
    wb = new ExcelJS.Workbook();
    await wb.xlsx.readFile(out);
  });

  function scores(): ExcelJS.Worksheet {
    const ws = wb.getWorksheet('Scores');
    if (!ws) throw new Error('missing Scores sheet');
    return ws;
  }

  it('has 15 phrase rows with 5 empty owner input columns', () => {
    const ws = scores();
    const header = ws.getRow(1);
    for (let o = 1; o <= owners; o++) {
      expect(header.getCell(3 + o).value).toBe(`Owner ${o}`);
    }
    for (let i = 0; i < 15; i++) {
      const row = ws.getRow(2 + i);
      expect(row.getCell(1).value).toBe(PHRASES[i]?.id);
      for (let o = 1; o <= owners; o++) {
        const v = row.getCell(3 + o).value;
        expect(v === null || v === undefined).toBe(true);
      }
    }
  });

  it('gives each phrase row a SUM formula total', () => {
    const ws = scores();
    for (let i = 0; i < 15; i++) {
      const r = 2 + i;
      const cell = ws.getRow(r).getCell(3 + owners + 1);
      expect(cell.formula).toBe(`SUM(D${r}:H${r})`);
    }
  });

  it('gives each owner a SUM formula total row', () => {
    const ws = scores();
    const totalRow = ws.getRow(17);
    expect(totalRow.getCell(1).value).toBe('Total per owner');
    ['D', 'E', 'F', 'G', 'H'].forEach((c, idx) => {
      expect(totalRow.getCell(4 + idx).formula).toBe(`SUM(${c}2:${c}16)`);
    });
  });

  it('has a Result cell (labelled and named) with the all-correct PASS/FAIL formula', () => {
    const ws = scores();
    let found: ExcelJS.Cell | undefined;
    ws.eachRow((row) => {
      row.eachCell((cell) => {
        if (cell.value === 'Result') found = row.getCell(Number(cell.col) + 1);
      });
    });
    if (!found) throw new Error('no cell labelled Result');
    expect(found.formula).toBe('IF(COUNTIF(D2:H16,1)=75,"PASS","FAIL")');
    const col = found.address.replace(/\d+$/, '');
    const row = found.address.replace(/^[A-Z]+/, '');
    expect(wb.definedNames.getRanges('Result').ranges).toEqual([`Scores!$${col}$${row}`]);
  });

  it('lists all 15 phrases on the Phrases sheet, each marked as a draft', () => {
    const ws = wb.getWorksheet('Phrases');
    if (!ws) throw new Error('missing Phrases sheet');
    const lines: string[] = [];
    ws.eachRow((row) => lines.push(JSON.stringify(row.values)));
    for (const p of PHRASES) {
      const line = lines.find((t) => t.includes(`"${p.id}"`));
      expect(line, p.id).toBeDefined();
      expect(line).toContain(DRAFT_MARK);
      expect(line).toContain(JSON.stringify(p.darija_draft));
    }
    expect(DRAFT_MARK).toBe('DRAFT — check with a native Darija speaker');
  });

  it('rejects zero owners', async () => {
    await expect(buildSheet(0, PHRASES, join(tmpDir(), 'x.xlsx'))).rejects.toThrow();
  });
});

describe('manifest', () => {
  it('lists every phrase for each engine', () => {
    const rows = buildManifest(PHRASES, ['tts-test', 'human']);
    expect(rows).toHaveLength(30);
    expect(rows[0]).toEqual({ phrase_id: 'A01', engine: 'tts-test', file: 'tts-test/A01.mp3' });
    expect(rows.filter((r) => r.engine === 'human')).toHaveLength(15);
  });

  it('rejects an engine name that is neither tts-<name> nor human', () => {
    expect(() => buildManifest(PHRASES, ['google'])).toThrow();
  });

  it('writes a CSV with the header phrase_id,engine,file', () => {
    const file = join(tmpDir(), 'manifest.csv');
    writeManifest(buildManifest(PHRASES, ['human']), file);
    const lines = readFileSync(file, 'utf8').trim().split(/\r?\n/);
    expect(lines[0]).toBe('phrase_id,engine,file');
    expect(lines[1]).toBe('A01,human,human/A01.mp3');
    expect(lines).toHaveLength(16);
  });
});
