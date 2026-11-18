import { existsSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { parse } from 'csv-parse/sync';

/** Folder of tender files. Layout: <set>/<one folder per tender>/{RC,CPS,BPU}*.pdf + <set>/labels.csv. */
export const DEFAULT_TENDER_SET = 'C:\\dev\\erp-data\\a-deposer\\6-marches-publics';

export const KINDS = ['RC', 'CPS', 'BPU'] as const;
export type Kind = (typeof KINDS)[number];

/** Standard papers of a Moroccan bid file. Labels and answers both use these codes. */
export const PAPER_CODES = [
  'declaration_honneur',
  'attestation_fiscale',
  'attestation_cnss',
  'registre_commerce',
  'caution_provisoire',
  'certificat_qualification',
  'agrement',
  'pouvoirs',
  'cps_signe',
  'attestation_visite',
  'offre_technique',
  'offre_financiere',
  'autre',
] as const;

export const SCORED = [
  'deadline_date',
  'deadline_time',
  'caution',
  'estimation',
  'qualification',
  'visite',
  'ouverture',
  'penalty',
  'payment_days',
  'papers',
  'price_lines',
] as const;
export type Field = (typeof SCORED)[number];

/** Which document kind gives which field. */
export const FIELD_KIND: Record<Field, Kind> = {
  deadline_date: 'RC',
  deadline_time: 'RC',
  caution: 'RC',
  estimation: 'RC',
  qualification: 'RC',
  visite: 'RC',
  ouverture: 'RC',
  papers: 'RC',
  penalty: 'CPS',
  payment_days: 'CPS',
  price_lines: 'BPU',
};

export interface PriceLine {
  no: string;
  unit: string;
  quantity: number | null;
}

/** Expected values of one tender. null = not labelled yet (field not scored). */
export interface TenderLabel {
  row: number;
  tender: string;
  deadline_date: string | null;
  deadline_time: string | null;
  caution: number | null;
  estimation: number | null;
  qualification: string | null;
  /** "none" or YYYY-MM-DD. */
  visite: string | null;
  ouverture: string | null;
  /** Per mille of the contract amount per day of delay. */
  penalty: number | null;
  payment_days: number | null;
  papers: string[] | null;
  price_lines: PriceLine[] | null;
  checkedByAli: boolean;
}

export const LABEL_COLUMNS = [
  'tender',
  'deadline_date',
  'deadline_time',
  'caution_provisoire',
  'estimation',
  'qualification',
  'visite',
  'ouverture',
  'penalty_per_mille',
  'payment_days',
  'papers',
  'price_lines',
  'checked_by_ali',
] as const;

const blank = (v: string | undefined): string | null => (v === undefined || v.trim() === '' ? null : v.trim());

export function isChecked(v: string | undefined): boolean {
  return /^(x|yes|oui|o|y|1|ok|true|vrai)$/i.test((v ?? '').trim());
}

function num(v: string | undefined, name: string, where: string): number | null {
  const s = blank(v);
  if (s === null) return null;
  const n = Number(s.replace(/\s/g, '').replace(',', '.'));
  if (!Number.isFinite(n)) throw new Error(`${where}: bad number in "${name}"`);
  return n;
}

/** "1|m3|120;2|u|4" -> lines. Quantity may be empty. */
export function parsePriceLines(s: string, where: string): PriceLine[] {
  return s
    .split(';')
    .map((x) => x.trim())
    .filter((x) => x !== '')
    .map((x) => {
      const [no, unit, q] = x.split('|').map((p) => p.trim());
      if (no === undefined || no === '' || unit === undefined) throw new Error(`${where}: bad price line "${x}" (use no|unit|quantity)`);
      const quantity = q === undefined || q === '' ? null : Number(q.replace(',', '.'));
      if (quantity !== null && !Number.isFinite(quantity)) throw new Error(`${where}: bad quantity in price line "${x}"`);
      return { no, unit, quantity };
    });
}

export function parseLabels(text: string, source = 'labels.csv'): TenderLabel[] {
  const rows = parse(text, { columns: true, bom: true, skip_empty_lines: true, trim: true }) as Record<string, string | undefined>[];
  const columns = (text.replace(/^\uFEFF/, '').split(/\r?\n/, 1)[0] ?? '').split(',').map((c) => c.trim());
  const missing = LABEL_COLUMNS.filter((c) => !columns.includes(c));
  if (missing.length > 0) throw new Error(`${source}: missing column(s) ${missing.join(', ')}`);
  return rows.map((r, i) => {
    const row = i + 2;
    const where = `${source}: row ${row}`;
    const tender = blank(r.tender);
    if (tender === null) throw new Error(`${where}: empty "tender"`);
    const papers = blank(r.papers);
    const lines = blank(r.price_lines);
    const visite = blank(r.visite);
    return {
      row,
      tender,
      deadline_date: blank(r.deadline_date),
      deadline_time: blank(r.deadline_time),
      caution: num(r.caution_provisoire, 'caution_provisoire', where),
      estimation: num(r.estimation, 'estimation', where),
      qualification: blank(r.qualification),
      visite: visite === null ? null : /^(non|none|aucune|no)$/i.test(visite) ? 'none' : visite,
      ouverture: blank(r.ouverture),
      penalty: num(r.penalty_per_mille, 'penalty_per_mille', where),
      payment_days: num(r.payment_days, 'payment_days', where),
      papers:
        papers === null
          ? null
          : papers
              .split(';')
              .map((p) => p.trim())
              .filter((p) => p !== ''),
      price_lines: lines === null ? null : parsePriceLines(lines, where),
      checkedByAli: isChecked(r.checked_by_ali),
    };
  });
}

/** Kind from the file name: RC, CPS or BPU as a separate word (RC.pdf, 12_CPS.pdf, BPU-lot1.pdf). */
export function kindOf(file: string): Kind | null {
  const base = file.replace(/\.[^.]+$/, '').toUpperCase();
  for (const k of KINDS) if (new RegExp(`(^|[^A-Z])${k}([^A-Z]|$)`).test(base)) return k;
  return null;
}

export const FILE_RE = /\.(pdf|png|jpe?g)$/i;

export interface TenderFile {
  kind: Kind;
  /** Absolute path (read only, never copied). */
  path: string;
}

export interface Tender {
  name: string;
  files: TenderFile[];
}

/** Sub-folders of the set, sorted. Returns the tenders and a list of problems. Reads names only. */
export function discoverTenders(setDir: string): { tenders: Tender[]; problems: string[] } {
  const problems: string[] = [];
  const tenders: Tender[] = [];
  const dirs = readdirSync(setDir, { withFileTypes: true })
    .filter((d) => d.isDirectory() && !d.name.startsWith('.'))
    .sort((a, b) => a.name.localeCompare(b.name));
  for (const d of dirs) {
    const files: TenderFile[] = [];
    const seen = new Set<Kind>();
    for (const f of readdirSync(join(setDir, d.name), { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name))) {
      if (!f.isFile() || !FILE_RE.test(f.name)) continue;
      const kind = kindOf(f.name);
      if (kind === null) {
        problems.push(`${d.name}: "${f.name}" is not named RC, CPS or BPU (ignored)`);
        continue;
      }
      if (seen.has(kind)) {
        problems.push(`${d.name}: second ${kind} file "${f.name}" (ignored, first one is used)`);
        continue;
      }
      seen.add(kind);
      files.push({ kind, path: join(setDir, d.name, f.name) });
    }
    if (files.length === 0) problems.push(`${d.name}: no RC / CPS / BPU file (excluded)`);
    else tenders.push({ name: d.name, files });
  }
  return { tenders, problems };
}

const csvCell = (s: string): string => (/[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s);

/** Empty labels template: one row per tender folder, expected values left blank for Ali / the Checker. */
export function labelsTemplate(tenderNames: string[]): string {
  const blanks = LABEL_COLUMNS.slice(1).map(() => '');
  return [LABEL_COLUMNS.join(','), ...tenderNames.map((n) => [n, ...blanks].map(csvCell).join(','))].join('\n') + '\n';
}

/** Write the template next to the files. Never overwrites. */
export function writeTemplate(setDir: string, tenderNames: string[]): string {
  const p = join(setDir, 'labels.csv');
  if (existsSync(p)) throw new Error(`${p} already exists; not overwritten`);
  writeFileSync(p, labelsTemplate(tenderNames));
  return p;
}

export function readLabels(setDir: string): TenderLabel[] {
  const p = join(setDir, 'labels.csv');
  return parseLabels(readFileSync(p, 'utf8'), p);
}
