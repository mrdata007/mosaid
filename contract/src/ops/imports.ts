// Excel / CSV imports (0195, plan 2026-11-19 D4-D7, §5). Every op needs data.import (the database
// checks it). Public ops: the screen's reads, the mapping and the cancel. Internal ops (never public,
// run only by api/src/imports through runOp / runBatch): the pre-body check, staging, the chunk steps
// and the replay keys. The rows themselves are written by the targets' own ops (customers.create, …),
// never by an op here. A call naming a construction-pack target (`target`) is a pack call
// (contract/src/ops/pack.ts).
import { z } from 'zod';
import { IMPORT_MAX_COLUMNS, IMPORT_MAX_ROWS, ImportMapping } from '../imports/fields.js';
import { defineOp } from '../op.js';
import { Id, Ok, Timestamp } from './common.js';

export const ImportTargetKeyText = z.string().regex(/^[a-z][a-z_]{1,39}$/);
export const ImportJobStatus = z.enum(['uploaded', 'mapped', 'checking', 'checked', 'importing', 'done', 'cancelled', 'expired']);
export type ImportJobStatus = z.infer<typeof ImportJobStatus>;
export const ImportRowStatus = z.enum(['ok', 'warning', 'error', 'created', 'updated', 'exists', 'already_imported']);
export type ImportRowStatus = z.infer<typeof ImportRowStatus>;
export const ImportCellValue = z.union([z.string(), z.number(), z.boolean(), z.null()]);
export const ImportCounts = z.record(z.string(), z.number().int());
export const ImportParams = z.record(z.string(), z.union([z.string(), z.number(), z.null()]));
export const ImportPhase = z.enum(['check', 'run']);
export const MappingHash = z.string().regex(/^[0-9a-f]{64}$/);
/** A file entity of import_refs (0195). */
export const ImportRefEntity = z.enum(['customer', 'supplier', 'product', 'customer_invoice', 'supplier_bill', 'employee', 'stock_opening', 'price_rule', 'tender_lines', 'calc_price_list_row']);
export type ImportRefEntity = z.infer<typeof ImportRefEntity>;
/** One warning of a line (all are kept, plan round 3): code + masked params. */
export const ImportWarning = z.strictObject({ code: z.string().regex(/^[a-z][a-z0-9_]{0,59}$/), params: ImportParams.nullable().optional() });
export type ImportWarning = z.infer<typeof ImportWarning>;
/** A whole-file issue found by the first check chunk (line = staged line, 2 = first under the header). */
export const ImportFileIssue = z.strictObject({ line: z.number().int().min(2), code: z.string(), params: ImportParams.optional() });

const FieldMeta = z.strictObject({
  key: z.string(),
  labelFr: z.string(),
  labelAr: z.string().optional(),
  aliases: z.array(z.string()),
  required: z.boolean().optional(),
  satisfiedBy: z.array(z.string()).optional(),
  kind: z.string(),
  pii: z.boolean().optional(),
  example: z.string(),
  help: z.string().optional(),
  helpAr: z.string().optional(),
  needs: z.array(z.string()).optional(),
});
export const ImportTargetMetaSchema = z.strictObject({
  key: z.string(),
  labelFr: z.string(),
  labelAr: z.string().optional(),
  pack: z.boolean(),
  maxRows: z.number().int(),
  partial: z.boolean(),
  needs: z.array(z.string()),
  fields: z.array(FieldMeta),
});

export const ImportFileNote = z.strictObject({ code: z.string(), params: z.record(z.string(), z.union([z.string(), z.number(), z.null()])).nullable() });
export type ImportFileNote = z.infer<typeof ImportFileNote>;

export const ImportResultSummary = z.strictObject({
  check: z.record(z.string(), z.number().int()),
  runSkipped: z.number().int(),
  eligibleTotalCentimes: z.number().int().nullable(),
});
export type ImportResultSummary = z.infer<typeof ImportResultSummary>;

export const ImportJobSummary = z.strictObject({
  id: Id,
  target: z.string(),
  fileName: z.string(),
  status: ImportJobStatus,
  rowCount: z.number().int(),
  nextRow: z.number().int(),
  counts: ImportCounts,
  createdAt: Timestamp,
  /** Already written for Morocco ('19/11/2026 14:05'): the web converts nothing. */
  createdAtText: z.string(),
  mine: z.boolean(),
});

