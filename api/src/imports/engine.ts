// The import engine (plan 2026-11-19 D4-D6): stages a parsed file, then checks / runs it chunk by chunk
// through runBatch (api/src/executor.ts), as the caller. It has no SQL and no write path of its own:
//   - job bookkeeping = the imports.* internal ops (0195 functions, data.import);
//   - each line = its target's steps, i.e. existing registry ops (customers.create, …), each through
//     tx.run (that op's own schema, PIN flag, pack gate and permission in the database), all of one line
//     inside tx.attempt (a SAVEPOINT: a refused line is undone alone, mapped by mapDbError to the code
//     the screen would show), then the line's replay key claimed in the same savepoint
//     (imports.ref_claim; taken -> the line is undone and reported already_imported).
// check = the same work in a transaction that ends with ROLLBACK (nothing kept), then one small
// transaction that records the outcome (imports.chunk_save). run = one committed transaction per chunk
// (whole file for an all-or-nothing target; any refused line there undoes the whole file).
// Logs: job id, target, counts, codes. Never a cell value.
import { createHash } from 'node:crypto';
import {
  cellText,
  fold,
  isFormulaNoValue,
  isPersonalHeader,
  maskCells,
  maskHeader,
  openAmountWarning,
  openFileUnchecked,
  type ImportCell,
  type ImportChunkAnswer,
  type ImportChunkState,
  type ImportFileNote,
  type ImportJobHead,
  type ImportLineResult,
  type ImportUploadAnswer,
} from '@erp/contract';
import { ApiError, mapDbError } from '../errors.js';
import { runBatch, runOp, UndoLine, type BatchTx, type ExecDeps, type GateOp } from '../executor.js';
import type { RegistryEntry } from '../op-registry.js';
import { INTERNAL_REGISTRY, REGISTRY } from '../registry/index.js';
import { checkMapping, chunkSize, cleanFileName, fieldCells, fileLine, maskedPersonalFields, maskParams, suggestMapping } from './jobs.js';
import { openingTotalNote } from './targets/open-items.js';
import { columnLetter, IMPORT_MAX_CELL_CHARS, type ParsedSheet } from './parse.js';
import type { AnyImportTarget, FieldCells, ImportIssue, ImportLine, ImportStep, LookupContext, ParsedLine } from './targets/types.js';

export interface EngineDeps {
  exec: ExecDeps;
  /** Public ops a target may name in its steps and lookups (the server's registry). */
  registry: ReadonlyMap<string, RegistryEntry>;
  targets: ReadonlyMap<string, AnyImportTarget>;
  /** Structured log line (ids, counts and codes only). */
  log: (fields: Record<string, unknown>, msg: string) => void;
}

/** The batch names the entry gates see (plan / pack on { target }; run needs a fresh PIN). */
export const IMPORT_GATES = {
  stage: { name: 'imports.stage', stepUp: false, shop: false },
  check: { name: 'imports.check', stepUp: false, shop: false },
  run: { name: 'imports.run', stepUp: true, shop: false },
  read: { name: 'imports.read', stepUp: false, shop: false },
} as const satisfies Record<string, GateOp>;

const STAGE_SLICE = 1000;

function internal(name: string): RegistryEntry {
  const e = INTERNAL_REGISTRY.get(name) ?? REGISTRY.get(name);
  if (!e) throw new Error(`import op missing: ${name}`);
  return e;
}
const OPS = {
  precheck: internal('imports.precheck'),
  stage: internal('imports.stage'),
  restage: internal('imports.restage'),
  stageRows: internal('imports.stage_rows'),
  head: internal('imports.head'),
  cells: internal('imports.cells'),
  begin: internal('imports.chunk_begin'),
  save: internal('imports.chunk_save'),
  finish: internal('imports.finish'),
  claim: internal('imports.ref_claim'),
  refs: internal('imports.refs_find'),
  itemMatches: internal('imports.item_matches'),
  rows: internal('imports.rows'),
  targets: internal('imports.targets'),
  permissions: internal('me.permissions'),
  list: internal('imports.list'),
  expire: internal('imports.expire_unrun'),
  refused: internal('imports.refused_cells'),
} as const;
const OWN: ReadonlySet<RegistryEntry> = new Set(Object.values(OPS));

/**
 * What tx.run may run in an import batch: the engine's own entries above, and the server registry's
 * public ops (the very entry objects) that are not imports.* — what targets name in steps / lookups.
 */
export function batchAllow(deps: EngineDeps): (entry: RegistryEntry) => boolean {
  return (e) => OWN.has(e) || (!e.op.name.startsWith('imports.') && deps.registry.get(e.op.name) === e);
}

export function targetOf(deps: EngineDeps, key: string): AnyImportTarget {
  const t = deps.targets.get(key);
  if (!t) throw new ApiError(404, 'not_found');
  return t;
}

/** A dry run left behind: the caller's own job that never started importing. */
const UNRUN: ReadonlySet<string> = new Set(['uploaded', 'mapped', 'checking', 'checked']);
/** An unrun job of another target older than this no longer holds a place in the open-jobs quota. */
export const ABANDONED_AFTER_MS = 30 * 60_000;

/**
 * The caller's abandoned dry runs (BUG-11), ended so they stop holding the open-jobs quota: his own
 * jobs that never started importing (uploaded / mapped / checking / checked), of the same target (a
 * new file replaces the old test), or of any target once older than ABANDONED_AFTER_MS. Through
 * imports.list and imports.expire_unrun as the caller (S3-1: the database ends the job only if it is
 * still unrun under its lock, so a run started since the list is never stopped; its cells are dropped).
 * The job `keep` (an upload retry on its own id) is never touched. Answers how many were ended.
 */
