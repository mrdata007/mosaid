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

/** parseRow's answer: the record and its replay key (plan D6), or why the line is refused. */
export type ParsedLine<R> =
  | { ok: true; record: R; key: string; warnings?: readonly ImportIssue[] }
  | { ok: false; issues: readonly ImportIssue[] };

/** One write, by op name (a public registry op; never an imports.* op), with that op's input. */
export interface ImportStep {
  op: string;
  input: unknown;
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
  /** Everything parseRow / existing / steps need from the database, read once per chunk. */
  lookups(ctx: LookupContext, options: O): Promise<L>;
  /** One line -> its record and key, or its issues. Pure. */
  parseRow(cells: FieldCells, lookups: L, options: O): ParsedLine<R>;
  /** Whole-file rules over the lines that parsed (same ICE twice, same code twice…). Pure. */
  fileChecks(lines: readonly { line: number; record: R; key: string }[], options: O): readonly { line: number; issue: ImportIssue }[];
  /** The record already in the ERP (typed by hand, from Odoo): its id -> "exists", linked, never changed. */
  existing(record: R, lookups: L): string | null;
  /** The writes of one new record, in order. */
  steps(record: R, lookups: L, options: O): readonly ImportStep[];
  /** The new record's id from the steps' outputs (default: the first output's `id`). */
  recordId?(outputs: readonly unknown[]): string | null;
}

/** A registered target of any record / lookups / options type. */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
export type AnyImportTarget = ImportTarget<any, any, any>;