// ---- public ---------------------------------------------------------------------------------------

/** The targets the caller may import into (needs codes held; pack ones left out while the pack is off), with their columns. */
export const importsTargets = defineOp({ name: 'imports.targets', input: z.strictObject({}), output: z.array(ImportTargetMetaSchema) });

/** The caller's recent jobs (the owner: everyone's), newest first, 50 at most. Pack jobs left out while the pack is off. */
export const importsList = defineOp({ name: 'imports.list', input: z.strictObject({}), output: z.array(ImportJobSummary) });

/** One job (author or owner; another company's or a hidden pack job -> 404). Sample: first 5 lines, personal columns masked (author only, else []). */
export const importsGet = defineOp({
  name: 'imports.get',
  input: z.strictObject({ jobId: Id }),
  output: ImportJobSummary.extend({
    format: z.enum(['xlsx', 'csv']),
    sheetName: z.string().nullable(),
    encoding: z.string().nullable(),
    headers: z.array(z.string()),
    mapping: ImportMapping,
    options: z.record(z.string(), z.unknown()),
    mappingHash: MappingHash.nullable(),
    fileIssues: z.array(ImportFileIssue),
    sample: z.array(z.array(ImportCellValue)),
    cellsPurged: z.boolean(),
    summary: ImportResultSummary.nullable().optional(),
    fileNotes: z.array(ImportFileNote).optional(),
    /** The file's line of the header: a result's `line` is already the file's line. */
    headerRow: z.number().int(),
  }),
});

/** The result lines of the author's job (paged; errors only on demand). `line` = the line in the file. Cells shown with personal columns masked, null once purged. */
export const importsRows = defineOp({
  name: 'imports.rows',
  input: z.strictObject({
    jobId: Id,
    onlyErrors: z.boolean().default(false),
    offset: z.number().int().min(0).max(IMPORT_MAX_ROWS).default(0),
    limit: z.number().int().min(1).max(200).default(100),
  }),
  output: z.strictObject({
    total: z.number().int(),
    rows: z.array(
      z.strictObject({
        line: z.number().int(),
        status: ImportRowStatus.nullable(),
        code: z.string().nullable(),
        params: ImportParams.nullable(),
        /** Every warning of the line (code / params above = the first one, or the error). */
        warnings: z.array(ImportWarning),
        /** A note on an ok / created / updated line (a computed total, will_update). */
        info: ImportWarning.nullable(),
        cells: z.array(ImportCellValue).nullable(),
      }),
    ),
  }),
});

/** Column mapping + options. Same values: nothing changes; otherwise results cleared, back to mapped. Answers the hash `run` must name. */
export const importsSetMapping = defineOp({
  name: 'imports.set_mapping',
  input: z.strictObject({ jobId: Id, mapping: ImportMapping, options: z.record(z.string(), z.unknown()).default({}) }),
  output: z.strictObject({ mappingHash: MappingHash }),
});

/** Stops a job (author or owner); lines already imported stay; cells deleted. */
export const importsCancel = defineOp({ name: 'imports.cancel', input: z.strictObject({ jobId: Id }), output: Ok });

/**
 * partners.view. Every customer (kind customers) or supplier (kind suppliers) of the company, active or
 * not, in one light read: id, name, the name folded as the import folds it (contract `fold`), ICE.
 * For the import targets' lookups (T1 partners, T4 opening invoices): no paging, no list filters.
 */
export const partnersIndex = defineOp({
  name: 'partners.index',
  input: z.strictObject({ kind: z.enum(['customers', 'suppliers']) }),
  output: z.array(z.strictObject({ id: Id, name: z.string(), folded: z.string(), ice: z.string().nullable(), active: z.boolean() })),
});

export const IMPORTS_OPS = [importsTargets, importsList, importsGet, importsRows, importsSetMapping, importsCancel, partnersIndex] as const;

// ---- internal (api/src/imports only) --------------------------------------------------------------

/** Before the body: data.import, limits (an upload retry on the caller's own id passes). */
export const importsPrecheck = defineOp({ name: 'imports.precheck', input: z.strictObject({ id: Id, target: ImportTargetKeyText }), output: Ok });