export async function expireAbandoned(deps: EngineDeps, token: string, keep: string, target: string): Promise<number> {
  const jobs = (await runOp(deps.exec, OPS.list, token, {})) as { id: string; target: string; status: string; mine: boolean; createdAt: string }[];
  const now = deps.exec.now().getTime();
  let n = 0;
  for (const j of jobs) {
    if (!j.mine || j.id === keep || !UNRUN.has(j.status)) continue;
    if (j.target !== target && now - new Date(j.createdAt).getTime() < ABANDONED_AFTER_MS) continue;
    const r = (await runOp(deps.exec, OPS.expire, token, { jobId: j.id })) as { ended: boolean };
    if (r.ended) n++;
  }
  return n;
}

/**
 * Before the body: data.import, limits, plan full, pack (on the target). Open-jobs quota reached ->
 * the caller's abandoned dry runs are ended (expireAbandoned) and the check made once more.
 */
export async function precheckUpload(deps: EngineDeps, token: string, id: string, target: string): Promise<void> {
  targetOf(deps, target);
  try {
    await runOp(deps.exec, OPS.precheck, token, { id, target }, { requireFullPlan: true });
  } catch (e) {
    if ((e instanceof ApiError ? e.code : mapDbError(e)?.code) !== 'quota_exceeded') throw e;
    const ended = await expireAbandoned(deps, token, id, target);
    if (ended === 0) throw e;
    deps.log({ jobId: id, target, ended }, 'import_abandoned_ended');
    await runOp(deps.exec, OPS.precheck, token, { id, target }, { requireFullPlan: true });
  }
}

/**
 * The columns never stored (BUG-12): for a target with no personal field, a column whose header
 * names a personal one ("CIN gérant") can never be imported, so its cells are dropped before
 * staging. (A target with a personal field keeps them: the user may map the column by hand.)
 */
export function droppedColumns(target: AnyImportTarget, headers: readonly string[]): Set<number> {
  if (target.meta.fields.some((f) => f.pii)) return new Set();
  return new Set(headers.flatMap((h, i) => (isPersonalHeader(h) ? [i] : [])));
}

/**
 * Stages a parsed file as job `id` (an upload retry with the same id and file answers the same job).
 * `repick` (0222): the same file read again (another sheet / header line) on the caller's existing unrun
 * job: re-staged in place through imports.restage (same file hash, else invalid_event), no new job.
 */
export async function stageUpload(
  deps: EngineDeps,
  token: string,
  q: { id: string; target: string; name?: string | undefined; repick?: boolean | undefined },
  bytes: Buffer,
  sheet: ParsedSheet,
): Promise<ImportUploadAnswer> {
  const target = targetOf(deps, q.target);
  if (sheet.rows.length === 0) throw new ApiError(400, 'invalid_input');
  const sha256 = createHash('sha256').update(bytes).digest('hex');
  // a CIN-shaped header cell (a file whose first line is a person) is masked before it is stored
  const headers = sheet.headers.map(maskHeader);
  const { created, permissions } = await runBatch(
    deps.exec,
    token,
    IMPORT_GATES.stage,
    { target: q.target },
    async (tx) => {
      const reading = {
        id: q.id,
        target: q.target,
        sha256,
        format: sheet.format,
        sheetName: sheet.sheetName,
        encoding: sheet.encoding,
        headers,
        rowCount: sheet.rows.length,
        headerRow: sheet.headerRow,
      };
      const r = q.repick
        ? { created: ((await tx.run(OPS.restage, reading)) as { restaged: boolean }).restaged }
        : ((await tx.run(OPS.stage, { ...reading, fileName: cleanFileName(q.name, sheet.format) })) as { created: boolean; staged: number });
      if (r.created) {
        const drop = droppedColumns(target, sheet.headers);
        for (let i = 0; i < sheet.rows.length; i += STAGE_SLICE) {
          const batch = sheet.rows.slice(i, i + STAGE_SLICE);
          const rows = drop.size === 0 ? batch : batch.map((row) => {
            const oversizedColumn = row.findIndex((cell, col) => drop.has(col) && typeof cell === 'string' && [...cell].length > IMPORT_MAX_CELL_CHARS);
            const cells = row.map((cell, col) => drop.has(col) ? null : cell);
            return oversizedColumn < 0 ? cells : { cells, oversizedColumn };
          });
          await tx.run(OPS.stageRows, { jobId: q.id, firstLine: i + 2, rows });
        }
      }
      return { created: r.created, permissions: await permissionsOf(tx) };
    },
    { commit: true, requireFullPlan: true, allowEntry: batchAllow(deps) },
  );
  const { suggested, missing, unused } = suggestMapping(target.meta, headers, permissions);
  deps.log({ jobId: q.id, target: q.target, format: sheet.format, rows: sheet.rows.length, columns: sheet.headers.length, created, repick: q.repick === true }, 'import_uploaded');
  return {
    id: q.id,
    target: q.target,
    format: sheet.format,
    sheetName: sheet.sheetName,
    encoding: sheet.encoding,
    headers,
    rowCount: sheet.rows.length,
    sample: sheet.rows.slice(0, 5).map((c) => maskCells(target.meta, suggested, c, headers)),
    suggested,
    missing,
    unused,
  };
}

type Cell = string | number | boolean | null;
type Row = { line: number; cells: Cell[]; oversizedColumn?: number; checkedRefusal?: { code: string; params?: ImportLineResult['params'] } };
/** One staged line, parsed (and prepared) with the current lookups. */
type Parsed = { row: Row; cells: FieldCells; parsed: ParsedLine<unknown> };

interface ChunkCtx {
  tx: BatchTx;
  deps: EngineDeps;
  target: AnyImportTarget;
  head: ImportJobHead;
  options: unknown;
  lookups: unknown;
  phase: 'check' | 'run';
  refs: Map<string, string>;
  fileIssues: Map<number, ImportIssue>;
}

