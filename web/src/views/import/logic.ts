// Excel / CSV import screen (plan 2026-11-19 §6, D5, D8): the pure part. Column suggestions (the API's own
// header matching, contract resolveColumns), the required-field block, the target options the screen asks,
// the chunk loop of the test and of the import (PIN asked mid-way, network retried on the same fromRow: a
// chunk sent twice is a replay on the server), and the job's step from its status (resume after a reload).
// Nothing here computes an amount or converts a date: the server sends display strings.
import {
  IMPORT_FILE_ERRORS,
  ImportChunkAnswer,
  ImportUploadAnswer,
  ImportUploadFileInfo,
  importMessage,
  isFieldSatisfied,
  isFormulaNoValue,
  isNotImportedHeader,
  isPersonalHeader,
  normHeader,
  openAmountWarning,
  resolveColumns,
  type ImportFileErrorCode,
  type ImportJobStatus,
  type ImportMapping,
  type z,
} from '@erp/contract';
import { i18n } from '../../i18n';
import type { ApiClient } from '../../api/client';
import { ApiFailure } from '../../api/errors';
import type { Transport } from '../../api/transport';

/** One target as imports.targets answers it (fields already cut to the caller's rights). */
export interface TargetMeta {
  key: string;
  labelFr: string;
  labelAr?: string | undefined;
  pack: boolean;
  maxRows: number;
  partial: boolean;
  needs: readonly string[];
  fields: readonly FieldMeta[];
}
export interface FieldMeta {
  key: string;
  labelFr: string;
  labelAr?: string | undefined;
  aliases: readonly string[];
  required?: boolean | undefined;
  satisfiedBy?: readonly string[] | undefined;
  kind: string;
  pii?: boolean | undefined;
  example: string;
  help?: string | undefined;
  helpAr?: string | undefined;
  needs?: readonly string[] | undefined;
}

export type Cell = string | number | boolean | null;
/** column index -> field key ('' = not imported). The screen's own shape; the API's is field -> column. */
export type ColumnChoice = string[];

// ---- columns ------------------------------------------------------------------------------------------

/** Field -> column guessed from the headers, exactly as the API does it (labels, Arabic label, aliases). */
export function suggestMapping(meta: TargetMeta, headers: readonly string[]): Record<string, number> {
  const r = resolveColumns(
    headers,
    meta.fields.map((f) => ({
      key: f.key,
      aliases: [f.labelFr, ...(f.labelAr ? [f.labelAr] : []), ...f.aliases],
      required: f.required ?? false,
      ...(f.satisfiedBy ? { satisfiedBy: f.satisfiedBy } : {}),
    })),
  );
  return { ...r.index };
}

/** API mapping (field -> column) -> one choice per file column. Unknown fields and columns out of range are dropped. */
export function choicesFromMapping(meta: TargetMeta, headerCount: number, mapping: Readonly<Record<string, number | null>>): ColumnChoice {
  const out: ColumnChoice = Array.from({ length: headerCount }, () => '');
  const known = new Set(meta.fields.map((f) => f.key));
  for (const [key, col] of Object.entries(mapping)) {
    if (!known.has(key) || typeof col !== 'number' || col < 0 || col >= headerCount || out[col] !== '') continue;
    out[col] = key;
  }
  return out;
}

/** One choice per column -> the API mapping (mapped fields only, keys in the target's order: one hash per meaning). */
export function mappingFromChoices(meta: TargetMeta, choices: ColumnChoice): ImportMapping {
  const out: ImportMapping = {};
  for (const f of meta.fields) {
    const col = choices.indexOf(f.key);
    if (col >= 0) out[f.key] = col;
  }
  return out;
}

/** A field goes to one column only: choosing it on a column takes it off the column that had it. */
export function chooseField(choices: ColumnChoice, column: number, field: string): ColumnChoice {
  return choices.map((c, i) => (i === column ? field : field !== '' && c === field ? '' : c));
}

/** Required fields with no column (and no alternative in `satisfiedBy` mapped; "Tester" stays locked while one is left). */
export function missingRequired(meta: TargetMeta, choices: ColumnChoice): FieldMeta[] {
  const mapped = new Set(choices.filter((c) => c !== ''));
  return meta.fields.filter((f) => f.required && !isFieldSatisfied(f, mapped));
}

