import { readFileSync } from 'node:fs';
import { parse } from 'csv-parse/sync';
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
}

/**
 * Parse truth.csv text. Columns: file,doc_type,group,field_key,value (one row per field).
 * Any unknown doc type, field key or group, or a file given two doc types / groups, throws an error that
 * names the file name and the spreadsheet row (header is row 1). Nothing is sent anywhere before this passes.
 */
export function parseTruth(text: string, docTypes: DocType[], source = 'truth.csv'): TruthDoc[] {
  const header = (text.replace(/^\uFEFF/, '').split(/\r?\n/, 1)[0] ?? '').split(',').map((c) => c.trim());
  const missing = TRUTH_COLUMNS.filter((c) => !header.includes(c));
  if (missing.length > 0) throw new Error(`${source}: missing column(s) ${missing.join(', ')}`);
  const rows = parse(text, { columns: true, bom: true, skip_empty_lines: true, trim: true, relax_column_count: true }) as Record<string, string | undefined>[];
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
      d = { file, docType: code, group: group as Group, truth: {} };
      docs.set(file, d);
    } else if (d.docType !== code || d.group !== group) {
      throw new Error(`${where} (${file}): doc_type and group must be the same on every row of a file`);
    }
    if (key in d.truth) throw new Error(`${where} (${file}): field_key "${key}" appears twice`);
    d.truth[key] = r.value ?? '';
  });
  return [...docs.values()];
}

export function readTruth(path: string, docTypes: DocType[]): TruthDoc[] {
  return parseTruth(readFileSync(path, 'utf8'), docTypes, path);
}