/** The job, its target, its options (as the target reads them) and the caller's codes, checked. */
async function loadJob(deps: EngineDeps, token: string, jobId: string): Promise<{ head: ImportJobHead; target: AnyImportTarget; options: unknown }> {
  const head = (await runOp(deps.exec, OPS.head, token, { jobId })) as ImportJobHead;
  const target = targetOf(deps, head.target);
  if (head.mappingHash === null) throw new ApiError(409, 'invalid_transition');
  const options = target.options.safeParse(head.options);
  if (!options.success) throw new ApiError(400, 'invalid_input');
  return { head, target, options: options.data };
}

async function permissionsOf(tx: BatchTx): Promise<Set<string>> {
  return new Set((await tx.run(OPS.permissions, {})) as string[]);
}

function lookupContext(tx: BatchTx, deps: EngineDeps, permissions: ReadonlySet<string>): LookupContext {
  return {
    permissions,
    companyId: tx.session.companyId,
    async read<T>(op: string, input: unknown = {}): Promise<T> {
      // In addition to public reads, allow the bounded catalog lookup. Job bookkeeping stays private.
      const e = op === OPS.itemMatches.op.name ? OPS.itemMatches : deps.registry.get(op);
      if (op.startsWith('imports.') && e !== OPS.itemMatches) throw new Error(`import lookup op unknown: ${op}`);
      if (!e) throw new Error(`import lookup op unknown: ${op}`);
      return (await tx.run(e, input)) as T;
    },
  };
}

function stepEntry(deps: EngineDeps, op: string): RegistryEntry {
  const e = op.startsWith('imports.') ? undefined : deps.registry.get(op);
  if (!e) throw new Error(`import step op unknown: ${op}`);
  return e;
}

const firstId = (outputs: readonly unknown[]): string | null => {
  const id = (outputs[0] as { id?: unknown } | undefined)?.id;
  return typeof id === 'string' ? id : null;
};

/** Runs steps in order; a step's input may be built from the earlier outputs (chained steps). */
async function runSteps(tx: BatchTx, deps: EngineDeps, steps: readonly ImportStep[]): Promise<unknown[]> {
  const outputs: unknown[] = [];
  for (const s of steps) {
    const input = typeof s.input === 'function' ? (s.input as (prev: readonly unknown[]) => unknown)(outputs) : s.input;
    outputs.push(await tx.run(stepEntry(deps, s.op), input));
  }
  return outputs;
}

/** The code of a total / footer line: shown, never a record, never a refusal that blocks the file. */
export const FOOTER = 'footer_skipped';
/** BUG-7: an empty line anywhere in the data: skipped without a word (test: ok; run: not imported). */
export const BLANK = 'blank_line';
/** Lines that are neither a record nor a refusal. */
export const SKIPPED: ReadonlySet<string> = new Set([FOOTER, BLANK]);
const skipped = (code: string | null | undefined): boolean => code !== null && code !== undefined && SKIPPED.has(code);
/**
 * S2-1: a PURE total label, read on the folded text (no accents, lower case): "total" / "totaux" /
 * "sous-total" / "grand total" / "montant total", then only generic words ("général", "HT", "TTC",
 * "clients", "articles", "exportés", "de la page"...), an optional ":" and an optional number.
 * "TOTAL QUARTZ 5W30", "Total Energies 20L", "Total Maroc" are names (a product, a company): kept.
 * When in doubt the line is kept: a stray total line shows up, a dropped real line is lost silently.
 */
const TOTAL_WORD = String.raw`(?:sous[\s-]*(?:total|totaux)|totaux|total|grand\s+total|montant\s+total)`;
const TOTAL_GENERIC = String.raw`(?:generale?s?|ht|ttc|tva|net|brut|clients?|fournisseurs?|articles?|produits?|exportee?s?|lignes?|stocks?|quantites?|montants?|valeurs?|factures?|impayee?s?|soldes?|page|feuille|fiches?|des|du|de|la|le|les)`;
const TOTAL_LABEL = new RegExp(String.raw`^${TOTAL_WORD}(?:[\s-]+${TOTAL_GENERIC})*\s*(?::\s*)?(?:\(?\s*\d[\d\s.,]*(?:\s*${TOTAL_GENERIC})?\s*\)?)?\s*[.:]?$`, 'u');
const NUMERIC_KINDS: ReadonlySet<string> = new Set(['money', 'decimal', 'integer']);
/** At most this many name-only lines at the end of a file are taken for a footer. */
const TRAILING_MAX = 5;

const filled = (c: ImportCell | undefined): boolean => c !== undefined && c !== null && cellText(c) !== null;

/**
 * The footer lines of a list of staged lines (BUG-4), by line -> the label shown:
 *   - a line whose first filled MAPPED cell is a pure total label (TOTAL_LABEL: "TOTAL", "Total
 *     clients exportés", "Sous-total"; never "Total Maroc" / "TOTAL QUARTZ 5W30") and whose other
 *     filled mapped cells are all amounts / numbers (or none: a filled code / ICE keeps the line). Mapped
 *     columns only: the others' cells are dropped at the first test (0196), the run must read the same;
 *   - at the very end of the file (the list must hold its last line), a note under the table: the
 *     lines where exactly one mapped column is filled, with text (at most TRAILING_MAX), set apart from
 *     the data by an empty line (skipped too), the file mapping 2 columns or more. A name-only line
 *     with no empty line before it is a real line (a customer with only a name), anywhere in the file.
 */
