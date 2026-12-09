// Pure helpers of an import job (plan 2026-11-19 D4-D6): column suggestion and checks, a line's cells
// by field, personal-value masking of messages, replay keys from personal values, file names, lines.
// No database, no I/O.
import { createHash } from 'node:crypto';
import {
  IMPORT_CHUNK_ROWS,
  isCinShaped,
  isFieldSatisfied,
  isMasked,
  maskValue,
  neverPersonalKeys,
  normPersonal,
  resolveColumns,
  type ImportCell,
  type ImportMessageParams,
  type ImportTargetMeta,
} from '@erp/contract';
import { ApiError } from '../errors.js';
import type { FieldCells } from './targets/types.js';

type Mapping = Readonly<Record<string, number | null>>;

/**
 * Columns guessed from the headers (aliases + the French label), required fields still missing, headers
 * used by no field. A field whose `needs` the caller lacks (wage columns) is never suggested.
 */
export function suggestMapping(
  meta: ImportTargetMeta,
  headers: readonly string[],
  permissions?: ReadonlySet<string>,
): { suggested: Record<string, number>; missing: string[]; unused: string[] } {
  const offered = meta.fields.filter((f) => !permissions || (f.needs ?? []).every((c) => permissions.has(c)));
  const r = resolveColumns(
    headers,
    offered.map((f) => ({
      key: f.key,
      aliases: [f.labelFr, ...(f.labelAr ? [f.labelAr] : []), ...f.aliases],
      required: f.required ?? false,
      ...(f.satisfiedBy ? { satisfiedBy: f.satisfiedBy } : {}),
    })),
  );
  return { suggested: { ...r.index }, missing: r.missing, unused: r.unused };
}

/**
 * A mapping the engine may run: every key a field of the target (400 invalid_input), every required
 * field mapped (or satisfied by one of its `satisfiedBy` alternatives: 400 invalid_input), no column
 * twice (400 invalid_input), no field whose `needs` the caller lacks (403 forbidden_role: the wage
 * columns are not offered, and refused if forced).
 */
export function checkMapping(meta: ImportTargetMeta, mapping: Mapping, headerCount: number, permissions: ReadonlySet<string>): void {
  const fields = new Map(meta.fields.map((f) => [f.key, f]));
  const used = new Set<number>();
  const mapped = new Set<string>();
  for (const [key, col] of Object.entries(mapping)) {
    const f = fields.get(key);
    if (!f) throw new ApiError(400, 'invalid_input');
    if (col === null) continue;
    if (col < 0 || col >= headerCount || used.has(col)) throw new ApiError(400, 'invalid_input');
    used.add(col);
    if (!(f.needs ?? []).every((c) => permissions.has(c))) throw new ApiError(403, 'forbidden_role');
    mapped.add(key);
  }
  for (const f of meta.fields) if (f.required && !isFieldSatisfied(f, mapped)) throw new ApiError(400, 'invalid_input');
}

/** One line's cells by field key (mapped fields only); a cell past the line's end is null. */
export function fieldCells(mapping: Mapping, cells: readonly ImportCell[]): FieldCells {
  const out: Record<string, ImportCell> = {};
  for (const [key, col] of Object.entries(mapping)) if (typeof col === 'number') out[key] = cells[col] ?? null;
  return out;
}

/** The personal fields of the line that hold a masked value sent back (refused: never written over real data). */
export function maskedPersonalFields(meta: ImportTargetMeta, cells: FieldCells): string[] {
  return meta.fields.filter((f) => f.pii && isMasked(cells[f.key] ?? null)).map((f) => f.key);
}

/**
 * Message parameters with every personal value of the line masked (a target should never put one
 * there; this is the second lock). A parameter equal to, or containing, a personal value (also in its
 * normal form: upper case, no spaces / dashes / dots) is replaced by its masked form; a parameter
 * named value / raw that is CIN-shaped is masked whatever its column (last line of defence).
 */
export function maskParams(meta: ImportTargetMeta, cells: FieldCells, params: ImportMessageParams | undefined): Record<string, string | number | null> | null {
  if (!params) return null;
  const personal = meta.fields
    .filter((f) => f.pii)
    .map((f) => cells[f.key])
    .filter((v): v is string | number => typeof v === 'string' || typeof v === 'number')
    .map(String)
    .filter((s) => s.trim() !== '');
  const personalNorm = personal.map(normPersonal).filter((p) => p.length >= 4);
  // a value of a document / article number column (an invoice n°) is shown as is, even CIN-shaped
  const plainLabels = new Set(meta.fields.filter((f) => neverPersonalKeys(meta).has(f.key)).map((f) => f.labelFr));
  const plainField = typeof params.field === 'string' && plainLabels.has(params.field);
  const out: Record<string, string | number | null> = {};
  for (const [k, v] of Object.entries(params)) {
    const s = v === null ? null : String(v);
    const hit =
      s !== null &&
      (personal.some((p) => s.includes(p)) ||
        personalNorm.some((p) => normPersonal(s).includes(p)) ||
        ((k === 'value' || k === 'raw') && !plainField && isCinShaped(s)));
    // a long cell never fills a stored message (params are capped in the database)
    out[k] = hit ? maskValue(s) : s !== null && s.length > PARAM_MAX ? `${s.slice(0, PARAM_MAX - 1)}…` : v;
  }
  return out;
}

/** Longest text parameter kept in a line's message (a 10 000-character cell is cut). */
export const PARAM_MAX = 200;

/** A replay key from a personal value (CIN): never stored in clear (plan D6). */
export function personalKey(companyId: string, prefix: string, value: string): string {
  return `${prefix}:${createHash('sha256').update(`${companyId}\u0000${value}`).digest('hex')}`;
}

/** The line in the file of a staged line (2 = first under the header). */
export const fileLine = (line: number, headerRow: number): number => line + headerRow - 1;

/** A file name we may store and show: no control or path characters, 1-200 chars. */
export function cleanFileName(name: string | undefined, format: 'xlsx' | 'csv'): string {
  const base = (name ?? '')
    .replace(/[\u0000-\u001f\u007f"\\/:*?<>|]/g, '_')
    .trim()
    .slice(0, 200);
  return base || `import.${format}`;
}

/** Lines per chunk: 100, or the whole file in one transaction for an all-or-nothing target's run. */
export function chunkSize(meta: ImportTargetMeta, rowCount: number, phase: 'check' | 'run'): number {
  return phase === 'run' && !meta.partial ? rowCount : IMPORT_CHUNK_ROWS;
}