/**
 * S2-2: the warning of the columns step, live with the choices: an opening-invoice file whose "Reste à
 * payer" is on a TTC column while a paid column ("Réglé", "Payé"...) is left out. Null otherwise.
 */
export function mappingWarning(meta: TargetMeta, headers: readonly string[], choices: ColumnChoice): string | null {
  const w = openAmountWarning(meta.key, headers, mappingFromChoices(meta, choices));
  return w ? importMessage('open_amount_is_ttc', w) : null;
}

/** The first values of one column (sample = first 5 lines); a true / false cell in the screen's words, a formula with no saved value too. */
export function columnSample(sample: readonly (readonly Cell[])[], column: number, words: { yes: string; no: string; formula?: string }): string[] {
  return sample
    .map((row) => row[column])
    .filter((v): v is string | number | boolean => v !== null && v !== undefined && v !== '')
    .map((v) => (typeof v === 'boolean' ? (v ? words.yes : words.no) : isFormulaNoValue(v) ? (words.formula ?? '') : String(v)));
}

/** A line's values as shown (result lines): blanks and formulas with no saved value left out. */
export function shownCells(cells: readonly Cell[] | null | undefined): string[] {
  return (cells ?? []).filter((c): c is string | number | boolean => c !== null && c !== '' && !isFormulaNoValue(c)).map(String);
}

/**
 * BUG-6: why a column left to "Ne pas importer" will not be imported, when the screen can tell: a column of a
 * kind this import keeps nowhere (fax, web site; e-mail too, but not for customers: they have a field for it), or a
 * personal one (CIN) no field of the target takes.
 * Null when a field of the target could take it (the person chose to leave it) or nothing is known.
 */
export function unimportedReason(meta: TargetMeta, header: string, choice: string): 'notKept' | 'personal' | null {
  if (choice !== '' || header.trim() === '') return null;
  const h = normHeader(header);
  const known = meta.fields.some((f) => [f.labelFr, ...(f.labelAr ? [f.labelAr] : []), ...f.aliases].some((a) => normHeader(a) === h));
  if (known) return null;
  if (isNotImportedHeader(header)) return 'notKept';
  if (!meta.fields.some((f) => f.pii) && isPersonalHeader(header)) return 'personal';
  return null;
}

// ---- target options --------------------------------------------------------------------------------------

/**
 * The options a target reads with the mapping (ImportTarget.options on the server). imports.targets does not
 * describe them yet, so the screen knows them by target key; a target with none shows no option block.
 * 'record': filled from the page the import was opened on (the price list, the tender), never typed.
 */
export type OptionKind = 'date' | 'money' | 'boolean' | 'location' | 'site' | 'workerKind' | 'record' | 'tenderLot' | 'vatRate' | 'goodsType' | 'text' | 'fileName';
export interface OptionField {
  key: string;
  kind: OptionKind;
  required?: boolean;
  /** A date option that starts on today's date (the person may change it). */
  today?: boolean;
}

export const IMPORT_OPTIONS: Readonly<Record<string, readonly OptionField[]>> = {
  items: [{ key: 'createMissingUnits', kind: 'boolean' }, { key: 'defaultVatRateBp', kind: 'vatRate' }, { key: 'goodsType', kind: 'goodsType' }],
  stock_opening: [{ key: 'defaultLocationId', kind: 'location' }],
  customer_open_items: [
    { key: 'cutoverDate', kind: 'date', required: true },
    { key: 'expectedTotalCentimes', kind: 'money', required: true },
  ],
  supplier_open_items: [
    { key: 'cutoverDate', kind: 'date', required: true },
    { key: 'expectedTotalCentimes', kind: 'money', required: true },
  ],
  employees: [{ key: 'workerKind', kind: 'workerKind' }],
  price_rules: [{ key: 'priceListId', kind: 'record', required: true }],
  tender_lines: [
    { key: 'tenderId', kind: 'record', required: true },
    { key: 'lotId', kind: 'tenderLot' },
  ],
  // Calculateur de devis, supplier price list: « Liste <fournisseur> <date> », the source is the file's own name
  calc_price_list: [
    { key: 'supplier', kind: 'text', required: true },
    { key: 'listDate', kind: 'date', required: true, today: true },
    { key: 'sourceFile', kind: 'fileName' },
  ],
};

