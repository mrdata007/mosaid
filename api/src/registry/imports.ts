// Excel / CSV imports (0195, plan 2026-11-19 §5). Every statement needs data.import (the database
// checks it). Reads are fixed SELECTs under row security: a job for its author and the owner, its lines
// (they hold the file's cells) for the author only, a construction-pack target's job hidden while the
// pack is off (policy: app.import_job_visible). No cell of a job older than 24 h ever leaves, whether
// the hourly purge has run or not. Writes and the engine's steps are one app.import_* call
// each. Personal columns are masked here (maskCells, from the target's field list) before any cell
// leaves the API. The records themselves are made by the targets' own ops, never here.
import {
  IMPORT_TARGET_METAS,
  importsCancel,
  importsCells,
  importsExpireUnrun,
  importsChunkBegin,
  importsChunkSave,
  importsFinish,
  importsGet,
  importsHead,
  importsItemMatches,
  importsList,
  importsPrecheck,
  importsRefClaim,
  importsRefsFind,
  importsRefusedCells,
  importsRestage,
  importsRows,
  importsSetMapping,
  importsStage,
  importsStageRows,
  importsTargets,
  fold,
  maskCells,
  openAmountWarning,
  openFileUnchecked,
  partnersIndex,
  visibleTargets,
  type ImportCell,
  type ImportResultSummary,
} from '@erp/contract';
import { openingTotalNote } from '../imports/targets/open-items.js';
import { ApiError } from '../errors.js';
import { registerOp } from '../op-registry.js';
import { ok } from '../rows.js';

const IMPORT = { permission: 'data.import' } as const;
const v = (rows: Record<string, unknown>[]): never => (rows[0]?.v ?? null) as never;
type Mapping = Record<string, number | null>;
const mask = (target: string, mapping: Mapping, cells: ImportCell[], headers: string[]): ImportCell[] => maskCells(IMPORT_TARGET_METAS[target], mapping, cells, headers);