export const importsStage = defineOp({
  name: 'imports.stage',
  input: z.strictObject({
    id: Id,
    target: ImportTargetKeyText,
    fileName: z.string().min(1).max(200),
    sha256: z.string().regex(/^[0-9a-f]{64}$/),
    format: z.enum(['xlsx', 'csv']),
    sheetName: z.string().max(100).nullable(),
    encoding: z.string().max(40).nullable(),
    headers: z.array(z.string().max(2000)).min(1).max(IMPORT_MAX_COLUMNS),
    rowCount: z.number().int().min(1).max(IMPORT_MAX_ROWS),
    /** The file's line of the header (S0 ParsedSheet.headerRow). */
    headerRow: z.number().int().min(1).max(1_000_000),
  }),
  output: z.strictObject({ id: Id, created: z.boolean(), staged: z.number().int() }),
});

/**
 * 0222: the same file read again (another sheet / header line) on the caller's own unrun job, in place: no
 * new job, so no upload of the day used. Same target + same file hash, else invalid_event; another
 * person's / company's job: not_found; ran or ended: invalid_transition. `restaged` false = the same
 * reading as stored (a retry): nothing changed; true = lines dropped, mapping reset, status uploaded.
 */
export const importsRestage = defineOp({
  name: 'imports.restage',
  input: importsStage.input.omit({ fileName: true }),
  output: z.strictObject({ id: Id, restaged: z.boolean() }),
});

const StagedCells = z.array(ImportCellValue).max(IMPORT_MAX_COLUMNS);
export const importsStageRows = defineOp({
  name: 'imports.stage_rows',
  input: z.strictObject({
    jobId: Id, firstLine: z.number().int().min(2),
    rows: z.array(z.union([StagedCells, z.strictObject({ cells: StagedCells, oversizedColumn: z.number().int().min(0).lt(IMPORT_MAX_COLUMNS) })])).min(1).max(1000),
  }),
  output: z.strictObject({ staged: z.number().int() }),
});

export const ImportJobHead = z.strictObject({
  id: Id,
  target: z.string(),
  status: ImportJobStatus,
  headers: z.array(z.string()),
  mapping: ImportMapping,
  options: z.record(z.string(), z.unknown()),
  mappingHash: MappingHash.nullable(),
  rowCount: z.number().int(),
  nextRow: z.number().int(),
  counts: ImportCounts,
  summary: ImportResultSummary.nullable().optional(),
  fileIssues: z.array(ImportFileIssue),
  cellsPurged: z.boolean(),
  fileName: z.string(),
  headerRow: z.number().int(),
});
export type ImportJobHead = z.infer<typeof ImportJobHead>;
export const importsHead = defineOp({ name: 'imports.head', input: z.strictObject({ jobId: Id }), output: ImportJobHead });

export const ImportLine = z.strictObject({ line: z.number().int(), cells: z.array(ImportCellValue), oversizedColumn: z.number().int().nonnegative().optional(),
  checkedRefusal: ImportWarning.optional() });
export const importsCells = defineOp({ name: 'imports.cells', input: z.strictObject({ jobId: Id }), output: z.array(ImportLine) });

/**
 * The author's refused lines (status error) with their cells as stored, NOT masked, mapped columns only
 * (`line` = the staged line, like imports.cells), while the cells live (24 h; else []). Only for the
 * refused-lines file after a run (0196): the author fixes and sends them again. Anyone else: not_found.
 */
export const importsRefusedCells = defineOp({ name: 'imports.refused_cells', input: z.strictObject({ jobId: Id }), output: z.array(ImportLine) });

/**
 * S3-1 (0196): ends the caller's own job only while it never started importing (uploaded / mapped /
 * checking / checked), under the job's lock; `ended` false when it has moved on (importing, done...),
 * nothing changed. For the API's clean-up of abandoned tests; the user's cancel stays imports.cancel.
 */
export const importsExpireUnrun = defineOp({ name: 'imports.expire_unrun', input: z.strictObject({ jobId: Id }), output: z.strictObject({ ended: z.boolean() }) });

export const ImportChunkState = z.strictObject({
  replay: z.boolean(),
  status: ImportJobStatus,
  nextRow: z.number().int(),
  rowCount: z.number().int(),
  counts: ImportCounts,
  summary: ImportResultSummary.nullable().optional(),
});
export type ImportChunkState = z.infer<typeof ImportChunkState>;