export function footerLines(meta: AnyImportTarget['meta'], head: Pick<ImportJobHead, 'mapping' | 'rowCount'>, rows: readonly Row[]): Map<number, string> {
  const out = new Map<number, string>();
  const mapped = Object.entries(head.mapping).filter((e): e is [string, number] => typeof e[1] === 'number');
  const kind = new Map(meta.fields.map((f) => [f.key, f.kind]));
  const columns = [...new Set(mapped.map(([, col]) => col))].sort((a, b) => a - b);
  const firstCol = (row: Row): number => columns.find((col) => filled(row.cells[col])) ?? -1;
  const label = (row: Row): string | null => {
    const col = firstCol(row);
    return col < 0 ? null : cellText(row.cells[col]!);
  };
  for (const row of rows) {
    const l = label(row);
    if (l === null || !TOTAL_LABEL.test(fold(l))) continue;
    const first = firstCol(row);
    const others = mapped.filter(([, col]) => col !== first && filled(row.cells[col]));
    if (others.every(([key]) => NUMERIC_KINDS.has(kind.get(key) ?? ''))) out.set(row.line, l.slice(0, 80));
  }
  const last = rows[rows.length - 1];
  if (mapped.length >= 2 && last && last.line === head.rowCount + 1) {
    const count = (row: Row) => mapped.filter(([, col]) => filled(row.cells[col]));
    const blank = (row: Row) => count(row).length === 0;
    const weak = (row: Row) => {
      const f = count(row);
      return f.length === 1 && typeof row.cells[f[0]![1]] === 'string';
    };
    // the foot of the table, bottom up: notes, empty lines, total lines (at most 2 × TRAILING_MAX)
    let i = rows.length - 1;
    const tail: Row[] = [];
    while (i >= 0 && tail.length < 2 * TRAILING_MAX && (out.has(rows[i]!.line) || weak(rows[i]!) || blank(rows[i]!))) tail.unshift(rows[i--]!);
    // set apart from the data by an empty line, with a note after it, under a real line: from that
    // empty line down, every line is the foot (name-only lines right under the data stay lines)
    const gapAt = tail.findIndex(blank);
    const real = i >= 0 && !weak(rows[i]!) && !blank(rows[i]!) && !out.has(rows[i]!.line);
    if (real && gapAt >= 0 && tail.slice(gapAt).some((r) => !blank(r)) && tail.slice(gapAt).filter(weak).length <= TRAILING_MAX) {
      for (const r of tail.slice(gapAt)) if (!out.has(r.line)) out.set(r.line, label(r) ?? '');
    }
  }
  return out;
}

/** True when no mapped column of the line holds anything (BUG-7: skipped without a word, wherever it is). */
export function blankLine(mapping: ImportJobHead['mapping'], cells: readonly ImportCell[]): boolean {
  return Object.values(mapping).every((col) => typeof col !== 'number' || !filled(cells[col]));
}

/**
 * Parses staged lines: an empty line is skipped, a footer too; a formula with no saved value in a mapped
 * column (BUG-7) and a masked personal value are refused before the target sees the line.
 */
function parseRows(target: AnyImportTarget, head: ImportJobHead, rows: readonly Row[], lookups: unknown, options: unknown): Parsed[] {
  const footers = footerLines(target.meta, head, rows);
  const mapped = new Set(Object.values(head.mapping));
  return rows.map((row) => {
    const cells = fieldCells(head.mapping, row.cells);
    // Staging records only the first oversized cell. A later mapped cell can also exceed the limit.
    const oversized = row.oversizedColumn === undefined ? -1 : row.cells.findIndex((cell, i) =>
      mapped.has(i) && (i === row.oversizedColumn || (typeof cell === 'string'
        && cell.length > IMPORT_MAX_CELL_CHARS && [...cell].length > IMPORT_MAX_CELL_CHARS)));
    if (oversized >= 0) {
      const column = head.headers[oversized] || columnLetter(oversized);
      const params = { line: fileLine(row.line, head.headerRow), column: maskHeader(column).slice(0, 60), max: IMPORT_MAX_CELL_CHARS };
      return { row, cells, parsed: { ok: false, issues: [{ code: 'cell_too_long', params }] } };
    }
    if (blankLine(head.mapping, row.cells)) return { row, cells, parsed: { ok: false, issues: [{ code: BLANK }] } };
    const foot = footers.get(row.line);
    if (foot !== undefined) return { row, cells, parsed: { ok: false, issues: [{ code: FOOTER, params: foot ? { value: foot } : {} }] } };
    const formula = target.meta.fields.find((f) => isFormulaNoValue(cells[f.key] ?? null));
    if (formula) return { row, cells, parsed: { ok: false, issues: [{ code: 'formula_no_value', params: { field: formula.labelFr } }] } };
    const masked = maskedPersonalFields(target.meta, cells);
    if (masked.length > 0) {
      const field = target.meta.fields.find((f) => f.key === masked[0])?.labelFr ?? masked[0]!;
      return { row, cells, parsed: { ok: false, issues: [{ code: 'masked_value', params: { field } }] } };
    }
    return { row, cells, parsed: target.parseRow(cells, lookups, options) };
  });
}

/** The parsed lines as the target's whole-file hooks see them (file lines). */
function okLines(head: ImportJobHead, list: readonly Parsed[]): ImportLine<unknown>[] {
  return list.flatMap((p) => (p.parsed.ok ? [{ line: fileLine(p.row.line, head.headerRow), record: p.parsed.record, key: p.parsed.key }] : []));
}

/** prepare(): the target rewrites records / keys knowing the whole file; same lines back. */
function prepared(target: AnyImportTarget, head: ImportJobHead, list: Parsed[], lookups: unknown, options: unknown): Parsed[] {
  if (!target.prepare) return list;
  const out = new Map(target.prepare(okLines(head, list), lookups, options).map((l) => [l.line, l]));
  return list.map((p) => {
    const l = out.get(fileLine(p.row.line, head.headerRow));
    return l && p.parsed.ok ? { ...p, parsed: { ...p.parsed, record: l.record, key: l.key } } : p;
  });
}

const masks = (meta: AnyImportTarget['meta'], cells: FieldCells, list: readonly ImportIssue[] | undefined) =>
  (list ?? []).map((w) => ({ code: w.code, params: maskParams(meta, cells, w.params) }));

/**
 * A skipped line's result (never blocks the file): a footer is a remark in the test, an empty line is ok
 * there (nothing to say); both are "not imported" in the run.
 */