/** Today's date in the person's own calendar day, "2026-12-05" (Western digits, never the UTC day). */
export function localToday(now: Date = new Date()): string {
  const p = (n: number) => String(n).padStart(2, '0');
  return `${now.getFullYear()}-${p(now.getMonth() + 1)}-${p(now.getDate())}`;
}

/** Options a target starts with: its date options that start on today's date. */
export function startingOptions(target: string, now: Date = new Date()): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const o of IMPORT_OPTIONS[target] ?? []) if (o.today) out[o.key] = localToday(now);
  return out;
}

/** The options with the file's name where the target asks for it (kind 'fileName': never typed, never shown). */
export function withFileName(target: string, options: Readonly<Record<string, unknown>>, fileName: string): Record<string, unknown> {
  const out: Record<string, unknown> = { ...options };
  for (const o of IMPORT_OPTIONS[target] ?? []) if (o.kind === 'fileName') out[o.key] = fileName.slice(0, 200);
  return out;
}

/** The options as sent: the target's own keys only, empty values left out (the server's schemas are strict). */
export function optionsToSend(target: string, options: Readonly<Record<string, unknown>>): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const o of IMPORT_OPTIONS[target] ?? []) {
    const v = options[o.key];
    if (v !== undefined && v !== null && v !== '') out[o.key] = v;
  }
  return out;
}

/** The record option of a target opened from a record page (price list, tender), else null. */
export function recordOptionKey(target: string): string | null {
  return (IMPORT_OPTIONS[target] ?? []).find((o) => o.kind === 'record')?.key ?? null;
}

/** Required options still empty. */
export function missingOptions(target: string, options: Readonly<Record<string, unknown>>): OptionField[] {
  return (IMPORT_OPTIONS[target] ?? []).filter((o) => o.required && (options[o.key] === undefined || options[o.key] === null || options[o.key] === ''));
}

/**
 * Options typed but not acceptable (the server's own bounds): a control total of 0 or less (the openings
 * schema starts at 1 centime). The screen says why and keeps "Tester" locked.
 */
export function invalidOptions(target: string, options: Readonly<Record<string, unknown>>): OptionField[] {
  return (IMPORT_OPTIONS[target] ?? []).filter((o) => o.kind === 'money' && typeof options[o.key] === 'number' && (options[o.key] as number) < 1);
}

// ---- job state -------------------------------------------------------------------------------------------

export type Step = 'file' | 'columns' | 'test' | 'import';

/** Where a job (re)opens: after a reload or from "Imports récents". */
export function stepOfStatus(status: ImportJobStatus | null): Step | 'closed' {
  switch (status) {
    case null:
      return 'file';
    case 'uploaded':
    case 'mapped':
      return 'columns';
    case 'checking':
    case 'checked':
      return 'test';
    case 'importing':
    case 'done':
      return 'import';
    default:
      return 'closed';
  }
}

/** A job "Reprendre" may continue (not done, not cancelled, not expired). */
export function isOpen(status: ImportJobStatus): boolean {
  return status !== 'done' && status !== 'cancelled' && status !== 'expired';
}

/** "4 812": a count of lines (never an amount), thousands apart by a plain space (fr-MA in ICU would put a dot). */
export const formatCount = (n: number): string => String(Math.trunc(n)).replace(/\B(?=(\d{3})+(?!\d))/g, ' ');

/** "1 300 / 4 812". */
export function progressText(done: number, total: number): string {
  return `${formatCount(done)} / ${formatCount(total)}`;
}

/** Whole percent for the bar (0 when the file is empty). */
export function progressPercent(done: number, total: number): number {
  return total <= 0 ? 0 : Math.min(100, Math.floor((done * 100) / total));
}

