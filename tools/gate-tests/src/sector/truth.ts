import { readFileSync } from 'node:fs';
import { parse } from 'csv-parse/sync';
import { normalizeValue } from '../../../../knowledge/src/normalize.js';
import type { DocType } from '../../../../knowledge/src/schema.js';

export const TRUTH_COLUMNS = ['file', 'doc_type', 'group', 'field_key', 'value'] as const;
export const GROUPS = ['printed', 'handwritten'] as const;
export type Group = (typeof GROUPS)[number];

/** One document with its truth: values as printed on the document, keyed by field key. */
export interface TruthDoc {
  file: string;
  docType: string;
  group: Group;
  truth: Record<string, string>;
  /** Spreadsheet row of each field's value (header is row 1), for error messages. */
  rows: Record<string, number>;
  /** truth.csv path or name, for error messages. */
  source: string;
}

/**
 * Parse truth.csv text. Columns: file,doc_type,group,field_key,value (one row per field). The delimiter is "," or ";"
 * (French Excel), read from the header line. A row with the wrong number of columns throws (an unquoted
 * "1 234,56" in a comma file would otherwise be cut silently).
 * Any unknown doc type, field key or group, or a file given two doc types / groups, throws an error that
 * names the file name and the spreadsheet row (header is row 1). Nothing is sent anywhere before this passes.
 */
export function parseTruth(text: string, docTypes: DocType[], source = 'truth.csv'): TruthDoc[] {
  const headLine = text.replace(/^\uFEFF/, '').split(/\r?\n/, 1)[0] ?? '';
  const delimiter = headLine.split(';').length > headLine.split(',').length ? ';' : ',';
  const header = headLine.split(delimiter).map((c) => c.trim());
  const missing = TRUTH_COLUMNS.filter((c) => !header.includes(c));
  if (missing.length > 0) throw new Error(`${source}: missing column(s) ${missing.join(', ')} (columns are separated by "," or ";")`);
  let rows: Record<string, string | undefined>[];
  try {
    rows = parse(text, { columns: true, bom: true, skip_empty_lines: true, trim: true, delimiter }) as Record<string, string | undefined>[];
  } catch (e) {
    const err = e as { code?: string; lines?: number; message?: string };
    if (err.code === 'CSV_RECORD_INCONSISTENT_COLUMNS' || err.code === 'CSV_RECORD_INCONSISTENT_FIELDS_LENGTH') {
      throw new Error(
        `${source}: row ${err.lines ?? '?'}: wrong number of columns (expected ${header.length}, separated by "${delimiter}"). ` +
          `Put a value that contains "${delimiter}" in double quotes, e.g. "1 234,56".`,
      );
    }
    throw new Error(`${source}: cannot read the CSV (${err.code ?? 'error'})`);
  }
  const byCode = new Map(docTypes.map((d) => [d.code, d]));
  const docs = new Map<string, TruthDoc>();
  rows.forEach((r, i) => {
    const n = i + 2;
    const where = `${source}: row ${n}`;
    const file = r.file ?? '';
    if (file === '') throw new Error(`${where}: empty "file"`);
    const code = r.doc_type ?? '';
    const dt = byCode.get(code);
    if (dt === undefined) throw new Error(`${where} (${file}): unknown doc_type "${code}". Known: ${[...byCode.keys()].join(', ')}`);
    const group = r.group ?? '';
    if (!(GROUPS as readonly string[]).includes(group)) throw new Error(`${where} (${file}): group must be printed or handwritten, got "${group}"`);
    const key = r.field_key ?? '';
    if (!dt.fields.some((f) => f.key === key)) throw new Error(`${where} (${file}): field_key "${key}" is not declared for doc type ${code}`);
    let d = docs.get(file);
    if (d === undefined) {
      d = { file, docType: code, group: group as Group, truth: {}, rows: {}, source };
      docs.set(file, d);
    } else if (d.docType !== code || d.group !== group) {
      throw new Error(`${where} (${file}): doc_type and group must be the same on every row of a file`);
    }
    if (key in d.truth) throw new Error(`${where} (${file}): field_key "${key}" appears twice`);
    d.truth[key] = r.value ?? '';
    d.rows[key] = n;
  });
  return [...docs.values()];
}

const KIND_HINT: Record<string, string> = {
  amount_centimes: 'an amount in dirhams as printed, e.g. 1 234 567,89 (not 1.234 or 1,234.56: ambiguous)',
  percent_bp: 'a percent as printed, e.g. 7 % or 7,5 %',
  number: 'a number, e.g. 240 or 0,5',
  date: 'a date, e.g. 12/03/2026 or 12 mars 2026',
  list: 'items separated by ;',
  text: 'some text',
};

/**
 * Every non-empty truth value must read under its field's kind, else the run stops before any money is spent.
 * The error names file, row, field and kind (not the value).
 */
export function checkTruthValues(docs: TruthDoc[], docTypes: DocType[]): void {
  const byCode = new Map(docTypes.map((d) => [d.code, d]));
  for (const d of docs) {
    const dt = byCode.get(d.docType)!;
    for (const [key, value] of Object.entries(d.truth)) {
      if (value.trim() === '') continue;
      const f = dt.fields.find((x) => x.key === key)!;
      if (normalizeValue(f.kind, value) === null) {
        throw new Error(`${d.source}: row ${d.rows[key]} (${d.file}): field ${key} (kind ${f.kind}) does not read as ${KIND_HINT[f.kind] ?? f.kind}. Fix the value in truth.csv. Nothing was sent.`);
      }
    }
  }
}

export function readTruth(path: string, docTypes: DocType[]): TruthDoc[] {
  return parseTruth(readFileSync(path, 'utf8'), docTypes, path);
}