function skipResult(meta: AnyImportTarget['meta'], p: Parsed, phase: 'check' | 'run', issue: ImportIssue): ImportLineResult {
  if (issue.code === BLANK) return { line: p.row.line, status: phase === 'check' ? 'ok' : 'error', code: BLANK, params: null };
  return { line: p.row.line, status: phase === 'check' ? 'warning' : 'error', code: FOOTER, params: maskParams(meta, p.cells, issue.params) };
}

/** A refusal that counts: any error but a skipped (footer / empty) line. */
export const blocking = (r: Pick<ImportLineResult, 'status' | 'code'>): boolean => r.status === 'error' && !skipped(r.code);

/** The value of a cell as a message shows it: text, at most 60 characters. */
function shownValue(v: ImportCell | undefined): string | null {
  const t = v === undefined ? null : cellText(v);
  return t === null ? null : t.length > 60 ? `${t.slice(0, 57)}…` : t;
}

type ZodIssueLike = { code: string; path: readonly PropertyKey[]; origin?: string; maximum?: number | bigint; minimum?: number | bigint; input?: unknown };

/** The French reason of a schema refusal (length / range), or null. */
function schemaReason(issue: ZodIssueLike, value: unknown): string | null {
  const n = (x: number | bigint | undefined) => (x === undefined ? '?' : String(x));
  const isText = issue.origin === 'string' || typeof value === 'string';
  if (issue.code === 'too_big') return isText ? `${typeof value === 'string' ? `${value.length} caractères, ` : ''}${n(issue.maximum)} au plus` : `${n(issue.maximum)} au plus`;
  if (issue.code === 'too_small') {
    if (isText) return Number(issue.minimum) <= 1 ? 'vide' : `${n(issue.minimum)} caractères au moins`;
    return Number(issue.minimum) === 0 ? 'ne peut pas être négatif' : `${n(issue.minimum)} au moins`;
  }
  return null;
}

function valueAt(input: unknown, path: readonly PropertyKey[]): unknown {
  let v = input;
  for (const k of path) v = v !== null && typeof v === 'object' ? (v as Record<PropertyKey, unknown>)[k] : undefined;
  return v;
}

/**
 * BUG-8: the step inputs a line will send, checked against their ops' own schemas BEFORE running
 * (the very check tx.run makes): a refusal that names one of the file's columns answers the op's
 * own code (invalid_input) with { field, value, reason } — "Désignation : valeur refusée (…) — 300
 * caractères, 120 au plus". Null when every static input passes or the column cannot be told (the
 * op then answers its plain code as before).
 */
export function inputIssue(deps: Pick<EngineDeps, 'registry'>, target: AnyImportTarget, cells: FieldCells, steps: readonly ImportStep[]): ImportIssue | null {
  const fields = new Map(target.meta.fields.map((f) => [f.key, f]));
  for (const st of steps) {
    const input = typeof st.input === 'function' ? st.knownInput : st.input;
    if (input === undefined) continue;
    const entry = deps.registry.get(st.op);
    if (!entry) continue;
    const r = entry.op.input.safeParse(input);
    if (r.success) continue;
    const issue = r.error.issues[0] as ZodIssueLike | undefined;
    if (!issue) return null;
    // A nested barcode's "code" belongs to the barcode column, even when the product also maps a code.
    const root = issue.path[0];
    const path = typeof root === 'string' && target.inputFields?.[root] ? issue.path : [...issue.path].reverse();
    for (const seg of path) {
      if (typeof seg !== 'string') continue;
      const key = target.inputFields?.[seg] ?? (fields.has(seg) ? seg : null);
      const f = key ? fields.get(key) : undefined;
      if (!f || !(key! in cells)) continue;
      const reason = schemaReason(issue, valueAt(input, issue.path));
      return { code: 'invalid_input', params: { field: f.labelFr, value: shownValue(cells[key!]), ...(reason ? { reason } : {}) } };
    }
    return null;
  }
  return null;
}

/** One line: parse -> file issue -> already imported -> already in the ERP -> its steps + its key, in a savepoint. */
async function processLine(c: ChunkCtx, p: Parsed): Promise<ImportLineResult> {
  const { tx, target, phase } = c;
  const meta = target.meta;
  const { row, cells, parsed } = p;
  if (phase === 'run' && row.checkedRefusal) return { line: row.line, status: 'error', code: row.checkedRefusal.code, params: row.checkedRefusal.params ?? null };
  const refused = (issue: ImportIssue): ImportLineResult => ({ line: row.line, status: 'error', code: issue.code, params: maskParams(meta, cells, issue.params) });
  if (!parsed.ok && skipped(parsed.issues[0]?.code)) return skipResult(meta, p, phase, parsed.issues[0]!);
  if (!parsed.ok) return refused(parsed.issues[0] ?? { code: 'invalid_value' });
  const fileIssue = c.fileIssues.get(row.line);
  if (fileIssue) return refused(fileIssue);
  const key = parsed.key;
  const warnings = masks(meta, cells, parsed.warnings);
  const first = warnings[0];
  const notice = (status: 'already_imported' | 'exists', targetId: string | null): ImportLineResult => {
    // "existe déjà : <nom>" when the target can tell what it found (same ICE, another name)
    const raw = status === 'exists' && targetId && target.existingNote ? target.existingNote(parsed.record, c.lookups, targetId) : null;
    const note = raw ? { code: raw.code, params: maskParams(meta, cells, raw.params) } : null;
    return phase === 'check'
      ? { line: row.line, status: 'warning', code: status, params: note?.params ?? null, key, targetId, warnings }
      : { line: row.line, status, key, targetId, warnings, code: note?.code ?? first?.code ?? null, params: note ? note.params : (first?.params ?? null) };
  };

  const known = c.refs.get(key);
  if (known) return notice('already_imported', known);

  const claim = async (id: string) => {
    const r = (await tx.run(OPS.claim, { jobId: c.head.id, entity: target.entity, key, targetId: id })) as { claimed: boolean };
    if (!r.claimed) throw new UndoLine('already_imported');
  };

  const existingId = target.existing(parsed.record, c.lookups);
  if (existingId) {
    // linked: the key is recorded so the next file says already_imported; the record is never changed
    const a = await tx.attempt(() => claim(existingId));
    if (!a.ok) return a.code === 'already_imported' ? notice('already_imported', null) : refused({ code: a.code });
    return notice('exists', existingId);
  }

  const steps = target.steps(parsed.record, c.lookups, c.options);
  const bad = inputIssue(c.deps, target, cells, steps);
  if (bad) return refused(bad);
  const outcome = target.outcome ? target.outcome(parsed.record, c.lookups, c.options) : 'created';
  const a = await tx.attempt(async () => {
    const outputs = await runSteps(tx, c.deps, steps);
    const id = target.recordId ? target.recordId(outputs, parsed.record, c.options) : firstId(outputs);
    if (!id) throw new Error(`import target ${meta.key}: no record id`);
    await claim(id);
    return { id, outputs };
  });
  if (!a.ok) {
    if (a.sqlstate) c.deps.log({ jobId: c.head.id, line: row.line, sqlstate: a.sqlstate }, 'import_line_data_error');
    return a.code === 'already_imported' ? notice('already_imported', null) : refused({ code: a.code });
  }
  target.rememberWrites?.(parsed.record, c.lookups, a.value.outputs);
  const info = parsed.info ? { code: parsed.info.code, params: maskParams(meta, cells, parsed.info.params) } : null;
  const base = { line: row.line, key, warnings, code: first?.code ?? null, params: first?.params ?? null,
    ...(target.verifiedAmount ? { amountCentimes: target.verifiedAmount(parsed.record) } : {}),
  };
  if (phase === 'check') {
    return { ...base, status: warnings.length ? 'warning' : 'ok', info: outcome === 'updated' ? { code: 'will_update', params: null } : info };
  }
  return { ...base, status: outcome, targetId: a.value.id, info };
}