/** The French sentence of one result line (the catalogue the report file uses too). */
export function lineMessage(code: string | null, params: Readonly<Record<string, string | number | null>> | null): string {
  return code ? importMessage(code, params ?? {}, i18n.language) : '';
}

/** Count of one status ('ok', 'error', 'created'...), 0 when absent. */
export const countOf = (counts: Readonly<Record<string, number>>, status: string): number => counts[status] ?? 0;

/**
 * Lines of the test that write nothing although not refused (BUG-10): an empty line, a total / footer line, a
 * record already in Mosaid, a line already imported by an earlier file. Counted by code from the result lines
 * (imports.rows) once the test is over.
 */
export const NOT_WRITTEN_CODES = ['blank_line', 'footer_skipped', 'exists', 'already_imported'] as const;
export type NotWrittenCode = (typeof NOT_WRITTEN_CODES)[number];
export type Tally = Readonly<Partial<Record<NotWrittenCode, number>>>;
type ResultCode = { status: string | null; code: string | null };

/** Count of the not-written lines by code; a refused line (status error) is in the counts already. */
export function tallyLines(rows: readonly ResultCode[]): Tally {
  const out: Partial<Record<NotWrittenCode, number>> = {};
  for (const r of rows) {
    if (r.status === 'error' || r.code === null || !(NOT_WRITTEN_CODES as readonly string[]).includes(r.code)) continue;
    const c = r.code as NotWrittenCode;
    out[c] = (out[c] ?? 0) + 1;
  }
  return out;
}

const tallyTotal = (t: Tally | null | undefined): number => (t ? Object.values(t).reduce((a, b) => a + (b ?? 0), 0) : 0);

/**
 * Lines the import will write: every line not refused and not in the tally (empty, footer, already in Mosaid,
 * already imported); all or nothing: none while one is refused.
 */
export function importableCount(counts: Readonly<Record<string, number>>, rowCount: number, partial: boolean, tally?: Tally | null): number {
  const errors = countOf(counts, 'error');
  if (!partial && errors > 0) return 0;
  return Math.max(0, rowCount - errors - tallyTotal(tally));
}

/** In the import's counts, the "Refusées" that are not: empty and footer lines (status error, a skipped code). */
export function runSkippedCount(rows: readonly ResultCode[]): number {
  return rows.filter((r) => r.status === 'error' && (r.code === 'blank_line' || r.code === 'footer_skipped')).length;
}

/** The counts as shown: empty lines (skipped without a word) out of "Prêtes" in the test; empty and footer lines out of "Refusées" in the import. */
export function shownCounts(counts: Readonly<Record<string, number>>, phase: Phase, tally: Tally | null | undefined, runSkipped = 0): Record<string, number> {
  const out = { ...counts };
  if (phase === 'check') out.ok = Math.max(0, countOf(counts, 'ok') - (tally?.blank_line ?? 0));
  else out.error = Math.max(0, countOf(counts, 'error') - runSkipped);
  return out;
}

// ---- routes ----------------------------------------------------------------------------------------------

/** A file refused before any line was read (contract IMPORT_FILE_ERRORS): too large, macros, old .xls... */
export class FileRefusal extends Error {
  constructor(
    readonly code: ImportFileErrorCode,
    /** Where (cell_too_long: line, column, max), when the server said. */
    readonly params: Readonly<Record<string, string | number>> | null = null,
  ) {
    super(code);
    this.name = 'FileRefusal';
  }
}

/** The sentence of a refusal that says where (BUG-8: "Cellule trop longue ligne 14, colonne « Adresse »…"), else null (the screen's own key). */
export function refusalSentence(e: unknown): string | null {
  if (!(e instanceof FileRefusal) || !e.params || e.code !== 'cell_too_long') return null;
  const s = importMessage(e.code, e.params, i18n.language);
  return `${s.charAt(0).toUpperCase()}${s.slice(1)}.`;
}

const isFileCode = (c: unknown): c is ImportFileErrorCode => typeof c === 'string' && (IMPORT_FILE_ERRORS as readonly string[]).includes(c);

