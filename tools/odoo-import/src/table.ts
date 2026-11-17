// Read an Odoo export file (CSV or XLSX) into a header row and data rows. Local files only.
import { readFile } from 'node:fs/promises';
import { extname } from 'node:path';
import ExcelJS from 'exceljs';
import type { Cell } from './values.js';

export interface Table {
  file: string;
  headers: string[];
  /** Data rows (header excluded), each as long as the header. rowNumbers[i] = line / row in the file. */
  rows: Cell[][];
  rowNumbers: number[];
}

/** RFC 4180 CSV. Delimiter guessed from the header line (',' ';' or tab). BOM removed. */
export function parseCsv(input: string): string[][] {
  const s = input.charCodeAt(0) === 0xfeff ? input.slice(1) : input;
  const firstLine = s.split(/\r?\n/, 1)[0] ?? '';
  const delim = guessDelimiter(firstLine);
  const out: string[][] = [];
  let row: string[] = [];
  let field = '';
  let inQuotes = false;
  let i = 0;
  while (i < s.length) {
    const ch = s[i] as string;
    if (inQuotes) {
      if (ch === '"') {
        if (s[i + 1] === '"') {
          field += '"';
          i += 2;
          continue;
        }
        inQuotes = false;
        i++;
        continue;
      }
      field += ch;
      i++;
      continue;
    }
    if (ch === '"' && field === '') {
      inQuotes = true;
      i++;
    } else if (ch === delim) {
      row.push(field);
      field = '';
      i++;
    } else if (ch === '\r' || ch === '\n') {
      row.push(field);
      out.push(row);
      row = [];
      field = '';
      i += ch === '\r' && s[i + 1] === '\n' ? 2 : 1;
    } else {
      field += ch;
      i++;
    }
  }
  if (inQuotes) throw new Error('csv_unclosed_quote');
  if (field !== '' || row.length > 0) {
    row.push(field);
    out.push(row);
  }
  return out;
}

function guessDelimiter(line: string): string {
  let best = ',';
  let bestCount = -1;
  for (const d of [',', ';', '\t']) {
    let n = 0;
    let q = false;
    for (const ch of line) {
      if (ch === '"') q = !q;
      else if (ch === d && !q) n++;
    }
    if (n > bestCount) {
      best = d;
      bestCount = n;
    }
  }
  return best;
}

function cellValue(v: ExcelJS.CellValue): Cell {
  if (v === null || v === undefined) return null;
  if (typeof v === 'string' || typeof v === 'number' || typeof v === 'boolean' || v instanceof Date) return v;
  if ('richText' in v) return v.richText.map((r) => r.text).join('');
  if ('hyperlink' in v) return v.text;
  if ('formula' in v || 'sharedFormula' in v) {
    const r = v.result;
    if (r === undefined || (typeof r === 'object' && !(r instanceof Date))) return null;
    return r;
  }
  return null; // error cells
}

function fromMatrix(file: string, matrix: Cell[][], numbers: number[]): Table {
  const headerIdx = matrix.findIndex((r) => r.some((c) => c !== null && String(c).trim() !== ''));
  if (headerIdx < 0) return { file, headers: [], rows: [], rowNumbers: [] };
  const headers = (matrix[headerIdx] ?? []).map((c) => (c === null ? '' : String(c).trim()));
  const rows: Cell[][] = [];
  const rowNumbers: number[] = [];
  for (let i = headerIdx + 1; i < matrix.length; i++) {
    const r = matrix[i] ?? [];
    const cells = headers.map((_, j) => {
      const c = r[j] ?? null;
      return typeof c === 'string' && c.trim() === '' ? null : c;
    });
    if (cells.every((c) => c === null)) continue;
    rows.push(cells);
    rowNumbers.push(numbers[i] ?? i + 1);
  }
  return { file, headers, rows, rowNumbers };
}

export function tableFromCsv(file: string, content: string): Table {
  const m = parseCsv(content);
  return fromMatrix(
    file,
    m,
    m.map((_, i) => i + 1),
  );
}

export async function readTable(file: string): Promise<Table> {
  const ext = extname(file).toLowerCase();
  if (ext === '.csv' || ext === '.txt') {
    return tableFromCsv(file, await readFile(file, 'utf8'));
  }
  if (ext === '.xlsx') {
    const wb = new ExcelJS.Workbook();
    await wb.xlsx.readFile(file);
    const ws = wb.worksheets[0];
    if (!ws) return { file, headers: [], rows: [], rowNumbers: [] };
    const matrix: Cell[][] = [];
    const numbers: number[] = [];
    const cols = ws.columnCount;
    for (let r = 1; r <= ws.rowCount; r++) {
      const row = ws.getRow(r);
      const cells: Cell[] = [];
      for (let c = 1; c <= cols; c++) cells.push(cellValue(row.getCell(c).value));
      matrix.push(cells);
      numbers.push(r);
    }
    return fromMatrix(file, matrix, numbers);
  }
  throw new Error(`unsupported_file_type: ${ext || '(none)'} (use .csv or .xlsx)`);
}