/** Whole-file mode (fileSteps): line checks, then the file's steps once and its key claimed once. */
async function processWhole(c: ChunkCtx, list: Parsed[]): Promise<ImportLineResult[]> {
  const { tx, target, phase, head } = c;
  const meta = target.meta;
  const lineResults = list.map((p): ImportLineResult | null => {
    const issue = !p.parsed.ok ? (p.parsed.issues[0] ?? { code: 'invalid_value' }) : c.fileIssues.get(p.row.line);
    if (issue && skipped(issue.code)) return skipResult(meta, p, phase, issue);
    return issue ? { line: p.row.line, status: 'error', code: issue.code, params: maskParams(meta, p.cells, issue.params) } : null;
  });
  const valid = list.filter((_, i) => lineResults[i] === null);
  // footer and empty lines are neither a record nor a refusal: the file is judged without them
  const footers = lineResults.filter((r) => skipped(r?.code)).length;
  const allLines = (status: 'ok' | 'created' | 'already_imported' | 'error' | 'warning', extra: Partial<ImportLineResult> = {}) =>
    list.map((p, i): ImportLineResult => {
      const own = lineResults[i];
      if (own) return own;
      const warnings = p.parsed.ok ? masks(meta, p.cells, p.parsed.warnings) : [];
      const s = status === 'ok' && warnings.length ? 'warning' : status;
      return { line: p.row.line, status: s, key: p.parsed.ok ? p.parsed.key : null, warnings, code: warnings[0]?.code ?? null, params: warnings[0]?.params ?? null, ...extra };
    });
  if (valid.length + footers < list.length || valid.length === 0) return allLines('ok');
  if (!target.fileKey) throw new Error(`import target ${meta.key}: fileSteps without fileKey`);
  const lines = okLines(head, valid);
  const fileKey = target.fileKey(lines, c.options);
  const known = c.refs.get(fileKey);
  const notice = (targetId: string | null) => allLines(phase === 'check' ? 'warning' : 'already_imported', { code: 'already_imported', targetId });
  if (known) return notice(known);
  const steps = target.fileSteps!(lines, c.lookups, c.options);
  const a = await tx.attempt(async () => {
    const outputs = await runSteps(tx, c.deps, steps);
    const id = target.fileRecordId ? target.fileRecordId(outputs, lines, c.options) : firstId(outputs);
    if (!id) throw new Error(`import target ${meta.key}: no file record id`);
    const r = (await tx.run(OPS.claim, { jobId: head.id, entity: target.entity, key: fileKey, targetId: id })) as { claimed: boolean };
    if (!r.claimed) throw new UndoLine('already_imported');
    return id;
  });
  if (!a.ok) {
    if (a.code === 'already_imported') return notice(null);
    if (a.sqlstate) c.deps.log({ jobId: head.id, sqlstate: a.sqlstate }, 'import_file_data_error');
    return allLines('error', { code: a.code, params: null, warnings: [] });
  }
  return phase === 'check' ? allLines('ok') : allLines('created', { targetId: a.value });
}

type FileIssue = { line: number; code: string; params?: Record<string, string | number | null> };
type WorkOut = { replay: ImportChunkState | null; results: ImportLineResult[]; fileIssues: FileIssue[] | null; state?: ImportChunkState };

/** Thrown out of an all-or-nothing run to roll the whole file back; carries the lines' outcome. */
class FileRefused extends Error {
  constructor(readonly results: ImportLineResult[]) {
    super('file_refused');
  }
}

/** afterRun's refusal on a chunk's results: the issue on the first line, every other line blocked. */
function refusedByAfterRun(results: ImportLineResult[], issue: { code: string; params: Record<string, string | number | null> | null }): ImportLineResult[] {
  const first = results.findIndex((r) => !skipped(r.code));
  return results.map((r, i): ImportLineResult =>
    i === first
      ? { line: r.line, status: 'error', code: issue.code, params: issue.params, key: r.key ?? null }
      : r.status === 'error' || skipped(r.code)
        ? r
        : { line: r.line, status: 'warning', code: 'blocked_by_other_line', key: r.key ?? null, warnings: r.warnings ?? null },
  );
}

