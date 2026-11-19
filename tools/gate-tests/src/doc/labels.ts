import { closeSync, openSync, readdirSync, readFileSync, readSync } from 'node:fs';
import { join } from 'node:path';
import { parse } from 'csv-parse/sync';

/**
 * The redacted document set. Only `pages/` and `labels.csv` are ever opened.
 * `originals/` (unredacted) and `redaction_log.csv` are never touched by this tool.
 */
export const DEFAULT_DOC_SET = 'C:\\dev\\erp-data\\training\\real_moroccan_docs';

export const DOC_TYPES = ['BC', 'BL', 'facture', 'devis', 'règlement', 'reçu', 'RIB', 'other'] as const;
export type DocType = (typeof DOC_TYPES)[number];

/** One labelled document (one row of labels.csv). Truth fields are null when the label is empty. */
export interface DocLabel {
  /** Spreadsheet row number (header = 1). Used as the document id in reports: no names leave the set. */
  row: number;
  file: string;
  pages: number;
  type: string;
  docNumber: string | null;
  date: string | null;
  supplierICE: string | null;
  totalTTC: number | null;
  checkedByAli: boolean;
}

export interface PageInfo {
  name: string;
  width: number;
  height: number;
}

export interface DocWithPages {
  label: DocLabel;
  /** Pages in page order. */
  pages: PageInfo[];
}

const REQUIRED = ['file', 'pages', 'type', 'doc_number', 'date', 'supplier_ICE', 'total_TTC', 'checked_by_ali'];

const empty = (v: string | undefined): string | null => (v === undefined || v.trim() === '' ? null : v.trim());

/** "x", "yes", "oui", "1", "ok", "true" (any case) count as checked. Empty means not checked. */
export function isChecked(v: string | undefined): boolean {
  return /^(x|yes|oui|o|y|1|ok|true|vrai)$/i.test((v ?? '').trim());
}

/** Parse labels.csv text. Throws on a missing column or a bad page count. */
export function parseLabels(text: string, source = 'labels.csv'): DocLabel[] {
  const rows = parse(text, { columns: true, bom: true, skip_empty_lines: true, trim: true }) as Record<
    string,
    string | undefined
  >[];
  const header = text.replace(/^\uFEFF/, '').split(/\r?\n/, 1)[0] ?? '';
  const columns = header.split(',').map((c) => c.trim());
  const missing = REQUIRED.filter((c) => !columns.includes(c));
  if (missing.length > 0) throw new Error(`${source}: missing column(s) ${missing.join(', ')}`);
  return rows.map((r, i) => {
    const row = i + 2;
    const pages = Number(r.pages);
    if (!Number.isInteger(pages) || pages < 1) throw new Error(`${source}: row ${row}: bad "pages" value`);
    const file = empty(r.file);
    if (file === null) throw new Error(`${source}: row ${row}: empty "file"`);
    const ttc = empty(r.total_TTC);
    const total = ttc === null ? null : Number(ttc);
    if (total !== null && !Number.isFinite(total)) throw new Error(`${source}: row ${row}: bad "total_TTC"`);
    return {
      row,
      file,
      pages,
      type: empty(r.type) ?? '',
      docNumber: empty(r.doc_number),
      date: empty(r.date),
      supplierICE: empty(r.supplier_ICE),
      totalTTC: total,
      checkedByAli: isChecked(r.checked_by_ali),
    };
  });
}

/** ASCII slug as used for page names: accents dropped, every run of other characters -> "_". */
export function slug(s: string): string {
  return s
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^A-Za-z0-9]+/g, '_')
    .replace(/^_+|_+$/g, '');
}

/** Page-name stem for a label file: "<folder>__<file without extension>". */
export function stemOf(file: string): string {
  const parts = file.split(/[\\/]/);
  const base = (parts.pop() ?? '').replace(/\.[^.]+$/, '');
  return [...parts.map(slug), slug(base)].join('__');
}

/**
 * Match each label row to its pages (`<stem>__p<N>.png`).
 * When two files give the same stem, the set gave the one whose name was already ASCII the plain
 * stem and the other one `<stem>_v2` (see the set's README).
 * Returns the matches and a list of problems (missing pages, page-count mismatch, unused pages).
 */