export const importsChunkBegin = defineOp({
  name: 'imports.chunk_begin',
  input: z.strictObject({
    jobId: Id,
    target: ImportTargetKeyText,
    phase: ImportPhase,
    fromRow: z.number().int().nonnegative(),
    size: z.number().int().min(1).max(IMPORT_MAX_ROWS),
    mappingHash: MappingHash,
  }),
  output: ImportChunkState.extend({ rows: z.array(ImportLine) }),
});

export const ImportLineResult = z.strictObject({
  line: z.number().int(),
  status: ImportRowStatus,
  code: z.string().nullable().optional(),
  params: ImportParams.nullable().optional(),
  warnings: z.array(ImportWarning).max(20).nullable().optional(),
  info: ImportWarning.nullable().optional(),
  key: z.string().max(200).nullable().optional(),
  targetId: Id.nullable().optional(),
  amountCentimes: z.number().int().nullable().optional(),
});
export type ImportLineResult = z.infer<typeof ImportLineResult>;

export const importsChunkSave = defineOp({
  name: 'imports.chunk_save',
  input: z.strictObject({
    jobId: Id,
    phase: ImportPhase,
    fromRow: z.number().int().nonnegative(),
    mappingHash: MappingHash,
    results: z.array(ImportLineResult).min(1).max(IMPORT_MAX_ROWS),
    fileIssues: z.array(ImportFileIssue).nullable().default(null),
  }),
  output: ImportChunkState,
});

export const importsFinish = defineOp({ name: 'imports.finish', input: z.strictObject({ jobId: Id }), output: ImportChunkState });

export const importsRefClaim = defineOp({
  name: 'imports.ref_claim',
  input: z.strictObject({ jobId: Id, entity: ImportRefEntity, key: z.string().min(1).max(200), targetId: Id }),
  output: z.strictObject({ claimed: z.boolean() }),
});

export const importsItemMatches = defineOp({
  name: 'imports.item_matches',
  input: z.strictObject({ codes: z.array(z.string().max(40)).max(IMPORT_MAX_ROWS), names: z.array(z.string().max(120)).max(IMPORT_MAX_ROWS) }),
  output: z.array(z.strictObject({ id: Id, code: z.string(), name: z.string() })),
});

export const importsRefsFind = defineOp({
  name: 'imports.refs_find',
  input: z.strictObject({ entity: ImportRefEntity, keys: z.array(z.string().min(1).max(200)).max(IMPORT_MAX_ROWS) }),
  output: z.array(z.strictObject({ key: z.string(), targetId: Id })),
});

// ---- routes (api/src/imports/routes.ts) -----------------------------------------------------------

/** POST /v1/imports?id=&target=&name=  (body = the file bytes). */
export const ImportUploadQuery = z.strictObject({
  id: Id,
  target: ImportTargetKeyText,
  name: z.string().max(200).optional(),
  /** 0222: `1` = the same file read again (another sheet / header line) on this existing job, in place. */
  repick: z.literal('1').optional(),
});
export const ImportJobParams = z.strictObject({ id: Id });
export const ImportTemplateParams = z.strictObject({ target: ImportTargetKeyText });
/** POST /v1/imports/:id/check */
export const ImportCheckBody = z.strictObject({ fromRow: z.number().int().nonnegative() });
/** POST /v1/imports/:id/run (fresh PIN): the hash of the mapping the check was made with. */
export const ImportRunBody = z.strictObject({ fromRow: z.number().int().nonnegative(), mappingHash: MappingHash });

export const ImportUploadAnswer = z.strictObject({
  id: Id,
  target: z.string(),
  format: z.enum(['xlsx', 'csv']),
  sheetName: z.string().nullable(),
  encoding: z.string().nullable(),
  headers: z.array(z.string()),
  rowCount: z.number().int(),
  /** First 5 lines; columns suggested for a personal field already masked. */
  sample: z.array(z.array(ImportCellValue)),
  /** Field key -> column, guessed from the headers. */
  suggested: ImportMapping,
  missing: z.array(z.string()),
  unused: z.array(z.string()),
});
export type ImportUploadAnswer = z.infer<typeof ImportUploadAnswer>;

/** A warning about the whole file (not a line), as a message code + params (S2-2: open_amount_is_ttc). */


export const ImportChunkAnswer = ImportChunkState.extend({
  done: z.boolean(),
  /** Check answers only: warnings about the whole file and its mapping (none: absent or empty). */
  fileNotes: z.array(ImportFileNote).optional(),
});
export type ImportChunkAnswer = z.infer<typeof ImportChunkAnswer>;