async function chunk(deps: EngineDeps, token: string, jobId: string, phase: 'check' | 'run', fromRow: number, mappingHash: string | null): Promise<ImportChunkAnswer> {
  const { head, target, options } = await loadJob(deps, token, jobId);
  const hash = mappingHash ?? head.mappingHash!;
  const wholeFile = Boolean(target.fileSteps) && !target.meta.partial;
  if (phase === 'run' && !target.meta.partial && (head.counts.error ?? 0) > 0) throw new ApiError(409, 'invalid_transition');
  const expectedTotal = target.expectedTotal?.(options);
  if (phase === 'run' && head.status === 'checked' && expectedTotal !== undefined && head.summary?.eligibleTotalCentimes !== expectedTotal) {
    throw new ApiError(409, 'totals_mismatch');
  }
  const size = wholeFile || (phase === 'run' && expectedTotal !== undefined) ? head.rowCount : chunkSize(target.meta, head.rowCount, phase);
  const gate = phase === 'check' ? IMPORT_GATES.check : IMPORT_GATES.run;

  const work = async (tx: BatchTx): Promise<WorkOut> => {
    const permissions = await permissionsOf(tx);
    checkMapping(target.meta, head.mapping, head.headers.length, permissions);
    const begin = (await tx.run(OPS.begin, { jobId, target: head.target, phase, fromRow, size, mappingHash: hash })) as ImportChunkState & { rows: Row[] };
    if (begin.replay) return { replay: { ...begin, ...(head.summary ? { summary: head.summary } : {}) }, results: [], fileIssues: null };
    const ctxL = lookupContext(tx, deps, permissions);
    const firstCheck = phase === 'check' && fromRow === 0;
    // the whole file when a hook needs it (prepare), or for the whole-file checks of a test's first chunk
    const all = begin.rows.length < head.rowCount && (target.prepare || firstCheck) ? ((await tx.run(OPS.cells, { jobId })) as Row[]) : null;
    const inChunk = new Set(begin.rows.map((r) => r.line));
    const lookupRows = target.meta.key === 'items' ? (all ?? begin.rows).map((r) => fieldCells(head.mapping, r.cells)) : undefined;
    let lookups = await target.lookups(ctxL, options, lookupRows);
    const parseAll = (l: unknown): Parsed[] => prepared(target, head, parseRows(target, head, all ?? begin.rows, l, options), l, options);
    let parsedAll = parseAll(lookups);
    let slice = parsedAll.filter((p) => inChunk.has(p.row.line));
    // writes needed once before the lines (T2: missing units), then everything read again
    if (target.beforeLines) {
      const pre = target.beforeLines(okLines(head, slice), lookups, options);
      if (pre.length > 0) {
        const a = await tx.attempt(() => runSteps(tx, deps, pre));
        if (!a.ok) throw new ApiError(a.status, a.code as never);
        lookups = await target.lookups(ctxL, options, lookupRows);
        parsedAll = parseAll(lookups);
        slice = parsedAll.filter((p) => inChunk.has(p.row.line));
      }
    }
    let fileIssues: FileIssue[] | null = null;
    if (firstCheck) {
      const cellsByLine = new Map(parsedAll.map((p) => [fileLine(p.row.line, head.headerRow), p.cells]));
      fileIssues = target.fileChecks(okLines(head, parsedAll), options).map((x) => {
        const params = maskParams(target.meta, cellsByLine.get(x.line) ?? {}, x.issue.params);
        return { line: x.line - head.headerRow + 1, code: x.issue.code, ...(params ? { params } : {}) };
      });
    }
    const issues = new Map<number, ImportIssue>();
    for (const i of fileIssues ?? head.fileIssues) issues.set(i.line, { code: i.code, ...(i.params ? { params: i.params } : {}) });
    // keys already recorded by an earlier file (one query per chunk); whole-file mode: the file's key
    const keys = slice.flatMap((p) => (p.parsed.ok ? [p.parsed.key] : []));
    if (wholeFile && target.fileKey && keys.length === slice.length && keys.length > 0) keys.push(target.fileKey(okLines(head, slice), options));
    const found = keys.length ? ((await tx.run(OPS.refs, { entity: target.entity, keys: [...new Set(keys)] })) as { key: string; targetId: string }[]) : [];
    const ctx: ChunkCtx = { tx, deps, target, head, options, lookups, phase, refs: new Map(found.map((f) => [f.key, f.targetId])), fileIssues: issues };
    let results: ImportLineResult[] = [];
    if (wholeFile) results = await processWhole(ctx, slice);
    else for (const p of slice) results.push(await processLine(ctx, p));
    // the last word, in the transaction of the chunk that ends the file
    if (target.afterRun && fromRow + begin.rows.length === head.rowCount && !results.some(blocking)) {
      const done = new Set(results.filter((r) => r.status !== 'error' && !skipped(r.code)).map((r) => r.line));
      const issue = await target.afterRun(ctxL, okLines(head, slice.filter((p) => done.has(p.row.line))), options);
      if (issue) {
        const refusedResults = refusedByAfterRun(results, { code: issue.code, params: issue.params ? maskParams(target.meta, {}, issue.params) : null });
        if (phase === 'run') {
          if (!target.meta.partial) throw new FileRefused(refusedResults);
          throw new ApiError(409, issue.code as never);
        }
        results = refusedResults;
      }
    }
    if (phase === 'run') {
      if (!target.meta.partial && results.some(blocking)) throw new FileRefused(results);
      let state = (await tx.run(OPS.save, { jobId, phase, fromRow, mappingHash: hash, results })) as ImportChunkState;
      if (expectedTotal !== undefined && state.summary?.eligibleTotalCentimes !== expectedTotal) throw new ApiError(409, 'totals_mismatch');
      if (state.nextRow === state.rowCount) state = { ...((await tx.run(OPS.finish, { jobId })) as ImportChunkState), ...(state.summary ? { summary: state.summary } : {}) };
      return { replay: null, results, fileIssues: null, state };
    }
    return { replay: null, results, fileIssues };
  };

  let state: ImportChunkState;
  if (phase === 'check') {
    const out = await runBatch(deps.exec, token, gate, { target: head.target }, work, { commit: false, requireFullPlan: true, allowEntry: batchAllow(deps) });
    state = out.replay ?? ((await runOp(deps.exec, OPS.save, token, { jobId, phase, fromRow, mappingHash: hash, results: out.results, fileIssues: out.fileIssues })) as ImportChunkState);
  } else {
    try {
      const out = await runBatch(deps.exec, token, gate, { target: head.target }, work, { commit: true, requireFullPlan: true, allowEntry: batchAllow(deps) });
      state = out.replay ?? out.state!;
    } catch (e) {
      if (!(e instanceof FileRefused)) throw e;
      // all or nothing: nothing was written. The outcome is recorded as a check of the whole file, so
      // the job is checked with its errors and run stays refused until the file is fixed.
      const results = e.results.map((r): ImportLineResult =>
        skipped(r.code)
          ? { ...r, status: r.code === BLANK ? 'ok' : 'warning' }
          : r.status === 'error'
            ? r
            : { line: r.line, status: 'warning', code: 'blocked_by_other_line', key: r.key ?? null, warnings: r.warnings ?? null },
      );
      state = (await runOp(deps.exec, OPS.save, token, { jobId, phase: 'check', fromRow: 0, mappingHash: hash, results, fileIssues: head.fileIssues })) as ImportChunkState;
    }
  }
  const done = phase === 'check' ? state.status === 'checked' : state.status === 'done';
  deps.log({ jobId, target: head.target, phase, fromRow, nextRow: state.nextRow, rowCount: state.rowCount, counts: state.counts, replay: state.replay }, 'import_chunk');
  if (phase === 'run') return { ...state, done };
  const notes = fileNotes(head);
  if (done && expectedTotal !== undefined) notes.push(...openingTotalNote(state.summary?.eligibleTotalCentimes, expectedTotal));
  return { ...state, done, fileNotes: notes };
}

