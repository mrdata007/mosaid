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
import type { AnyImportTarget, ImportIssue, LookupContext } from './targets/types.js';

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
  const created = await runBatch(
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
        headers: sheet.headers,
        rowCount: sheet.rows.length,
        headerRow: sheet.headerRow,
      })) as { created: boolean; staged: number };
      if (r.created) {
        for (let i = 0; i < sheet.rows.length; i += STAGE_SLICE) {
          await tx.run(OPS.stageRows, { jobId: q.id, firstLine: i + 2, rows: sheet.rows.slice(i, i + STAGE_SLICE) });
        }
      }
      return r.created;
    },
    { commit: true, requireFullPlan: true, allowEntry: batchAllow(deps) },
  );
  const { suggested, missing, unused } = suggestMapping(target.meta, sheet.headers);
  deps.log({ jobId: q.id, target: q.target, format: sheet.format, rows: sheet.rows.length, columns: sheet.headers.length, created }, 'import_uploaded');
  return {
    id: q.id,
    target: q.target,
    format: sheet.format,
    sheetName: sheet.sheetName,
    encoding: sheet.encoding,
    headers: sheet.headers,
    rowCount: sheet.rows.length,
    sample: sheet.rows.slice(0, 5).map((c) => maskCells(target.meta, suggested, c)),
    suggested,
    missing,
    unused,
  };
}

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

/** Parses every line of the file and runs the target's whole-file rules (file lines in, staged lines out). */
function wholeFileIssues(c: Omit<ChunkCtx, 'fileIssues' | 'refs'>, lines: readonly { line: number; cells: (string | number | boolean | null)[] }[]) {
  const parsed: { line: number; record: unknown; key: string }[] = [];
  for (const l of lines) {
    const p = c.target.parseRow(fieldCells(c.head.mapping, l.cells), c.lookups, c.options);
    if (p.ok) parsed.push({ line: fileLine(l.line, c.head.headerRow), record: p.record, key: p.key });
  }
  return c.target.fileChecks(parsed, c.options).map((x) => {
    const cells = fieldCells(c.head.mapping, lines.find((l) => fileLine(l.line, c.head.headerRow) === x.line)?.cells ?? []);
    const params = maskParams(c.target.meta, cells, x.issue.params);
    return { line: x.line - c.head.headerRow + 1, code: x.issue.code, ...(params ? { params } : {}) };
  });
}

/** One line: parse -> file issue -> already imported -> already in the ERP -> its steps + its key, in a savepoint. */
async function processLine(c: ChunkCtx, row: { line: number; cells: (string | number | boolean | null)[] }): Promise<ImportLineResult> {
  const { tx, target, phase } = c;
  const meta = target.meta;
  const cells = fieldCells(c.head.mapping, row.cells);
  const refused = (issue: ImportIssue): ImportLineResult => ({ line: row.line, status: 'error', code: issue.code, params: maskParams(meta, cells, issue.params) });
  const masked = maskedPersonalFields(meta, cells);
  if (masked.length > 0) return refused({ code: 'masked_value', params: { field: meta.fields.find((f) => f.key === masked[0])?.labelFr ?? masked[0]! } });
  const parsed = target.parseRow(cells, c.lookups, c.options);
  if (!parsed.ok) return refused(parsed.issues[0] ?? { code: 'invalid_value' });
  const fileIssue = c.fileIssues.get(row.line);
  if (fileIssue) return refused(fileIssue);
  const key = parsed.key;
  const warning = parsed.warnings?.[0];
  const notice = (status: 'already_imported' | 'exists', targetId: string | null): ImportLineResult =>
    phase === 'check' ? { line: row.line, status: 'warning', code: status, key, targetId } : { line: row.line, status, key, targetId };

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
  const a = await tx.attempt(async () => {
    const outputs: unknown[] = [];
    for (const s of steps) outputs.push(await tx.run(stepEntry(c.deps, s.op), s.input));
    const id = target.recordId ? target.recordId(outputs) : firstId(outputs);
    if (!id) throw new Error(`import target ${meta.key}: no record id`);
    await claim(id);
    return id;
  });
  if (!a.ok) {
    if (a.sqlstate) c.deps.log({ jobId: c.head.id, line: row.line, sqlstate: a.sqlstate }, 'import_line_data_error');
    return a.code === 'already_imported' ? notice('already_imported', null) : refused({ code: a.code });
  }
  const warn = warning ? { code: warning.code, params: maskParams(meta, cells, warning.params) } : { code: null, params: null };
  return phase === 'check'
    ? { line: row.line, status: warning ? 'warning' : 'ok', key, ...warn }
    : { line: row.line, status: 'created', key, targetId: a.value, ...warn };
}

