// An invented import server for the web tests (no API, no database): the import ops and the upload / check /
// run routes of ONE job, with the server's rules that the screen relies on — chunks of 100, a chunk sent again
// answers the stored state (replay), run needs the mapping hash and may answer pin_required, all-or-nothing
// targets refuse the whole file when a line is refused. Every op answer is parsed by the op's output schema.
import { importsCancel, importsGet, importsList, importsRows, importsSetMapping, importsTargets, type ImportJobStatus, type OpDef } from '@erp/contract';
import type { Answer, FixtureEntry, RouteFixtures } from '../../api/transport';
import type { TargetMeta } from './logic';

export const DEMO_JOB = '00000000-0000-4000-8000-00000000a001';
export const HASH = 'a'.repeat(64);

export const CUSTOMERS_META: TargetMeta = {
  key: 'customers',
  labelFr: 'Clients',
  pack: false,
  maxRows: 5000,
  partial: true,
  needs: ['partners.edit'],
  fields: [
    { key: 'name', labelFr: 'Nom', aliases: ['raison sociale', 'client'], required: true, kind: 'text', example: 'Client Exemple' },
    { key: 'ice', labelFr: 'ICE', aliases: ['identifiant commun'], kind: 'ice', example: '001234567000089' },
    { key: 'city', labelFr: 'Ville', aliases: ['localite'], kind: 'text', example: 'Fès' },
    { key: 'phone', labelFr: 'Téléphone', aliases: ['tel', 'gsm'], kind: 'phone', example: '0612345678' },
  ],
};

export interface ImportServerOptions {
  meta?: TargetMeta;
  jobId?: string;
  rows?: number;
  /** File lines (2 = first data line) the check refuses. */
  errorLines?: readonly number[];
  /** The job as the server holds it when the screen opens (null: not uploaded yet). */
  start?: {
    status: ImportJobStatus; nextRow: number; sheetName?: string; headerRow?: number;
    headers?: string[]; mapping?: Record<string, number | null>; options?: Record<string, unknown>;
  } | null;
  /** run fromRow values that answer 401 pin_required once (the PIN window passed mid-import). */
  pinAt?: readonly number[];
  /** Upload answers in turn before the real one (e.g. a network failure). */
  uploadFirst?: readonly Answer[];
  /** Check / run answers in turn before the real ones (e.g. no_session, forbidden_role). */
  checkFirst?: readonly Answer[];
  runFirst?: readonly Answer[];
  /** The workbook's sheets the upload answers (default one sheet "Feuil1"). */
  sheets?: { name: string; hidden: boolean; empty: boolean }[];
  /** Hidden columns the upload says it left out. */
  hiddenColumns?: string[];
  /** Codes of some lines at the check (line -> [status, code]): empty lines, footers, records already in Mosaid. */
  checkCodes?: Readonly<Record<number, readonly [string, string]>>;
}

type RowState = { line: number; status: string | null; code: string | null; params: Record<string, string | number | null> | null };