/** Warnings about the whole file and its mapping, from the job head (S2-2: TTC read as the open amount). */
export function fileNotes(head: Pick<ImportJobHead, 'target' | 'headers' | 'mapping'>): ImportFileNote[] {
  const ttc = openAmountWarning(head.target, head.headers, head.mapping);
  const notes: ImportFileNote[] = ttc ? [{ code: 'open_amount_is_ttc', params: ttc }] : [];
  if (openFileUnchecked(head.target, head.mapping)) notes.push({ code: 'open_file_unchecked', params: null });
  return notes;
}

/** One check chunk (dry run): `fromRow` 0 (re)starts the test. */
export function checkChunk(deps: EngineDeps, token: string, jobId: string, fromRow: number): Promise<ImportChunkAnswer> {
  return chunk(deps, token, jobId, 'check', fromRow, null);
}

/** One run chunk (fresh PIN): only after a complete check with the same mapping hash. */
export function runChunk(deps: EngineDeps, token: string, jobId: string, fromRow: number, mappingHash: string): Promise<ImportChunkAnswer> {
  return chunk(deps, token, jobId, 'run', fromRow, mappingHash);
}

type ReportLine = {
  line: number;
  status: string;
  code: string | null;
  params: Record<string, string | number | null> | null;
  warnings: { code: string; params?: Record<string, string | number | null> | null }[];
  cells: Cell[] | null;
};

/**
 * The refused-lines file (BUG-3, BUG-12): ONLY the refused lines (a skipped footer line is not one),
 * each with its cells as the author typed them, in the MAPPED columns of the file, file order — so he
 * can fix them and send the file again (the route adds the reason column). Author only (imports.head /
 * imports.rows answer not_found to anyone else). The cells are the stored ones, unmasked: imports.cells
 * while the job is open, imports.refused_cells once it has ended (0196: the author's refused lines, kept
 * until the 24 h purge; none after it, or for a cancelled job).
 */
export async function reportLines(deps: EngineDeps, token: string, jobId: string): Promise<{ target: AnyImportTarget; headers: string[]; fileName: string; lines: ReportLine[] }> {
  const head = (await runOp(deps.exec, OPS.head, token, { jobId })) as ImportJobHead;
  const target = targetOf(deps, head.target);
  const open = !head.cellsPurged && !['done', 'cancelled', 'expired'].includes(head.status);
  return runBatch(
    deps.exec,
    token,
    IMPORT_GATES.read,
    { target: head.target },
    async (tx) => {
      const lines: ReportLine[] = [];
      const columns = [...new Set(Object.values(head.mapping).filter((c): c is number => typeof c === 'number'))].sort((a, b) => a - b);
      const raw = new Map(((await tx.run(open ? OPS.cells : OPS.refused, { jobId })) as Row[]).map((r) => [r.line, r.cells]));
      for (let offset = 0; offset < head.rowCount; offset += 200) {
        const page = (await tx.run(OPS.rows, { jobId, onlyErrors: true, offset, limit: 200 })) as { total: number; rows: ReportLine[] };
        for (const r of page.rows) {
          if (r.status !== 'error' || skipped(r.code)) continue;
          // imports.rows gives the file's line; imports.cells / imports.refused_cells the staged one
          const own = raw.get(r.line - head.headerRow + 1) ?? null;
          lines.push({ ...r, cells: own === null || own === undefined ? null : columns.map((c) => own[c] ?? null) });
        }
        if (offset + 200 >= page.total) break;
      }
      return { target, headers: columns.map((c) => head.headers[c] ?? ''), fileName: head.fileName, lines };
    },
    { commit: false, allowEntry: batchAllow(deps) },
  );
}
