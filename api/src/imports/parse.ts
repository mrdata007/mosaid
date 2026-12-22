// Uploaded import file -> header + rows (plan D3). The type comes from the bytes only (the file
// name is never looked at). xlsx: the gate in xlsx-safe.ts, then read-excel-file in a worker thread
// (15 s, memory-capped, one parse at a time per process: a second waits, a third is refused).
// CSV: our own reader (contract), UTF-8 else Windows-1252. Then the same caps for both formats.
// Nothing is written to disk; no cell value is ever logged.
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import { setTimeout as pause } from 'node:timers/promises';
import { pathToFileURL } from 'node:url';
import { Worker } from 'node:worker_threads';
import {
  FILE_MAX_BYTES,
  FORMULA_NO_VALUE,
  HEADER_SCAN_ROWS,
  IMPORT_FILE_ERRORS,
  decodeText,
  isFormulaNoValue,
  maskHeader,
  parseCsv,
  resolveColumns,
  type HeaderSpec,
  type ImportCell,
  type ImportFileErrorCode,
} from '@erp/contract';
import { sniffMime } from '../files/sniff.js';
import { XLSX_LIMITS, XlsxRefusal, sanitizeXlsx, type SheetInfo } from './xlsx-safe.js';
import { readSafeCell } from './xlsx-write.js';

export class ImportFileError extends Error {
  constructor(
    public code: ImportFileErrorCode,
    /** Where, for the person (cell_too_long: { line, column, max }); never a cell value. */
    public params?: Readonly<Record<string, string | number>>,
    /** `cause`: the name of the library's error, for the caller; never sent out. */
    options?: ErrorOptions,
  ) {
    super(code, options);
    this.name = 'ImportFileError';
  }
}

export interface ParsedSheet {
  format: 'xlsx' | 'csv';
  /** The sheet read (xlsx), so the screen can say which; null for CSV. */
  sheetName: string | null;
  encoding: 'utf-8' | 'windows-1252' | null;
  headers: string[];
  /** Data rows after the header, each as long as `headers`; blank rows inside the data are kept (all null). */
  rows: ImportCell[][];
  /** 1-based row (xlsx) / record (CSV) number of the header line: rows[i] is row headerRow + 1 + i. */
  headerRow: number;
  /** Every sheet of the workbook (BUG-2: the screen lets the person pick another); [] for CSV. */
  sheets: SheetInfo[];
  /** BUG-1: the lines the person may take as the header instead (first HEADER_SCAN_ROWS, not empty). */
  headerChoices: { row: number; text: string }[];
  /** BUG-6: hidden columns left out (their header, else their letter). */
  hiddenColumns: string[];
  /** With keepHidden, instead: where the hidden columns stand in `rows` (0-based). */
  hiddenAt?: readonly number[];
}

export interface ParseLimits {
  maxRows: number;
  /** The sheet to read (the person's choice); default: the first neither hidden nor empty. */
  preferSheet?: string | undefined;
  /** The header line (1-based, the person's choice); default: found from headerFields. */
  headerRow?: number | undefined;
  /** The target's fields (labels + aliases) the header line is recognised by. */
  headerFields?: readonly HeaderSpec[] | undefined;
  /**
   * The importer: a file Mosaid wrote itself (refused lines, an exported list) may come back, so the apostrophe
   * safeCell put before a formula start is taken off and the cell reads as it was typed. Left out for a bank
   * statement: never a file of ours, read to the letter.
   */
  ownFiles?: boolean | undefined;
  /** The bank statement: hidden columns stay in the rows. Left out, one could not say that it held the currency, or which way the money goes. */
  keepHidden?: boolean | undefined;
}

export const IMPORT_MAX_COLUMNS = 60;
export const IMPORT_MAX_CELL_CHARS = 2000;
const PARSE_TIMEOUT_MS = 15_000;
const WORKER_OLD_GEN_MB = 256;
const PDF_UNPACKED_MB = 200;

function memoryLimit(mb: number): number {
  // Tests lower it to prove an out-of-memory parse is refused; it can only be lowered, never raised.
  const v = Number(process.env.IMPORT_PARSE_MEMORY_MB);
  return Number.isFinite(v) && v > 0 ? Math.min(v, mb) : mb;
}

function workerLimits() {
  const old = memoryLimit(WORKER_OLD_GEN_MB);
  return { maxOldGenerationSizeMb: old, maxYoungGenerationSizeMb: Math.min(32, old), stackSizeMb: 4 };
}

const OLE = [0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1];
const startsWith = (b: Buffer, sig: readonly number[]) => b.length >= sig.length && sig.every((x, i) => b[i] === x);