/** The upload's answer: the job, and what the server found in the file (sheets, header line, hidden columns). */
export const UploadAnswer = ImportUploadAnswer.extend(ImportUploadFileInfo.shape);
export type UploadAnswer = z.output<typeof UploadAnswer>;
export type FileInfo = z.output<typeof ImportUploadFileInfo>;

/** "Read again": another sheet (BUG-2) or another header line (BUG-1). */
export interface Reparse {
  sheet?: string | undefined;
  headerRow?: number | undefined;
}

/**
 * POST /v1/imports?id=&target=&name=[&repick=1][&sheet=&headerRow=] with the file's bytes; the same id + the same
 * file = the same job. `repick` (0222): the same file read again (another sheet / header line) on this same job,
 * in place: no new job, so none of the 20 uploads of the day is used. Sent through the client (no_session -> the
 * login, account refusals -> the shell); a file refusal comes back as FileRefusal (its own French sentence,
 * and where when the server says).
 */
export async function uploadFile(client: ApiClient, transport: Transport, q: { id: string; target: string; file: File; repick?: boolean } & Reparse): Promise<UploadAnswer> {
  const upload = transport.upload?.bind(transport);
  if (!upload) throw new ApiFailure(0, 'network');
  let path = `/v1/imports?id=${encodeURIComponent(q.id)}&target=${encodeURIComponent(q.target)}&name=${encodeURIComponent(q.file.name.slice(0, 200))}`;
  if (q.repick) path += '&repick=1';
  if (q.sheet) path += `&sheet=${encodeURIComponent(q.sheet)}`;
  if (q.headerRow) path += `&headerRow=${q.headerRow}`;
  let params: Record<string, string | number> | null = null;
  try {
    return await client.route(async () => {
      const a = await upload(path, q.file);
      const p = a.status === 400 && typeof a.body === 'object' && a.body !== null ? (a.body as { params?: unknown }).params : undefined;
      if (p && typeof p === 'object') params = Object.fromEntries(Object.entries(p).filter((x): x is [string, string | number] => typeof x[1] === 'string' || typeof x[1] === 'number'));
      return a;
    }, UploadAnswer);
  } catch (e) {
    if (e instanceof ApiFailure && isFileCode(e.code)) throw new FileRefusal(e.code, params);
    throw e;
  }
}

/**
 * The file and what the server found in it, kept in this tab for its job (never stored anywhere): the columns
 * step offers another sheet / header line only while it has the file to send again (gone after a reload).
 */
const uploads = new Map<string, { file: File; info: FileInfo }>();
export function rememberUpload(jobId: string, file: File, answer: FileInfo): void {
  uploads.set(jobId, { file, info: { sheets: answer.sheets, headerRow: answer.headerRow, headerChoices: answer.headerChoices, hiddenColumns: answer.hiddenColumns } });
}
export function recallUpload(jobId: string): { file: File; info: FileInfo } | null {
  return uploads.get(jobId) ?? null;
}

export type Phase = 'check' | 'run';
export type ChunkAnswer = z.output<typeof ImportChunkAnswer>;

/** One chunk: POST /v1/imports/:id/check { fromRow } or /run { fromRow, mappingHash } (fresh PIN). */
export function sendChunk(client: ApiClient, transport: Transport, jobId: string, phase: Phase, fromRow: number, mappingHash: string | null): Promise<ChunkAnswer> {
  const body = phase === 'check' ? { fromRow } : { fromRow, mappingHash };
  return client.route(() => transport.post(`/v1/imports/${encodeURIComponent(jobId)}/${phase}`, body), ImportChunkAnswer);
}

export const templateUrl = (target: string) => `/v1/imports/templates/${encodeURIComponent(target)}`;
export const reportUrl = (jobId: string) => `/v1/imports/${encodeURIComponent(jobId)}/report${i18n.language === 'ar' ? '?lang=ar' : ''}`;

/** Saves a server file (template, refused lines) through a link: GET with the session cookie, no tab. */
export function downloadUrl(url: string): void {
  const a = document.createElement('a');
  a.href = url;
  a.rel = 'noopener';
  a.download = '';
  document.body.append(a);
  a.click();
  a.remove();
}

// ---- the chunk loop --------------------------------------------------------------------------------------

