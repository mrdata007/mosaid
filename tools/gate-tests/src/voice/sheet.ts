import { mkdirSync } from 'node:fs';
import { dirname } from 'node:path';
import ExcelJS from 'exceljs';
import { DRAFT_MARK, type Phrase } from './phrases.js';

/** Excel column letter for a 1-based column number. */
function colLetter(n: number): string {
  let s = '';
  let x = n;
  while (x > 0) {
    const m = (x - 1) % 26;
    s = String.fromCharCode(65 + m) + s;
    x = Math.floor((x - 1) / 26);
  }
  return s;
}

const FIRST_OWNER_COL = 4; // A id, B type, C expected answer, then owners

/**
 * Writes the scoring workbook. Every total and the Result are live Excel
 * formulas — no computed value is ever typed in (Ali's rule).
 * Owner cells: 1 = repeated back correctly, 0 = wrong. Blank = not done (counts as not passed).
 */
export async function buildSheet(owners: number, phrases: Phrase[], outPath: string): Promise<void> {
  if (!Number.isInteger(owners) || owners < 1) throw new Error(`owners must be a positive integer, got ${owners}`);
  if (phrases.length === 0) throw new Error('phrases must not be empty');

  const wb = new ExcelJS.Workbook();
  wb.creator = 'gate-tests voice-kit';
  wb.calcProperties.fullCalcOnLoad = true;

  // --- Scores ---
  const ws = wb.addWorksheet('Scores', { views: [{ state: 'frozen', xSplit: 3, ySplit: 1 }] });
  const firstOwner = colLetter(FIRST_OWNER_COL);
  const lastOwner = colLetter(FIRST_OWNER_COL + owners - 1);
  const totalCol = FIRST_OWNER_COL + owners;
  const firstRow = 2;
  const lastRow = firstRow + phrases.length - 1;

  const header = ['Phrase', 'Type', 'Expected answer'];
  for (let o = 1; o <= owners; o++) header.push(`Owner ${o}`);
  header.push('Total');
  ws.addRow(header).font = { bold: true };

  phrases.forEach((p, i) => {
    const r = firstRow + i;
    const row = ws.getRow(r);
    row.getCell(1).value = p.id;
    row.getCell(2).value = p.kind;
    row.getCell(3).value = p.expected_answer;
    for (let c = FIRST_OWNER_COL; c < totalCol; c++) {
      row.getCell(c).dataValidation = {
        type: 'list',
        allowBlank: true,
        formulae: ['"0,1"'],
        showErrorMessage: true,
        errorTitle: '0 ou 1',
        error: '1 = correct, 0 = faux',
      };
    }
    row.getCell(totalCol).value = { formula: `SUM(${firstOwner}${r}:${lastOwner}${r})` };
  });

  const totalRowNum = lastRow + 1;
  const totalRow = ws.getRow(totalRowNum);
  totalRow.getCell(1).value = 'Total per owner';
  totalRow.font = { bold: true };
  for (let c = FIRST_OWNER_COL; c < totalCol; c++) {
    const L = colLetter(c);
    totalRow.getCell(c).value = { formula: `SUM(${L}${firstRow}:${L}${lastRow})` };
  }

  const needed = owners * phrases.length;
  const resultRow = ws.getRow(totalRowNum + 2);
  resultRow.getCell(1).value = 'Result';
  resultRow.getCell(1).font = { bold: true };
  const resultCell = resultRow.getCell(2);
  resultCell.value = {
    formula: `IF(COUNTIF(${firstOwner}${firstRow}:${lastOwner}${lastRow},1)=${needed},"PASS","FAIL")`,
  };
  resultCell.font = { bold: true };
  resultCell.name = 'Result';
  ws.getRow(totalRowNum + 3).getCell(1).value =
    `PASS only if every owner gets all ${phrases.length} phrases right (spec §5.1). 1 = correct, 0 = wrong.`;

  ws.getColumn(1).width = 16;
  ws.getColumn(2).width = 10;
  ws.getColumn(3).width = 50;
  for (let c = FIRST_OWNER_COL; c <= totalCol; c++) ws.getColumn(c).width = 10;

  // --- Phrases ---
  const ps = wb.addWorksheet('Phrases');
  ps.addRow(['ID', 'Type', 'Français', 'Darija (draft)', 'Darija status', 'Expected answer']).font = { bold: true };
  for (const p of phrases) {
    ps.addRow([p.id, p.kind, p.french, p.darija_draft, DRAFT_MARK, p.expected_answer]);
  }
  ps.getColumn(3).width = 60;
  ps.getColumn(4).width = 60;
  ps.getColumn(4).alignment = { horizontal: 'right', readingOrder: 'rtl' };
  ps.getColumn(5).width = 42;
  ps.getColumn(5).font = { color: { argb: 'FFC00000' }, bold: true };
  ps.getColumn(6).width = 50;

  mkdirSync(dirname(outPath), { recursive: true });
  await wb.xlsx.writeFile(outPath);
}