export function matchPages(
  labels: DocLabel[],
  pages: PageInfo[],
): { docs: DocWithPages[]; problems: string[] } {
  const problems: string[] = [];
  const byStem = new Map<string, DocLabel[]>();
  for (const l of labels) {
    const s = stemOf(l.file);
    byStem.set(s, [...(byStem.get(s) ?? []), l]);
  }
  const stemFor = new Map<DocLabel, string>();
  for (const [s, ls] of byStem) {
    if (ls.length === 1) {
      stemFor.set(ls[0]!, s);
      continue;
    }
    // The file whose own name (not folder) is ASCII keeps the plain stem; the others get _v2, _v3 ... in row order.
    const ascii = (l: DocLabel): number => Number(isAscii(l.file.split(/[\\/]/).pop() ?? l.file));
    const sorted = [...ls].sort((a, b) => ascii(b) - ascii(a) || a.row - b.row);
    sorted.forEach((l, i) => stemFor.set(l, i === 0 ? s : `${s}_v${i + 1}`));
  }

  const pageRe = /^(.*)__p(\d+)\.png$/i;
  const pagesByStem = new Map<string, { n: number; page: PageInfo }[]>();
  for (const p of pages) {
    const m = pageRe.exec(p.name);
    if (m === null) {
      problems.push(`page name not understood (ignored): ${p.name}`);
      continue;
    }
    const list = pagesByStem.get(m[1]!) ?? [];
    list.push({ n: Number(m[2]), page: p });
    pagesByStem.set(m[1]!, list);
  }

  const used = new Set<string>();
  const docs: DocWithPages[] = [];
  for (const l of labels) {
    const s = stemFor.get(l)!;
    const found = (pagesByStem.get(s) ?? []).sort((a, b) => a.n - b.n).map((x) => x.page);
    found.forEach((p) => used.add(p.name));
    if (found.length === 0) {
      problems.push(`row ${l.row}: no pages found (excluded)`);
      continue;
    }
    if (found.length !== l.pages) {
      problems.push(`row ${l.row}: labels say ${l.pages} pages, found ${found.length}`);
    }
    docs.push({ label: l, pages: found });
  }
  for (const p of pages) {
    if (pageRe.test(p.name) && !used.has(p.name)) problems.push(`page without a label row: ${p.name}`);
  }
  return { docs, problems };
}

function isAscii(s: string): boolean {
  return /^[\x00-\x7f]*$/.test(s);
}

/** Width and height from a PNG header (first 24 bytes). Throws when the file is not a PNG. */
export function pngSize(header: Buffer): { width: number; height: number } {
  const sig = '89504e470d0a1a0a';
  if (header.length < 24 || header.subarray(0, 8).toString('hex') !== sig || header.toString('ascii', 12, 16) !== 'IHDR') {
    throw new Error('not a PNG');
  }
  return { width: header.readUInt32BE(16), height: header.readUInt32BE(20) };
}

/** Folder of page images inside a set. */
export const pagesDir = (setDir: string): string => join(setDir, 'pages');

/** Load labels.csv and the page sizes (PNG headers only) from a set. */
export function loadDocSet(setDir: string): { docs: DocWithPages[]; problems: string[] } {
  const labelsPath = join(setDir, 'labels.csv');
  const labels = parseLabels(readFileSync(labelsPath, 'utf8'), labelsPath);
  const dir = pagesDir(setDir);
  const pages: PageInfo[] = [];
  const problems: string[] = [];
  for (const d of readdirSync(dir, { withFileTypes: true })) {
    if (!d.isFile() || !/\.png$/i.test(d.name)) continue;
    const fd = openSync(join(dir, d.name), 'r');
    try {
      const head = Buffer.alloc(24);
      readSync(fd, head, 0, 24, 0);
      pages.push({ name: d.name, ...pngSize(head) });
    } catch (e) {
      problems.push(`${d.name}: ${e instanceof Error ? e.message : String(e)} (ignored)`);
    } finally {
      closeSync(fd);
    }
  }
  pages.sort((a, b) => a.name.localeCompare(b.name));
  const matched = matchPages(labels, pages);
  return { docs: matched.docs, problems: [...problems, ...matched.problems] };
}