/** Parses an uploaded file. Throws ImportFileError. */
export async function parseUpload(bytes: Buffer, limits: ParseLimits): Promise<ParsedSheet> {
  if (bytes.length === 0) throw new ImportFileError('empty_file');
  if (bytes.length > FILE_MAX_BYTES) throw new ImportFileError('too_large');

  if (startsWith(bytes, [0x50, 0x4b, 0x03, 0x04])) {
    let clean;
    try {
      clean = sanitizeXlsx(bytes, { maxRows: limits.maxRows, ...(limits.preferSheet ? { preferSheet: limits.preferSheet } : {}) });
    } catch (e) {
      if (e instanceof XlsxRefusal) throw new ImportFileError(e.code);
      throw new ImportFileError('unsafe_file');
    }
    const matrix = await parseInWorker<ImportCell[]>(clean.zip, clean.sheetName);
    markFormulas(matrix, clean.formulaCells);
    return safeShape({ format: 'xlsx', sheetName: clean.sheetName, encoding: null, sheets: clean.sheets, hiddenColumns: clean.hiddenColumns }, matrix, limits);
  }
  if (startsWith(bytes, OLE)) {
    // Excel's password-protected .xlsx is an OLE file holding an "EncryptedPackage" stream.
    if (bytes.includes(Buffer.from('EncryptedPackage', 'utf16le'))) throw new ImportFileError('unsafe_file');
    throw new ImportFileError('old_xls');
  }
  // An empty or spanned zip; a CSV may well start with the letters "PK".
  if (startsWith(bytes, [0x50, 0x4b, 0x05, 0x06]) || startsWith(bytes, [0x50, 0x4b, 0x07, 0x08]) || sniffMime(bytes)) throw new ImportFileError('unsupported_type');
  if (startsWith(bytes, [0xff, 0xfe]) || startsWith(bytes, [0xfe, 0xff])) throw new ImportFileError('bad_encoding'); // UTF-16 text
  if (bytes.includes(0)) throw new ImportFileError('unsupported_type'); // some other binary file

  const decoded = decodeText(bytes);
  if (!decoded) throw new ImportFileError('bad_encoding');
  const start = decoded.text.replace(/^﻿/, '').trimStart();
  if (start.startsWith('<') || start.startsWith('{\\rtf')) throw new ImportFileError('unsupported_type'); // html, xml, svg, rtf
  let records: string[][];
  try {
    records = parseCsv(decoded.text, { maxRecords: limits.maxRows + 1 + XLSX_LIMITS.rowSlack, maxFields: XLSX_LIMITS.maxColumnIndex });
  } catch (e) {
    const msg = e instanceof Error ? e.message : '';
    if (msg === 'csv_too_many_rows') throw new ImportFileError('too_many_rows');
    if (msg === 'csv_too_many_columns') throw new ImportFileError('too_many_columns');
    throw new ImportFileError('unsupported_type'); // csv_unclosed_quote: a cut or broken file
  }
  return safeShape({ format: 'csv', sheetName: null, encoding: decoded.encoding, sheets: [], hiddenColumns: [] }, records, limits);
}

/** A text of a PDF and its place, in points: its page (from 1), its height from the bottom, its two ends. */
export interface PdfText {
  page: number;
  y: number;
  left: number;
  right: number;
  text: string;
}

/** The texts of a PDF, none when it is a scan. Same limits as an xlsx, and the same turn: one file at a time. Throws ImportFileError. */
export async function parsePdf(bytes: Buffer): Promise<PdfText[]> {
  if (bytes.length > FILE_MAX_BYTES) throw new ImportFileError('too_large');
  return parseInWorker<PdfText>(bytes);
}

/** BUG-7: a formula cell with no saved value (read as empty) gets FORMULA_NO_VALUE in its place. */
function markFormulas(matrix: ImportCell[][], cells: readonly [number, number][]): void {
  for (const [r, c] of cells) {
    const row = matrix[r];
    if (!row || c < 0 || c >= XLSX_LIMITS.maxColumnIndex) continue;
    while (row.length <= c) row.push(null);
    if (row[c] === null || row[c] === undefined) row[c] = FORMULA_NO_VALUE;
  }
}

/** shape(), with any unexpected error (never an internal one) turned into a refusal. */
function safeShape(...args: Parameters<typeof shape>): ParsedSheet {
  try {
    return shape(...args);
  } catch (e) {
    if (e instanceof ImportFileError) throw e;
    throw new ImportFileError('unsupported_type');
  }
}