export const IMPORTS_ENTRIES = [
  registerOp(importsTargets, {
    sql: `SELECT app.import_targets_context() AS v`,
    params: () => [],
    guard: IMPORT,
    map: (rows) => {
      const c = v(rows) as { permissions: string[]; packOn: boolean };
      return visibleTargets(Object.values(IMPORT_TARGET_METAS), new Set(c.permissions), c.packOn).map((m) => ({
        ...m,
        needs: [...m.needs],
        fields: m.fields.map(({ aliases, needs, satisfiedBy, ...f }) => ({
          ...f,
          aliases: [...aliases],
          ...(needs ? { needs: [...needs] } : {}),
          ...(satisfiedBy ? { satisfiedBy: [...satisfiedBy] } : {}),
        })),
      }));
    },
  }),
  // The 50 newest jobs the caller may see (row security: author or owner; pack jobs only while on).
  registerOp(importsList, {
    sql: `SELECT coalesce(json_agg(json_build_object(
                   'id', j.id, 'target', j.target, 'fileName', j.file_name,
                   'status', CASE WHEN j.status NOT IN ('done', 'cancelled', 'expired') AND j.created_at < now() - interval '24 hours'
                                  THEN 'expired' ELSE j.status END,
                   'rowCount', j.row_count, 'nextRow', j.next_row, 'counts', j.counts, 'createdAt', j.created_at,
                   'createdAtText', to_char(j.created_at AT TIME ZONE 'Africa/Casablanca', 'DD/MM/YYYY HH24:MI'),
                   'mine', j.created_by = app.current_user_id())
                 ORDER BY j.created_at DESC, j.id) FILTER (WHERE j.id IS NOT NULL), '[]'::json) AS list,
                 bool_and(g.ok IS NULL) AS checked
            FROM (SELECT app.require_permission('data.import') AS ok) g
            LEFT JOIN LATERAL (SELECT x.* FROM public.import_jobs x WHERE x.company_id = app.current_company_id()
                                ORDER BY x.created_at DESC, x.id LIMIT 50) j ON true`,
    params: () => [],
    guard: IMPORT,
    map: (rows) => (Array.isArray(rows[0]?.list) ? rows[0]!.list : []) as never,
  }),
  // One job; the sample (first 5 lines) only for its author (lines are author-only), masked.
  registerOp(importsGet, {
    sql: `WITH g AS (SELECT app.require_permission('data.import') AS ok)
          SELECT (SELECT json_build_object(
                    'id', j.id, 'target', j.target, 'fileName', j.file_name,
                    'status', CASE WHEN j.status NOT IN ('done', 'cancelled', 'expired') AND j.created_at < now() - interval '24 hours'
                                   THEN 'expired' ELSE j.status END,
                    'rowCount', j.row_count, 'nextRow', j.next_row, 'counts', j.counts, 'createdAt', j.created_at,
                    'createdAtText', to_char(j.created_at AT TIME ZONE 'Africa/Casablanca', 'DD/MM/YYYY HH24:MI'),
                    'mine', j.created_by = app.current_user_id(),
                    'format', j.format, 'sheetName', j.sheet_name, 'encoding', j.encoding, 'headers', j.headers,
                    'summary', CASE WHEN j.status IN ('checked','done') AND j.created_by = app.current_user_id() THEN app.import_result_summary(j.id) END,
                    'mapping', j.mapping, 'options', j.options, 'mappingHash', j.mapping_hash, 'fileIssues', j.file_issues,
                    'sample', coalesce((SELECT json_agg(r.cells ORDER BY r.line) FROM public.import_job_rows r
                                         WHERE r.job_id = j.id AND r.line <= 6 AND r.cells IS NOT NULL
                                           -- the 24 h promise holds even before the hourly purge has run
                                           AND j.created_at >= now() - interval '24 hours'), '[]'::json),
                    'cellsPurged', j.cells_purged_at IS NOT NULL OR j.created_at < now() - interval '24 hours', 'headerRow', j.header_row)
                    FROM public.import_jobs j WHERE j.company_id = app.current_company_id() AND j.id = $1::uuid) AS job,
                 g.ok IS NULL AS checked
            FROM g`,
    params: (i) => [i.jobId],
    guard: IMPORT,
    map: (rows) => {
      const job = rows[0]?.job as ({ target: string; mapping: Mapping; headers: string[]; sample: ImportCell[][] } & Record<string, unknown>) | null | undefined;
      if (!job) throw new ApiError(404, 'not_found');
      const options = job.options as { expectedTotalCentimes?: number };
      const summary = job.summary as ImportResultSummary | null;
      const fileNotes: { code: string; params: Record<string, string> | null }[] = job.status === 'checked' && job.mine && (job.target === 'customer_open_items' || job.target === 'supplier_open_items') && typeof options.expectedTotalCentimes === 'number'
        ? openingTotalNote(summary?.eligibleTotalCentimes, options.expectedTotalCentimes) : [];
      const warning = openAmountWarning(job.target, job.headers, job.mapping);
      if (job.status === 'checked' && warning) fileNotes.push({ code: 'open_amount_is_ttc', params: warning });
      if (job.status === 'checked' && openFileUnchecked(job.target, job.mapping)) fileNotes.push({ code: 'open_file_unchecked', params: null });
      return { ...job, fileNotes, sample: job.sample.map((c) => mask(job.target, job.mapping, c, job.headers)) } as never;
    },
  }),
  // The author's result lines, paged; onlyErrors = status error.
  registerOp(importsRows, {
    sql: `WITH g AS (SELECT app.require_permission('data.import') AS ok),
          j AS (SELECT x.id, x.target, x.mapping, x.headers, x.header_row, x.created_at >= now() - interval '24 hours' AS fresh FROM public.import_jobs x
                 WHERE x.company_id = app.current_company_id() AND x.id = $1::uuid AND x.created_by = app.current_user_id()),
          r AS (SELECT y.* FROM public.import_job_rows y JOIN j ON j.id = y.job_id
                 WHERE NOT $2::boolean OR y.status = 'error')
          SELECT (SELECT json_build_object('target', j.target, 'mapping', j.mapping, 'headers', j.headers) FROM j) AS job,
                 (SELECT count(*)::int FROM r) AS total,
                 (SELECT json_agg(json_build_object('line', p.line + (SELECT j.header_row FROM j) - 1, 'status', p.status, 'code', p.code, 'params', p.params,
                                                  'warnings', coalesce(p.warnings, '[]'::jsonb), 'info', p.info,
                                                  'cells', CASE WHEN (SELECT j.fresh FROM j) THEN p.cells END)
                                  ORDER BY p.line)
                    FROM (SELECT r.* FROM r ORDER BY r.line OFFSET $3::int LIMIT $4::int) p) AS list,
                 g.ok IS NULL AS checked
            FROM g`,
    params: (i) => [i.jobId, i.onlyErrors, i.offset, i.limit],
    guard: IMPORT,
    map: (rows) => {
      const job = rows[0]?.job as { target: string; mapping: Mapping; headers: string[] } | null | undefined;
      if (!job) throw new ApiError(404, 'not_found');
      const list = (Array.isArray(rows[0]?.list) ? rows[0]!.list : []) as { cells: ImportCell[] | null }[];
      return {
        total: Number(rows[0]?.total ?? 0),
        rows: list.map((l) => ({ ...l, cells: l.cells === null ? null : mask(job.target, job.mapping, l.cells, job.headers) })),
      } as never;
    },
  }),
  registerOp(importsSetMapping, {
    sql: `SELECT app.import_job_set_mapping($1::uuid, $2::jsonb, $3::jsonb) AS v`,
    params: (i) => [i.jobId, JSON.stringify(i.mapping), JSON.stringify(i.options)],
    guard: IMPORT,
    map: (rows) => ({ mappingHash: String(rows[0]?.v) }),
  }),
  registerOp(importsCancel, {
    sql: `SELECT app.import_job_cancel($1::uuid) AS v`,
    params: (i) => [i.jobId],
    guard: IMPORT,
    map: ok,
  }),
  // The import targets' partner lookups (T1, T4): every customer or supplier of the company, one light
  // statement under row security (partners.view). The folded name is the import's own fold (here, not
  // in SQL: one rule).
  registerOp(partnersIndex, {
    sql: `SELECT coalesce(json_agg(json_build_object('id', p.id, 'name', p.name, 'ice', p.ice, 'active', p.active) ORDER BY p.name, p.id)
                   FILTER (WHERE p.id IS NOT NULL), '[]'::json) AS list,
                 bool_and(g.ok IS NULL) AS checked
            FROM (SELECT app.require_permission('partners.view') AS ok) g
            LEFT JOIN (SELECT c.id, c.name, c.ice, c.active FROM public.customers c
                        WHERE $1::text = 'customers' AND c.company_id = app.current_company_id()
                       UNION ALL
                       SELECT s.id, s.name, s.ice, s.active FROM public.suppliers s
                        WHERE $1::text = 'suppliers' AND s.company_id = app.current_company_id()) p ON true`,
    params: (i) => [i.kind],
    guard: { permission: 'partners.view' },
    map: (rows) =>
      ((Array.isArray(rows[0]?.list) ? rows[0]!.list : []) as { id: string; name: string; ice: string | null; active: boolean }[]).map((r) => ({
        ...r,
        folded: fold(r.name),
      })) as never,
  }),
];

