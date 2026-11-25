// What an import target is (plan 2026-11-19 D4). A target NEVER has SQL of its own: for each file line
// it gives steps — existing registry ops with their input — and the engine runs them as the caller,
// through runBatch (each step validated by that op's own schema and refused by that op's own
// permission, exactly as from the screen). Everything here is pure code over plain values except
// lookups(), which only calls READ ops through the context it is given.
//
// Adding a target (S2+): one file api/src/imports/targets/<key>.ts exporting an ImportTarget, its
// meta in contract/src/imports/fields.ts (IMPORT_TARGET_METAS, shared with the web), one line in
// ./index.ts. Personal values: mark the field `pii` (masked by the engine everywhere) and never put
// a raw personal value in a key (personalKey in ../jobs.ts) or in an issue's params.
import type { ImportCell, ImportMessageParams, ImportRefEntity, ImportTargetMeta, z } from '@erp/contract';

/** One problem of a line (or of the whole file): a code of contract/src/imports/messages.ts + its parameters. */
export interface ImportIssue {
  code: string;
  params?: ImportMessageParams;
}

/** A line's cells by FIELD key (mapped fields only; a field with no column is absent). */
export type FieldCells = Readonly<Record<string, ImportCell>>;

/**
 * parseRow's answer: the record and its replay key (plan D6), or why the line is refused.
 * warnings: every one is kept and shown. info: one note for an ok line, shown in the test table and
 * the result (e.g. a total the server computed: { code: 'stock_value', params: { total: '1 250,00 MAD' } }).
 */
export type ParsedLine<R> =
  | { ok: true; record: R; key: string; warnings?: readonly ImportIssue[]; info?: ImportIssue }
  | { ok: false; issues: readonly ImportIssue[] };

/** A parsed line of the file (line = the file's line, as fileChecks gets it). */
export interface ImportLine<R> {
  line: number;
  record: R;
  key: string;
}

/**
 * One write, by op name (a public registry op; never an imports.* op). `input` is the op's input, or a
 * function of the outputs of the SAME line's (or file's) earlier steps, in order — e.g. workers.save,
 * then employees.set_wage with (prev) => ({ employeeId: (prev[0] as { id: string }).id, … }). Either
 * way the input is validated by the op's own schema when it runs.
 */
export interface ImportStep {
  op: string;
  input: unknown | ((prev: readonly unknown[]) => unknown);
  /** Schema-validatable input of a chained step before optional generated IDs are available. */
  knownInput?: unknown;
}

/** READ ops run as the caller, inside the chunk's transaction (units.list, items.list, …). */
export interface LookupContext {
  read<T = unknown>(op: string, input?: unknown): Promise<T>;
  /** The caller's permission codes (me.permissions). */
  readonly permissions: ReadonlySet<string>;
  /** The caller's company (for personalKey: a key from a personal value is a hash salted with it). */
  readonly companyId: string;
}

export interface ImportTarget<R = unknown, L = unknown, O = unknown> {
  /** Key, labels, limits, needs, fields (contract; also what the web shows). */
  readonly meta: ImportTargetMeta;
  /** The import_refs entity the line's key is recorded under. */
  readonly entity: ImportRefEntity;
  /** The options the screen sends with the mapping (default depot, price list, control total…). */
  readonly options: z.ZodType<O>;
  /** Everything parseRow / existing / steps need from the database, read once per chunk (again after beforeLines wrote). */
  lookups(ctx: LookupContext, options: O, rows?: readonly FieldCells[]): Promise<L>;
  /** One line -> its record and key, or its issues. Pure. */
  parseRow(cells: FieldCells, lookups: L, options: O): ParsedLine<R>;
  /** Whole-file rules over the lines that parsed (same ICE twice, same code twice…). Pure. */
  fileChecks(lines: readonly ImportLine<R>[], options: O): readonly { line: number; issue: ImportIssue }[];
  /** The record already in the ERP (typed by hand, from Odoo): its id -> "exists", linked, never changed. */
  existing(record: R, lookups: L): string | null;
  /**
   * A note on an "exists" line naming what was found (T1: same ICE under another name -> { code:
   * 'exists', params: { name } }, "existe déjà : <nom>"). Null: the plain "exists" sentence.
   */
  existingNote?(record: R, lookups: L, existingId: string): ImportIssue | null;
  /** The writes of one new record, in order. */
  steps(record: R, lookups: L, options: O): readonly ImportStep[];
  /** Reuse related records written by a successful line for later lines of the same transaction. */
  rememberWrites?(record: R, lookups: L, outputs: readonly unknown[]): void;
  /**
   * The file field behind a step input key, when the names differ (items: salePriceCentimes ->
   * salePrice). The engine checks each step input against its op's schema first, so a refusal names
   * the column ("Désignation : valeur refusée — 300 caractères, 120 au plus"); input keys equal to a
   * field key need no entry.
   */
  readonly inputFields?: Readonly<Record<string, string>>;
  /**
   * How the line ends when its steps succeed: 'created' (default) or 'updated' (T6: an existing rule
   * whose price changed). In the test such a line is ok with info { code: 'will_update' }.
   */
  outcome?(record: R, lookups: L, options: O): 'created' | 'updated';
  /** The new record's id from the steps' outputs (default: the first output's `id`); record / options given too. */
  recordId?(outputs: readonly unknown[], record?: R, options?: O): string | null;

  /** For opening invoices: compare the amount read back in the savepoint with the file. A null amount blocks posting. */
  verifiedAmount?(record: R): number | null;
  expectedTotal?(options: O): number;

  // ---- optional whole-file hooks (round 3) -------------------------------------------------------
  /**
   * Rewrites the parsed records knowing the whole file, before fileChecks and steps (T4: a supplier
   * reference becomes "<n°> — <fournisseur>" only when two suppliers share a number). Pure; same lines
   * in, same lines out (record and key may change). With it, every chunk reads the whole file.
   */
  prepare?(lines: readonly ImportLine<R>[], lookups: L, options: O): readonly ImportLine<R>[];
  /**
   * Writes needed ONCE before the chunk's lines (T2: create each missing unit), run first in every
   * check (dry run) and run transaction; must be idempotent (return nothing once lookups show the
   * thing exists). A refused one fails the whole request with its code. Lookups are read again after.
   */
  beforeLines?(lines: readonly ImportLine<R>[], lookups: L, options: O): readonly ImportStep[];
  /**
   * Whole-file mode, all-or-nothing targets only (meta.partial false; T7): no per-line steps — these
   * steps run once for the whole file, inside one savepoint, then fileKey is claimed once (taken ->
   * every line already_imported). A refusal puts its code on every line.
   */
  fileSteps?(lines: readonly ImportLine<R>[], lookups: L, options: O): readonly ImportStep[];
  /** The whole file's replay key (T7: tender:<id>|sha256(lines)). Required with fileSteps. */
  fileKey?(lines: readonly ImportLine<R>[], options: O): string;
  /** The record the file became (default: the first output's `id`). */
  fileRecordId?(outputs: readonly unknown[], lines: readonly ImportLine<R>[], options: O): string | null;
  /**
   * Last word, in the transaction of the chunk that ends the file (the whole file for an all-or-nothing
   * target), after its lines, in the dry run too: an issue -> everything of that transaction rolled
   * back, the issue on the first line, the others blocked_by_other_line (T4: totals_mismatch).
   */
  afterRun?(ctx: LookupContext, lines: readonly ImportLine<R>[], options: O): Promise<ImportIssue | null>;
}

/** A registered target of any record / lookups / options type. */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
export type AnyImportTarget = ImportTarget<any, any, any>;