type FileIssue = { line: number; code: string; params?: Record<string, string | number | null> };
type WorkOut = { replay: ImportChunkState | null; results: ImportLineResult[]; fileIssues: FileIssue[] | null; state?: ImportChunkState };

/** Thrown out of an all-or-nothing run to roll the whole file back; carries the lines' outcome. */
class FileRefused extends Error {
  constructor(readonly results: ImportLineResult[]) {
    super('file_refused');
  }
}

async function chunk(deps: EngineDeps, token: string, jobId: string, phase: 'check' | 'run', fromRow: number, mappingHash: string | null): Promise<ImportChunkAnswer> {
  const { head, target, options } = await loadJob(deps, token, jobId);
  const hash = mappingHash ?? head.mappingHash!;
  if (phase === 'run' && !target.meta.partial && (head.counts.error ?? 0) > 0) throw new ApiError(409, 'invalid_transition');
  const size = chunkSize(target.meta, head.rowCount, phase);
  const gate = phase === 'check' ? IMPORT_GATES.check : IMPORT_GATES.run;

  const work = async (tx: BatchTx): Promise<WorkOut> => {
    const permissions = await permissionsOf(tx);
    checkMapping(target.meta, head.mapping, head.headers.length, permissions);
    const begin = (await tx.run(OPS.begin, { jobId, target: head.target, phase, fromRow, size, mappingHash: hash })) as ImportChunkState & {
      rows: { line: number; cells: (string | number | boolean | null)[] }[];
    };
    if (begin.replay) return { replay: begin, results: [], fileIssues: null };
    const lookups = await target.lookups(lookupContext(tx, deps, permissions), options);
    const base = { tx, deps, target, head, options, lookups, phase };
    let fileIssues: FileIssue[] | null = null;
    if (phase === 'check' && fromRow === 0) {
      fileIssues = wholeFileIssues(base, (await tx.run(OPS.cells, { jobId })) as { line: number; cells: (string | number | boolean | null)[] }[]);
    }
    const issues = new Map<number, ImportIssue>();
    for (const i of fileIssues ?? head.fileIssues) issues.set(i.line, { code: i.code, ...(i.params ? { params: i.params } : {}) });
    // keys already recorded by an earlier file (one query per chunk)
    const keys: string[] = [];
    for (const r of begin.rows) {
      const p = target.parseRow(fieldCells(head.mapping, r.cells), lookups, options);
      if (p.ok) keys.push(p.key);
    }
    const found = keys.length ? ((await tx.run(OPS.refs, { entity: target.entity, keys: [...new Set(keys)] })) as { key: string; targetId: string }[]) : [];
    const ctx: ChunkCtx = { ...base, refs: new Map(found.map((f) => [f.key, f.targetId])), fileIssues: issues };
    const results: ImportLineResult[] = [];
    for (const r of begin.rows) results.push(await processLine(ctx, r));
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
        r.status === 'error' ? r : { line: r.line, status: 'warning', code: 'blocked_by_other_line', key: r.key ?? null },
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

/** The refused and warned lines for the report file: headers, then each line's cells (masked), file line and message code. */
export async function reportLines(
  deps: EngineDeps,
  token: string,
  jobId: string,
): Promise<{ target: AnyImportTarget; headers: string[]; fileName: string; lines: { line: number; status: string; code: string | null; params: Record<string, string | number | null> | null; cells: (string | number | boolean | null)[] | null }[] }> {
  const head = (await runOp(deps.exec, OPS.head, token, { jobId })) as ImportJobHead;
  const target = targetOf(deps, head.target);
  return runBatch(
    deps.exec,
    token,
    IMPORT_GATES.read,
    { target: head.target },
    async (tx) => {
      const lines: Awaited<ReturnType<typeof reportLines>>['lines'] = [];
      for (let offset = 0; offset < head.rowCount; offset += 200) {
        const page = (await tx.run(OPS.rows, { jobId, onlyErrors: false, offset, limit: 200 })) as { rows: (typeof lines)[number][] };
        // masked again with the target's own field list (imports.rows masks from the contract catalogue)
        for (const r of page.rows) {
          if (r.status === 'error' || r.status === 'warning') lines.push({ ...r, cells: r.cells === null ? null : maskCells(target.meta, head.mapping, r.cells) });
        }
      }
      return { target, headers: head.headers, fileName: head.fileName, lines };
    },
    { commit: false, allowEntry: batchAllow(deps) },
  );
}