/** Run only by api/src/imports (routes and engine). Never public. */
export const IMPORTS_INTERNAL_ENTRIES = [
  registerOp(importsPrecheck, {
    sql: `SELECT app.import_upload_check($1::uuid, $2::text) AS v`,
    params: (i) => [i.id, i.target],
    guard: IMPORT,
    map: ok,
  }),
  registerOp(importsStage, {
    sql: `SELECT app.import_job_create($1::uuid, $2::text, $3::text, $4::text, $5::text, $6::text, $7::text, $8::jsonb, $9::integer, $10::integer) AS v`,
    params: (i) => [i.id, i.target, i.fileName, i.sha256, i.format, i.sheetName, i.encoding, JSON.stringify(i.headers), i.rowCount, i.headerRow],
    guard: IMPORT,
    map: (rows) => {
      const r = v(rows) as { id: string; created: boolean; staged: number | string };
      return { id: r.id, created: r.created, staged: Number(r.staged) };
    },
  }),
  // 0222: the same file read again (another sheet / header line) on the caller's own unrun job, in place
  // (no new job: no upload of the day used). The database checks author, company, file hash, status.
  registerOp(importsRestage, {
    sql: `SELECT app.import_job_restage($1::uuid, $2::text, $3::text, $4::text, $5::text, $6::text, $7::jsonb, $8::integer, $9::integer) AS v`,
    params: (i) => [i.id, i.target, i.sha256, i.format, i.sheetName, i.encoding, JSON.stringify(i.headers), i.rowCount, i.headerRow],
    guard: IMPORT,
    map: (rows) => {
      const r = v(rows) as { id: string; restaged: boolean };
      return { id: r.id, restaged: r.restaged === true };
    },
  }),
  registerOp(importsStageRows, {
    sql: `SELECT app.import_job_stage_rows($1::uuid, $2::integer, $3::jsonb) AS v`,
    params: (i) => [i.jobId, i.firstLine, JSON.stringify(i.rows)],
    guard: IMPORT,
    map: (rows) => ({ staged: Number(rows[0]?.v ?? 0) }),
  }),
  registerOp(importsHead, {
    sql: `SELECT app.import_job_head($1::uuid) || coalesce(
              (SELECT jsonb_build_object('summary', app.import_result_summary(j.id))
                 FROM public.import_jobs j WHERE j.id = $1::uuid AND j.status IN ('checked','done')), '{}'::jsonb) AS v`,
    params: (i) => [i.jobId],
    guard: IMPORT,
    map: v,
  }),
  registerOp(importsCells, {
    sql: `SELECT app.import_job_cells($1::uuid) AS v`,
    params: (i) => [i.jobId],
    guard: IMPORT,
    map: v,
  }),
  // The refused-lines file after a run (0196, BUG-12): the author's error lines, cells NOT masked (the
  // database answers the author only, mapped columns only, while the cells live). Never public.
  registerOp(importsRefusedCells, {
    sql: `SELECT app.import_job_refused_cells($1::uuid) AS v`,
    params: (i) => [i.jobId],
    guard: IMPORT,
    map: v,
  }),
  // S3-1: the clean-up of the caller's abandoned tests (engine expireAbandoned). Ends a job only while it
  // never started importing, under the job's lock (a run started since the list is left alone). Never public.
  registerOp(importsExpireUnrun, {
    sql: `SELECT app.import_job_expire_unrun($1::uuid) AS v`,
    params: (i) => [i.jobId],
    guard: IMPORT,
    map: (rows) => ({ ended: rows[0]?.v === true }),
  }),
  registerOp(importsChunkBegin, {
    sql: `SELECT app.import_chunk_begin($1::uuid, $2::text, $3::text, $4::integer, $5::integer, $6::text) AS v`,
    params: (i) => [i.jobId, i.target, i.phase, i.fromRow, i.size, i.mappingHash],
    guard: IMPORT,
    map: v,
  }),
  registerOp(importsChunkSave, {
    sql: `SELECT app.import_chunk_save($1::uuid, $2::text, $3::integer, $4::text, $5::jsonb, $6::jsonb) AS v`,
    params: (i) => [i.jobId, i.phase, i.fromRow, i.mappingHash, JSON.stringify(i.results), i.fileIssues === null ? null : JSON.stringify(i.fileIssues)],
    guard: IMPORT,
    map: v,
  }),
  registerOp(importsFinish, {
    sql: `SELECT app.import_job_finish($1::uuid) AS v`,
    params: (i) => [i.jobId],
    guard: IMPORT,
    map: v,
  }),
  registerOp(importsRefClaim, {
    sql: `SELECT app.import_ref_claim($1::uuid, $2::text, $3::text, $4::uuid) AS v`,
    params: (i) => [i.jobId, i.entity, i.key, i.targetId],
    guard: IMPORT,
    map: (rows) => ({ claimed: rows[0]?.v === true }),
  }),
  registerOp(importsItemMatches, {
    sql: `SELECT app.import_item_matches($1::text[], $2::text[]) AS v`,
    params: (i) => [i.codes, i.names],
    guard: IMPORT,
    map: v,
  }),
  registerOp(importsRefsFind, {
    sql: `SELECT app.import_refs_find($1::text, $2::text[]) AS v`,
    params: (i) => [i.entity, i.keys],
    guard: IMPORT,
    map: v,
  }),
];