export function importServer(opts: ImportServerOptions = {}) {
  const meta = opts.meta ?? CUSTOMERS_META;
  const jobId = opts.jobId ?? DEMO_JOB;
  const rowCount = opts.rows ?? 300;
  const errors = new Set(opts.errorLines ?? [5]);
  const pinAt = new Set(opts.pinAt ?? []);
  const uploads = [...(opts.uploadFirst ?? [])];
  const checkFirst = [...(opts.checkFirst ?? [])];
  const runFirst = [...(opts.runFirst ?? [])];
  const headers = opts.start?.headers ?? ['Raison sociale', 'ICE', 'Ville', 'Remarque'];
  const cells = (i: number) => [`Client ${i + 1}`, String(1_000_000_000_000_00 + i).padStart(15, '0'), i % 2 ? 'Fès' : 'Rabat', null];
  const savedMapping: Record<string, number | null> = opts.start?.mapping ?? (opts.start ? { name: 0, ice: 1, city: 2 } : {});
  const job = {
    uploaded: opts.start !== null && opts.start !== undefined,
    status: (opts.start?.status ?? 'uploaded') as ImportJobStatus,
    nextRow: opts.start?.nextRow ?? 0,
    mapping: savedMapping,
    options: opts.start?.options ?? {},
    mappingHash: opts.start && opts.start.status !== 'uploaded' ? HASH : (null as string | null),
    /** The reading stored on the job (a re-pick on the same job changes it, 0222). */
    sheetName: opts.start?.sheetName ?? 'Feuil1',
    headerRow: opts.start?.headerRow ?? 1,
  };
  const rows: RowState[] = Array.from({ length: rowCount }, (_, i) => ({ line: i + 2, status: null, code: null, params: null }));
  if (opts.start) {
    const checked = opts.start.status === 'checked' || opts.start.status === 'importing' || opts.start.status === 'done' ? rowCount : opts.start.nextRow;
    for (let i = 0; i < checked; i++) rows[i] = checkLine(i);
    if (opts.start.status === 'importing' || opts.start.status === 'done') {
      const ran = opts.start.status === 'done' ? rowCount : opts.start.nextRow;
      for (let i = 0; i < ran; i++) rows[i] = runLine(i);
    }
  }
  const calls = { check: [] as number[], run: [] as number[], uploads: [] as string[] };

  function checkLine(i: number): RowState {
    const line = i + 2;
    const coded = opts.checkCodes?.[line];
    if (coded) return { line, status: coded[0], code: coded[1], params: null };
    return errors.has(line) ? { line, status: 'error', code: 'invalid_ice', params: null } : { line, status: 'ok', code: null, params: null };
  }
  function runLine(i: number): RowState {
    const line = i + 2;
    return errors.has(line) ? { line, status: 'error', code: 'invalid_ice', params: null } : { line, status: 'created', code: null, params: null };
  }
  // line 3 carries two warnings (the screen shows them all)
  const warningsOf = (line: number) =>
    line === 3
      ? [
          { code: 'ice_padded', params: { field: 'ICE', value: '000000000000003' } },
          { code: 'phone_padded', params: { field: 'Téléphone', value: '0612345678' } },
        ]
      : [];
  const counts = () => {
    const out: Record<string, number> = {};
    for (const r of rows) if (r.status) out[r.status] = (out[r.status] ?? 0) + 1;
    return out;
  };
  const resultSummary = () => {
    const check: Record<string, number> = {};
    let runSkipped = 0;
    for (const r of rows) {
      if ((r.status === 'ok' || r.status === 'warning') && r.code && ['exists', 'already_imported', 'blank_line', 'footer_skipped'].includes(r.code)) check[r.code] = (check[r.code] ?? 0) + 1;
      if (r.status === 'error' && (r.code === 'blank_line' || r.code === 'footer_skipped')) runSkipped++;
    }
    return { check, runSkipped, eligibleTotalCentimes: null };
  };
  const state = (replay: boolean, done: boolean) => ({ replay, status: job.status, nextRow: job.nextRow, rowCount, counts: counts(), done, ...(done ? { summary: resultSummary() } : {}) });
  const ok = (body: unknown): Answer => ({ status: 200, body });
  const fail = (status: number, code: string): Answer => ({ status, body: { code } });
  const op = <T extends OpDef>(def: T, answer: (input: Record<string, unknown>) => Answer): FixtureEntry => ({ op: def, answer: (input) => answer(input as Record<string, unknown>) });
  const data = <T extends OpDef>(def: T, value: unknown): Answer => ok({ data: def.output.parse(value) });

  const summary = () => ({
    id: jobId,
    target: meta.key,
    fileName: 'clients.xlsx',
    status: job.status,
    rowCount,
    nextRow: job.nextRow,
    counts: counts(),
    createdAt: '2026-11-19T13:05:00.000Z',
    createdAtText: '19/11/2026 14:05',
    mine: true,
  });

  const entries: FixtureEntry[] = [
    op(importsTargets, () => data(importsTargets, [meta])),
    op(importsGet, (input) => {
      if (input.jobId !== jobId || !job.uploaded) return fail(404, 'not_found');
      return data(importsGet, {
        ...summary(),
        format: 'xlsx',
        sheetName: job.sheetName,
        encoding: null,
        headers,
        mapping: job.mapping,
        options: job.options,
        summary: resultSummary(),
        mappingHash: job.mappingHash,
        fileIssues: [],
        sample: Array.from({ length: Math.min(5, rowCount) }, (_, i) => cells(i)),
        cellsPurged: job.status === 'done',
        headerRow: job.headerRow,
      });
    }),
    op(importsList, () => data(importsList, job.uploaded ? [summary()] : [])),
    op(importsRows, (input) => {
      const only = input.onlyErrors === true;
      const offset = Number(input.offset ?? 0);
      const limit = Number(input.limit ?? 100);
      const seen = rows.filter((r) => r.status !== null && (!only || r.status === 'error'));
      return data(importsRows, {
        total: seen.length,
        rows: seen.slice(offset, offset + limit).map((r) => ({ ...r, warnings: r.status === 'error' ? [] : warningsOf(r.line), info: null, cells: job.status === 'done' && r.status !== 'error' ? null : cells(r.line - 2) })),
      });
    }),
    op(importsSetMapping, (input) => {
      job.mapping = input.mapping as Record<string, number | null>;
      job.options = (input.options ?? {}) as Record<string, unknown>;
      job.mappingHash = HASH;
      job.status = 'mapped';
      job.nextRow = 0;
      for (const r of rows) Object.assign(r, { status: null, code: null, params: null });
      return data(importsSetMapping, { mappingHash: HASH });
    }),
    op(importsCancel, () => {
      job.status = 'cancelled';
      return data(importsCancel, { ok: true });
    }),
  ];

  const routes: RouteFixtures = {
    'POST /v1/imports': (body) => {
      calls.uploads.push(String((body as { query?: string }).query ?? ''));
      const first = uploads.shift();
      if (first) return first;
      const q = new URLSearchParams(String((body as { query?: string }).query ?? ''));
      if (q.get('repick') === '1' && (q.get('id') !== jobId || !job.uploaded)) return fail(404, 'not_found');
      job.uploaded = true;
      job.status = 'uploaded';
      job.sheetName = q.get('sheet') ?? job.sheetName;
      job.headerRow = Number(q.get('headerRow') ?? 1);
      job.mapping = {};
      job.mappingHash = null;
      return ok({
        id: jobId,
        target: meta.key,
        format: 'xlsx',
        sheetName: job.sheetName,
        encoding: null,
        headers,
        rowCount,
        sample: Array.from({ length: Math.min(5, rowCount) }, (_, i) => cells(i)),
        suggested: { name: 0, ice: 1, city: 2 },
        missing: [],
        unused: ['Remarque'],
        sheets: opts.sheets ?? [{ name: 'Feuil1', hidden: false, empty: false }],
        headerRow: job.headerRow,
        headerChoices: [
          { row: 1, text: 'Raison sociale · ICE · Ville · Remarque' },
          { row: 2, text: 'Client 1 · 100000000000000 · Rabat' },
        ],
        hiddenColumns: opts.hiddenColumns ?? [],
      });
    },
    [`POST /v1/imports/${jobId}/check`]: (body) => {
      const from = Number((body as { fromRow: number }).fromRow);
      calls.check.push(from);
      const early = checkFirst.shift();
      if (early) return early;
      if (from > 0 && from < job.nextRow) return ok(state(true, job.status === 'checked'));
      const end = Math.min(rowCount, from + 100);
      for (let i = from; i < end; i++) rows[i] = checkLine(i);
      if (from === 0) for (let i = end; i < rowCount; i++) Object.assign(rows[i]!, { status: null, code: null, params: null });
      job.nextRow = end;
      job.status = end === rowCount ? 'checked' : 'checking';
      return ok(state(false, job.status === 'checked'));
    },
    [`POST /v1/imports/${jobId}/run`]: (body) => {
      const b = body as { fromRow: number; mappingHash: string };
      calls.run.push(b.fromRow);
      const early = runFirst.shift();
      if (early) return early;
      if (b.mappingHash !== job.mappingHash) return fail(409, 'stale');
      if (pinAt.has(b.fromRow)) {
        pinAt.delete(b.fromRow);
        return fail(401, 'pin_required');
      }
      if (job.status === 'checked' && b.fromRow === 0) {
        job.status = 'importing';
        job.nextRow = 0;
      }
      if (job.status !== 'importing') return fail(409, 'invalid_transition');
      if (b.fromRow < job.nextRow) return ok(state(true, false));
      if (!meta.partial && rows.some((r) => r.status === 'error')) {
        job.status = 'checked';
        job.nextRow = rowCount;
        return ok(state(false, false));
      }
      const end = Math.min(rowCount, b.fromRow + 100);
      for (let i = b.fromRow; i < end; i++) rows[i] = runLine(i);
      job.nextRow = end;
      if (end === rowCount) job.status = 'done';
      return ok(state(false, job.status === 'done'));
    },
  };

  return { entries, routes, calls, job, jobId };
}