const isBlank = (c: ImportCell) => c === null;
const isEmptyRow = (r: readonly ImportCell[]) => r.every((c) => c === null || isFormulaNoValue(c));

/** "A", "B", … "AA": a column as Excel names it (0-based index). */
export function columnLetter(i: number): string {
  let n = i + 1;
  let s = '';
  while (n > 0) {
    s = String.fromCharCode(65 + ((n - 1) % 26)) + s;
    n = Math.floor((n - 1) / 26);
  }
  return s;
}

/** Fields a header must name for its line to be taken as the header (the target's labels and aliases). */
export type HeaderFields = readonly HeaderSpec[];

/** How many fields of the target a line names (0 when no list is given). */
function headerScore(row: readonly ImportCell[], fields: HeaderFields | undefined): number {
  if (!fields || fields.length === 0) return 0;
  const texts = row.map((c) => (typeof c === 'string' && !isFormulaNoValue(c) ? c : ''));
  return Object.keys(resolveColumns(texts, fields).index).length;
}

/**
 * BUG-1: the header line. An explicit choice (the person's, 1-based) when that line holds something; else,
 * within the first HEADER_SCAN_ROWS lines, the one naming the most fields of the target (title rows, merged
 * cells and empty rows above it are passed over; the earliest wins a tie); else the first line not empty.
 */
function headerIndex(rows: readonly (readonly ImportCell[])[], fields: HeaderFields | undefined, chosen: number | undefined): number {
  if (chosen !== undefined && chosen >= 1 && chosen <= rows.length && !isEmptyRow(rows[chosen - 1]!)) return chosen - 1;
  const first = rows.findIndex((r) => !isEmptyRow(r));
  if (first < 0) return -1;
  let best = first;
  let bestScore = 0;
  for (let i = first; i < Math.min(rows.length, HEADER_SCAN_ROWS); i++) {
    const s = headerScore(rows[i]!, fields);
    if (s > bestScore) {
      best = i;
      bestScore = s;
    }
  }
  return best;
}

/** The lines the person may take as the header instead: the non-empty ones of the first HEADER_SCAN_ROWS, each with its first cells. */
function headerChoices(rows: readonly (readonly ImportCell[])[]): { row: number; text: string }[] {
  const out: { row: number; text: string }[] = [];
  for (let i = 0; i < Math.min(rows.length, HEADER_SCAN_ROWS); i++) {
    const cells = rows[i]!.filter((c): c is string | number | boolean => c !== null && !isFormulaNoValue(c));
    if (cells.length === 0) continue;
    const text = cells
      .slice(0, 4)
      .map((c) => {
        const t = maskHeader(String(c));
        return t.length > 30 ? `${t.slice(0, 29)}…` : t;
      })
      .join(' · ');
    out.push({ row: i + 1, text });
  }
  return out;
}

interface ShapeInput {
  format: 'xlsx' | 'csv';
  sheetName: string | null;
  encoding: 'utf-8' | 'windows-1252' | null;
  sheets: SheetInfo[];
  /** Hidden columns of the sheet (0-based): left out (BUG-6). */
  hiddenColumns: readonly number[];
}

