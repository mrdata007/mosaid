import { readFileSync } from 'node:fs';
import { parse } from 'csv-parse/sync';
import type { CatalogItem, MaterialLine, PhotoTruth } from './types.js';

type Row = Record<string, string | undefined>;

function readRows(csvPath: string, required: readonly string[]): Row[] {
  const text = readFileSync(csvPath, 'utf8');
  const rows = parse(text, {
    columns: true,
    bom: true,
    skip_empty_lines: true,
    trim: true,
  }) as Row[];
  const header = text.replace(/^\uFEFF/, '').split(/\r?\n/, 1)[0] ?? '';
  const columns = header.split(',').map((c) => c.trim());
  const missing = required.filter((c) => !columns.includes(c));
  if (missing.length > 0) {
    throw new Error(`${csvPath}: missing column(s) ${missing.join(', ')}`);
  }
  return rows;
}

/** Row number as seen in a spreadsheet: header is row 1, first data row is row 2. */
function field(row: Row, name: string, rowNumber: number, csvPath: string): string {
  const value = row[name];
  if (value === undefined || value === '') {
    throw new Error(`${csvPath}: row ${rowNumber}: empty "${name}"`);
  }
  return value;
}

/** Load the material catalog. Columns: code,name_fr,unit. */
export function loadCatalog(csvPath: string): CatalogItem[] {
  return readRows(csvPath, ['code', 'name_fr', 'unit']).map((row, i) => {
    const n = i + 2;
    return {
      code: field(row, 'code', n, csvPath),
      name_fr: field(row, 'name_fr', n, csvPath),
      unit: field(row, 'unit', n, csvPath),
    };
  });
}

/**
 * Load ground truth. Columns: photo,item_code,quantity,unit. Rows are grouped by photo, in first-seen order.
 * Throws if one photo lists the same item_code in two different units (the score could not be fair).
 */
export function loadTruth(csvPath: string): PhotoTruth[] {
  const byPhoto = new Map<string, MaterialLine[]>();
  readRows(csvPath, ['photo', 'item_code', 'quantity', 'unit']).forEach((row, i) => {
    const n = i + 2;
    const photo = field(row, 'photo', n, csvPath);
    const rawQty = field(row, 'quantity', n, csvPath);
    const quantity = Number(rawQty);
    if (!Number.isFinite(quantity) || quantity < 0) {
      throw new Error(`${csvPath}: row ${n}: quantity "${rawQty}" is not a non-negative number`);
    }
    const line: MaterialLine = {
      item_code: field(row, 'item_code', n, csvPath),
      quantity,
      unit: field(row, 'unit', n, csvPath),
    };
    const lines = byPhoto.get(photo);
    const clash = lines?.find((l) => l.item_code === line.item_code && l.unit !== line.unit);
    if (clash) {
      throw new Error(
        `${csvPath}: row ${n}: photo ${photo} lists item "${line.item_code}" in two units ("${clash.unit}" and "${line.unit}")`,
      );
    }
    if (lines) lines.push(line);
    else byPhoto.set(photo, [line]);
  });
  return [...byPhoto].map(([photo, lines]) => ({ photo, lines }));
}
