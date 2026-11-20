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
  maskCells,
  maskHeader,
  type ImportChunkAnswer,
  type ImportChunkState,
  type ImportJobHead,
  type ImportLineResult,
  type ImportUploadAnswer,
} from '@erp/contract';
import { ApiError } from '../errors.js';
import { runBatch, runOp, UndoLine, type BatchTx, type ExecDeps, type GateOp } from '../executor.js';
import type { RegistryEntry } from '../op-registry.js';
import { INTERNAL_REGISTRY, REGISTRY } from '../registry/index.js';
import { checkMapping, chunkSize, cleanFileName, fieldCells, fileLine, maskedPersonalFields, maskParams, suggestMapping } from './jobs.js';
import type { ParsedSheet } from './parse.js';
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
  stageRows: internal('imports.stage_rows'),
  head: internal('imports.head'),
  cells: internal('imports.cells'),
  begin: internal('imports.chunk_begin'),
  save: internal('imports.chunk_save'),
  finish: internal('imports.finish'),
  claim: internal('imports.ref_claim'),
  refs: internal('imports.refs_find'),
  rows: internal('imports.rows'),
  targets: internal('imports.targets'),
  permissions: internal('me.permissions'),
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

/** Before the body: data.import, limits, plan full, pack (on the target). */
export async function precheckUpload(deps: EngineDeps, token: string, id: string, target: string): Promise<void> {
  targetOf(deps, target);
  await runOp(deps.exec, OPS.precheck, token, { id, target }, { requireFullPlan: true });
}

/** Stages a parsed file as job `id` (an upload retry with the same id and file answers the same job). */
export async function stageUpload(
  deps: EngineDeps,
  token: string,
  q: { id: string; target: string; name?: string | undefined },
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
      const r = (await tx.run(OPS.stage, {
        id: q.id,
        target: q.target,
        fileName: cleanFileName(q.name, sheet.format),
        sha256,
        format: sheet.format,
        sheetName: sheet.sheetName,
        encoding: sheet.encoding,
        headers,
        rowCount: sheet.rows.length,
        headerRow: sheet.headerRow,
      })) as { created: boolean; staged: number };
      if (r.created) {
        for (let i = 0; i < sheet.rows.length; i += STAGE_SLICE) {
          await tx.run(OPS.stageRows, { jobId: q.id, firstLine: i + 2, rows: sheet.rows.slice(i, i + STAGE_SLICE) });
        }
      }
      return { created: r.created, permissions: await permissionsOf(tx) };
    },
    { commit: true, requireFullPlan: true, allowEntry: batchAllow(deps) },
  );
  const { suggested, missing, unused } = suggestMapping(target.meta, headers, permissions);
  deps.log({ jobId: q.id, target: q.target, format: sheet.format, rows: sheet.rows.length, columns: sheet.headers.length, created }, 'import_uploaded');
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
type Row = { line: number; cells: Cell[] };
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
      // a target reads through the caller's public ops only, never the import bookkeeping
      const e = op.startsWith('imports.') ? undefined : deps.registry.get(op);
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