export type LoopEnd =
  /** every line went through (check: checked; run: done). */
  | { kind: 'done'; last: ChunkAnswer }
  /** the person stopped it, or closed the PIN dialog: resumes from `nextRow`. */
  | { kind: 'paused'; nextRow: number; last: ChunkAnswer | null; reason: 'pin_cancelled' | 'stopped' }
  /** all or nothing: a line was refused, nothing was written; the job is back to checked with its errors. */
  | { kind: 'refused'; last: ChunkAnswer }
  /** a refusal or a network failure that retrying did not cure: resumes from `nextRow`. */
  | { kind: 'failed'; nextRow: number; last: ChunkAnswer | null; error: unknown };

export interface LoopOptions {
  phase: Phase;
  fromRow: number;
  send: (fromRow: number) => Promise<ChunkAnswer>;
  onChunk: (a: ChunkAnswer) => void;
  /** The step-up dialog (session.requestStepUp): true once the PIN was accepted. */
  askPin: () => Promise<boolean>;
  /** Checked between chunks ("Arrêter"). */
  stopped?: () => boolean;
  /** Network, 5xx and import_busy are sent again on the same fromRow, this many times. */
  retries?: number;
  sleep?: (ms: number) => Promise<void>;
}

const RETRYABLE = new Set(['network', 'import_busy', 'internal', 'unavailable']);
export function isRetryable(e: unknown): boolean {
  return e instanceof ApiFailure && (RETRYABLE.has(e.code) || e.status >= 500);
}
export const isPinRequired = (e: unknown) => e instanceof ApiFailure && e.status === 401 && e.code === 'pin_required';

/**
 * Sends chunk after chunk from `fromRow` until the server says done. A lost answer is harmless: the same
 * fromRow is sent again and the server answers the stored state (replay). pin_required (every run chunk
 * is a PIN call; the PIN window may pass mid-way) asks the PIN and sends the same chunk again.
 */
export async function chunkLoop(o: LoopOptions): Promise<LoopEnd> {
  const sleep = o.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)));
  const retries = o.retries ?? 3;
  let from = o.fromRow;
  let last: ChunkAnswer | null = null;
  let tries = 0;
  for (;;) {
    if (o.stopped?.()) return { kind: 'paused', nextRow: from, last, reason: 'stopped' };
    let a: ChunkAnswer;
    try {
      a = await o.send(from);
    } catch (e) {
      if (isPinRequired(e)) {
        if (!(await o.askPin())) return { kind: 'paused', nextRow: from, last, reason: 'pin_cancelled' };
        continue;
      }
      if (isRetryable(e) && tries < retries) {
        tries += 1;
        await sleep(500 * 2 ** (tries - 1));
        continue;
      }
      return { kind: 'failed', nextRow: from, last, error: e };
    }
    tries = 0;
    last = a;
    o.onChunk(a);
    if (a.done) return { kind: 'done', last: a };
    // all or nothing refused: the server recorded the outcome as a check, status back to checked
    if (o.phase === 'run' && a.status !== 'importing') return { kind: 'refused', last: a };
    if (o.phase === 'check' && a.status !== 'checking') return { kind: 'failed', nextRow: a.nextRow, last: a, error: new ApiFailure(409, 'invalid_transition') };
    // never loop on the same place
    if (a.nextRow <= from && !a.replay) return { kind: 'failed', nextRow: a.nextRow, last: a, error: new ApiFailure(409, 'invalid_transition') };
    from = a.nextRow;
  }
}

/** The French key of a failure on this screen (views:import.errors.*). */
export function problemKey(e: unknown): string {
  if (e instanceof FileRefusal) return `file.${e.code}`;
  if (!(e instanceof ApiFailure)) return 'generic';
  if (e.code === 'network' || e.status >= 500) return 'network';
  const known = ['import_busy', 'import_column_pruned', 'quota_exceeded', 'forbidden_role', 'pack_off', 'account_read_only', 'account_blocked', 'stale', 'invalid_transition', 'not_found', 'too_large', 'invalid_input', 'totals_mismatch'];
  return known.includes(e.code) ? e.code : 'generic';
}