/** Same caps and shape for both formats. */
function shape(input: ShapeInput, matrix: readonly (readonly ImportCell[])[], limits: ParseLimits): ParsedSheet {
  const { maxRows } = limits;
  if (matrix.length > maxRows + 1 + 2 * XLSX_LIMITS.rowSlack) throw new ImportFileError('too_many_rows');
  const hidden = new Set(limits.keepHidden ? [] : input.hiddenColumns);
  /** visible column -> the sheet's column (0-based) */
  const sheetCol: number[] = [];
  const all: ImportCell[][] = matrix.map((r) =>
    r.map((c): ImportCell => {
      if (typeof c !== 'string') return c ?? null;
      const t = limits.ownFiles ? readSafeCell(c.trim()).trim() : c.trim();
      return t === '' ? null : t;
    }),
  );
  const width0 = all.reduce((w, r) => Math.max(w, r.length), 0);
  for (let j = 0; j < width0; j++) if (!hidden.has(j)) sheetCol.push(j);
  const rows: ImportCell[][] = all.map((r) => {
    const out = hidden.size === 0 ? r.slice() : sheetCol.map((j) => r[j] ?? null);
    while (out.length > 0 && isBlank(out[out.length - 1] ?? null)) out.pop();
    return out;
  });
  while (rows.length > 0 && rows[rows.length - 1]!.length === 0) rows.pop();
  const headerIdx = headerIndex(rows, limits.headerFields, limits.headerRow);
  if (headerIdx < 0) throw new ImportFileError('empty_file');
  const data = rows.slice(headerIdx + 1);
  let width = 0;
  for (let i = headerIdx; i < rows.length; i++) width = Math.max(width, rows[i]!.length);
  if (width > IMPORT_MAX_COLUMNS) throw new ImportFileError('too_many_columns');
  if (data.length > maxRows) throw new ImportFileError('too_many_rows');
  const header = rows[headerIdx]!;
  const headers = Array.from({ length: width }, (_, j) => {
    const c = header[j] ?? null;
    return c === null || isFormulaNoValue(c) ? '' : String(c);
  });
  const longHeader = headers.findIndex((h) => h.length > IMPORT_MAX_CELL_CHARS);
  if (longHeader >= 0) throw new ImportFileError('cell_too_long', {
    line: headerIdx + 1, column: columnLetter(sheetCol[longHeader] ?? longHeader), max: IMPORT_MAX_CELL_CHARS,
  });
  // the hidden columns left out that hold something under the header (named by their header, else letter)
  const hiddenColumns = [...hidden]
    .filter((j) => all.slice(headerIdx).some((r) => r[j] !== null && r[j] !== undefined))
    .map((j) => {
      const h = all[headerIdx]?.[j];
      return typeof h === 'string' && h !== '' && !isFormulaNoValue(h) ? maskHeader(h).slice(0, 100) : columnLetter(j);
    });
  const padded = data.map((r) => Array.from({ length: width }, (_, j) => r[j] ?? null));
  return {
    format: input.format,
    sheetName: input.sheetName,
    encoding: input.encoding,
    headers,
    rows: padded,
    headerRow: headerIdx + 1,
    sheets: input.sheets,
    headerChoices: headerChoices(rows),
    hiddenColumns,
    ...(limits.keepHidden ? { hiddenAt: input.hiddenColumns } : {}),
  };
}

// ---------------------------------------------------------------- worker
// One parser thread per API process, started on the first xlsx and kept warm (starting a thread
// under tsx takes seconds on a busy machine). The 15 s limit counts the parse itself; the start
// has its own limit. The thread is killed on a timeout, on any error, after MAX_USES parses and
// after IDLE_MS without work, and never keeps the process alive.
// A PDF is not cleaned first as an xlsx is: it gets a thread of its own, killed after it.

const PDF_WORKER_URL = new URL('./pdf-worker.ts', import.meta.url);
const WORKER_URL = new URL('./xlsx-worker.ts', import.meta.url);
/** The worker is TypeScript: it runs under tsx's loader (in `npm start`, vitest and the CLIs alike). */
const TSX_LOADER = pathToFileURL(join(dirname(createRequire(import.meta.url).resolve('tsx/package.json')), 'dist', 'loader.mjs')).href;
const STARTUP_TIMEOUT_MS = 60_000;
const MAX_USES = 25;
const IDLE_MS = 60_000;

type DoneMsg = { type: 'done'; id: number; ok: true; rows: unknown[] } | { type: 'done'; id: number; ok: false; error: string };

interface ParserThread {
  worker: Worker;
  ready: Promise<void>;
  uses: number;
  /** Called when the thread dies (error, exit) while a job is running. */
  onDeath: ((code: ImportFileErrorCode) => void) | null;
  onDone: ((msg: DoneMsg) => void) | null;
}

const stats = { spawned: 0, killed: 0, busyRefusals: 0 };
let thread: ParserThread | null = null;
let idleTimer: NodeJS.Timeout | null = null;
let nextJobId = 1;
let running = false;
const waiting: (() => void)[] = [];

/** Counters for tests and health checks (never a cell value). */
export function parserStats(): { spawned: number; killed: number; busyRefusals: number; running: boolean; waiting: number; threadAlive: boolean } {
  return { ...stats, running, waiting: waiting.length, threadAlive: thread !== null };
}

/** Stops the idle parser thread (shutdown; tests). A running parse is not interrupted: returns false. */
export async function stopParserThread(): Promise<boolean> {
  if (running) return false;
  const t = thread;
  if (t) {
    kill(t);
    await t.worker.terminate();
  }
  return true;
}

async function acquire(): Promise<void> {
  if (!running) {
    running = true;
    return;
  }
  if (waiting.length >= 1) {
    stats.busyRefusals++;
    throw new ImportFileError('parser_busy');
  }
  await new Promise<void>((resolve) => waiting.push(resolve));
}

function release(): void {
  const next = waiting.shift();
  if (next) next();
  else running = false;
}