/** Parses staged lines: a masked personal value is refused before the target sees it. */
function parseRows(target: AnyImportTarget, head: ImportJobHead, rows: readonly Row[], lookups: unknown, options: unknown): Parsed[] {
  return rows.map((row) => {
    const cells = fieldCells(head.mapping, row.cells);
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

/** One line: parse -> file issue -> already imported -> already in the ERP -> its steps + its key, in a savepoint. */
async function processLine(c: ChunkCtx, p: Parsed): Promise<ImportLineResult> {
  const { tx, target, phase } = c;
  const meta = target.meta;
  const { row, cells, parsed } = p;
  const refused = (issue: ImportIssue): ImportLineResult => ({ line: row.line, status: 'error', code: issue.code, params: maskParams(meta, cells, issue.params) });
  if (!parsed.ok) return refused(parsed.issues[0] ?? { code: 'invalid_value' });
  const fileIssue = c.fileIssues.get(row.line);
  if (fileIssue) return refused(fileIssue);
  const key = parsed.key;
  const warnings = masks(meta, cells, parsed.warnings);
  const first = warnings[0];
  const notice = (status: 'already_imported' | 'exists', targetId: string | null): ImportLineResult =>
    phase === 'check'
      ? { line: row.line, status: 'warning', code: status, key, targetId, warnings }
      : { line: row.line, status, key, targetId, warnings, code: first?.code ?? null, params: first?.params ?? null };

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
  const outcome = target.outcome ? target.outcome(parsed.record, c.lookups, c.options) : 'created';
  const a = await tx.attempt(async () => {
    const outputs = await runSteps(tx, c.deps, steps);
    const id = target.recordId ? target.recordId(outputs, parsed.record, c.options) : firstId(outputs);
    if (!id) throw new Error(`import target ${meta.key}: no record id`);
    await claim(id);
    return id;
  });
  if (!a.ok) {
    if (a.sqlstate) c.deps.log({ jobId: c.head.id, line: row.line, sqlstate: a.sqlstate }, 'import_line_data_error');
    return a.code === 'already_imported' ? notice('already_imported', null) : refused({ code: a.code });
  }
  const info = parsed.info ? { code: parsed.info.code, params: maskParams(meta, cells, parsed.info.params) } : null;
  const base = { line: row.line, key, warnings, code: first?.code ?? null, params: first?.params ?? null };
  if (phase === 'check') {
    return { ...base, status: warnings.length ? 'warning' : 'ok', info: outcome === 'updated' ? { code: 'will_update', params: null } : info };
  }
  return { ...base, status: outcome, targetId: a.value, info };
}

/** Whole-file mode (fileSteps): line checks, then the file's steps once and its key claimed once. */
async function processWhole(c: ChunkCtx, list: Parsed[]): Promise<ImportLineResult[]> {
  const { tx, target, phase, head } = c;
  const meta = target.meta;
  const lineResults = list.map((p): ImportLineResult | null => {
    const issue = !p.parsed.ok ? (p.parsed.issues[0] ?? { code: 'invalid_value' }) : c.fileIssues.get(p.row.line);
    return issue ? { line: p.row.line, status: 'error', code: issue.code, params: maskParams(meta, p.cells, issue.params) } : null;
  });
  const valid = list.filter((_, i) => lineResults[i] === null);
  const allLines = (status: 'ok' | 'created' | 'already_imported' | 'error' | 'warning', extra: Partial<ImportLineResult> = {}) =>
    list.map((p, i): ImportLineResult => {
      const own = lineResults[i];
      if (own) return own;
      const warnings = p.parsed.ok ? masks(meta, p.cells, p.parsed.warnings) : [];
      const s = status === 'ok' && warnings.length ? 'warning' : status;
      return { line: p.row.line, status: s, key: p.parsed.ok ? p.parsed.key : null, warnings, code: warnings[0]?.code ?? null, params: warnings[0]?.params ?? null, ...extra };
    });
  if (valid.length < list.length || valid.length === 0) return allLines('ok');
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
  return results.map((r, i): ImportLineResult =>
    i === 0 ? { line: r.line, status: 'error', code: issue.code, params: issue.params, key: r.key ?? null } : r.status === 'error' ? r : { line: r.line, status: 'warning', code: 'blocked_by_other_line', key: r.key ?? null, warnings: r.warnings ?? null },
  );
}

async function chunk(deps: EngineDeps, token: string, jobId: string, phase: 'check' | 'run', fromRow: number, mappingHash: string | null): Promise<ImportChunkAnswer> {
  const { head, target, options } = await loadJob(deps, token, jobId);
  const hash = mappingHash ?? head.mappingHash!;
  const wholeFile = Boolean(target.fileSteps) && !target.meta.partial;
  if (phase === 'run' && !target.meta.partial && (head.counts.error ?? 0) > 0) throw new ApiError(409, 'invalid_transition');
  const size = wholeFile ? head.rowCount : chunkSize(target.meta, head.rowCount, phase);
  const gate = phase === 'check' ? IMPORT_GATES.check : IMPORT_GATES.run;

  const work = async (tx: BatchTx): Promise<WorkOut> => {
    const permissions = await permissionsOf(tx);
    checkMapping(target.meta, head.mapping, head.headers.length, permissions);
    const begin = (await tx.run(OPS.begin, { jobId, target: head.target, phase, fromRow, size, mappingHash: hash })) as ImportChunkState & { rows: Row[] };
    if (begin.replay) return { replay: begin, results: [], fileIssues: null };
    const ctxL = lookupContext(tx, deps, permissions);
    const firstCheck = phase === 'check' && fromRow === 0;
    // the whole file when a hook needs it (prepare), or for the whole-file checks of a test's first chunk
    const all = target.prepare || firstCheck ? ((await tx.run(OPS.cells, { jobId })) as Row[]) : null;
    const inChunk = new Set(begin.rows.map((r) => r.line));
    let lookups = await target.lookups(ctxL, options);
    const parseAll = (l: unknown): Parsed[] => prepared(target, head, parseRows(target, head, all ?? begin.rows, l, options), l, options);
    let parsedAll = parseAll(lookups);
    let slice = parsedAll.filter((p) => inChunk.has(p.row.line));
    // writes needed once before the lines (T2: missing units), then everything read again
    if (target.beforeLines) {
      const pre = target.beforeLines(okLines(head, slice), lookups, options);
      if (pre.length > 0) {
        const a = await tx.attempt(() => runSteps(tx, deps, pre));
        if (!a.ok) throw new ApiError(a.status, a.code as never);
        lookups = await target.lookups(ctxL, options);
        parsedAll = parseAll(lookups);
        slice = parsedAll.filter((p) => inChunk.has(p.row.line));
      }
    }
    let fileIssues: FileIssue[] | null = null;
    if (firstCheck) {
      fileIssues = target.fileChecks(okLines(head, parsedAll), options).map((x) => {
        const p = parsedAll.find((q) => fileLine(q.row.line, head.headerRow) === x.line);
        const params = maskParams(target.meta, p?.cells ?? {}, x.issue.params);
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
    if (target.afterRun && fromRow + begin.rows.length === head.rowCount && !results.some((r) => r.status === 'error')) {
      const done = new Set(results.filter((r) => r.status !== 'error').map((r) => r.line));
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
      if (!target.meta.partial && results.some((r) => r.status === 'error')) throw new FileRefused(results);
      let state = (await tx.run(OPS.save, { jobId, phase, fromRow, mappingHash: hash, results })) as ImportChunkState;
      if (state.nextRow === state.rowCount) state = (await tx.run(OPS.finish, { jobId })) as ImportChunkState;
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
        r.status === 'error' ? r : { line: r.line, status: 'warning', code: 'blocked_by_other_line', key: r.key ?? null, warnings: r.warnings ?? null },
      );
      state = (await runOp(deps.exec, OPS.save, token, { jobId, phase: 'check', fromRow: 0, mappingHash: hash, results, fileIssues: head.fileIssues })) as ImportChunkState;
    }
  }
  const done = phase === 'check' ? state.status === 'checked' : state.status === 'done';
  deps.log({ jobId, target: head.target, phase, fromRow, nextRow: state.nextRow, rowCount: state.rowCount, counts: state.counts, replay: state.replay }, 'import_chunk');
  return { ...state, done };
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

/** The refused and warned lines for the report file: headers, then each line's cells (masked), file line and every message. */
export async function reportLines(deps: EngineDeps, token: string, jobId: string): Promise<{ target: AnyImportTarget; headers: string[]; fileName: string; lines: ReportLine[] }> {
  // the report carries the MAPPED columns only (enough to fix and send again), in file order
  const head = (await runOp(deps.exec, OPS.head, token, { jobId })) as ImportJobHead;
  const target = targetOf(deps, head.target);
  return runBatch(
    deps.exec,
    token,
    IMPORT_GATES.read,
    { target: head.target },
    async (tx) => {
      const lines: ReportLine[] = [];
      const columns = [...new Set(Object.values(head.mapping).filter((c): c is number => typeof c === 'number'))].sort((a, b) => a - b);
      for (let offset = 0; offset < head.rowCount; offset += 200) {
        const page = (await tx.run(OPS.rows, { jobId, onlyErrors: false, offset, limit: 200 })) as { rows: ReportLine[] };
        // masked again with the target's own field list (imports.rows masks from the contract catalogue)
        for (const r of page.rows) {
          if (r.status === 'error' || r.status === 'warning' || r.warnings.length > 0) {
            const masked = r.cells === null ? null : maskCells(target.meta, head.mapping, r.cells, head.headers);
            lines.push({ ...r, cells: masked === null ? null : columns.map((c) => masked[c] ?? null) });
          }
        }
      }
      return { target, headers: columns.map((c) => head.headers[c] ?? ''), fileName: head.fileName, lines };
    },
    { commit: false, allowEntry: batchAllow(deps) },
  );
}