function parseTimeoutMs(): number {
  // Tests shorten it to prove a stuck parse is killed; it can only be lowered, never raised.
  const v = Number(process.env.IMPORT_PARSE_TIMEOUT_MS);
  return Number.isFinite(v) && v > 0 ? Math.min(v, PARSE_TIMEOUT_MS) : PARSE_TIMEOUT_MS;
}

function kill(t: ParserThread): void {
  if (thread === t) thread = null;
  void t.worker.terminate();
}

function spawn(url: URL, execArgv: string[]): ParserThread {
  stats.spawned++;
  const worker = new Worker(url, {
    execArgv,
    resourceLimits: workerLimits(),
    // Piped and thrown away: whatever the library prints never reaches the API logs (it could hold a cell).
    stdout: true,
    stderr: true,
  });
  worker.stdout.resume();
  worker.stderr.resume();
  const t: ParserThread = { worker, ready: Promise.resolve(), uses: 0, onDeath: null, onDone: null };
  t.ready = new Promise<void>((resolve, reject) => {
    worker.on('message', (msg: { type: 'ready' } | DoneMsg) => {
      if (msg.type === 'ready') resolve();
      else t.onDone?.(msg);
    });
    const die = (code: ImportFileErrorCode) => {
      if (thread === t) thread = null;
      reject(new ImportFileError(code));
      t.onDeath?.(code);
    };
    worker.on('error', (err: Error & { code?: string }) => die(err.code === 'ERR_WORKER_OUT_OF_MEMORY' ? 'unsafe_file' : 'unsupported_type'));
    worker.on('exit', () => die('unsafe_file'));
  });
  t.ready.catch(() => undefined); // handled by the job that waits on it
  // After the listeners (adding a 'message' listener refs the port again): an idle thread never
  // keeps the process alive; a running job does, through its ref'd timeout timer.
  worker.unref();
  return t;
}

/** A PDF of a few MB can unpack to gigabytes, outside the heap that workerLimits caps: past PDF_UNPACKED_MB its thread is killed. */
async function limitUnpacking(t: ParserThread): Promise<void> {
  while (t.onDone) {
    const own = await t.worker.getHeapStatistics().catch(() => null); // null: the thread has ended
    if (!own || !t.onDone) return;
    if (own.external_memory > memoryLimit(PDF_UNPACKED_MB) * 1024 * 1024) {
      stats.killed++;
      kill(t); // its death answers the job: unsafe_file
      return;
    }
    await pause(50);
  }
}

function withTimeout<T>(p: Promise<T>, ms: number, onTimeout: () => void): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => {
      onTimeout();
      reject(new ImportFileError('parse_timeout'));
    }, ms);
    p.then(
      (v) => {
        clearTimeout(timer);
        resolve(v);
      },
      (e: unknown) => {
        clearTimeout(timer);
        reject(e);
      },
    );
  });
}

/** The rows of one sheet of a clean xlsx, or (no sheet) the texts of a PDF. */
async function parseInWorker<Row>(file: Buffer, sheet?: string): Promise<Row[]> {
  const isPdf = sheet === undefined;
  await acquire();
  try {
    if (idleTimer) clearTimeout(idleTimer);
    const t = isPdf ? spawn(PDF_WORKER_URL, []) : (thread ??= spawn(WORKER_URL, ['--import', TSX_LOADER]));
    await withTimeout(t.ready, STARTUP_TIMEOUT_MS, () => {
      stats.killed++;
      kill(t);
    });
    t.uses++;
    const id = nextJobId++;
    const copy = new Uint8Array(file).buffer; // own ArrayBuffer, moved to the thread
    const job = new Promise<Row[]>((resolve, reject) => {
      t.onDone = (msg) => {
        if (msg.id !== id) return;
        if (msg.ok) resolve(msg.rows as Row[]);
        else {
          kill(t); // a library error: start clean next time
          reject(new ImportFileError(IMPORT_FILE_ERRORS.find((c) => c === msg.error) ?? 'unsupported_type', undefined, { cause: msg.error }));
        }
      };
      t.onDeath = (code) => reject(new ImportFileError(code));
      t.worker.postMessage(isPdf ? { id, file: copy } : { id, zip: copy, sheet }, [copy]);
    });
    if (isPdf) void limitUnpacking(t);
    try {
      return await withTimeout(job, parseTimeoutMs(), () => {
        stats.killed++;
        kill(t);
      });
    } finally {
      t.onDone = null;
      t.onDeath = null;
      if (isPdf || (thread === t && t.uses >= MAX_USES)) kill(t);
    }
  } finally {
    if (thread) {
      const t = thread;
      idleTimer = setTimeout(() => kill(t), IDLE_MS);
      idleTimer.unref();
    }
    release();
  }
}
