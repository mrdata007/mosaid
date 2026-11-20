// Uploaded import file -> header + rows (plan D3). The type comes from the bytes only (the file
// name is never looked at). xlsx: the gate in xlsx-safe.ts, then read-excel-file in a worker thread
// (15 s, memory-capped, one parse at a time per process: a second waits, a third is refused).
// CSV: our own reader (contract), UTF-8 else Windows-1252. Then the same caps for both formats.
// Nothing is written to disk; no cell value is ever logged.
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { Worker } from 'node:worker_threads';
import { FILE_MAX_BYTES, decodeText, parseCsv, type ImportCell, type ImportFileErrorCode } from '@erp/contract';
import { sniffMime } from '../files/sniff.js';
import { XLSX_LIMITS, XlsxRefusal, sanitizeXlsx } from './xlsx-safe.js';

export class ImportFileError extends Error {
  constructor(public code: ImportFileErrorCode) {
    super(code);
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
}

export const IMPORT_MAX_COLUMNS = 60;
export const IMPORT_MAX_CELL_CHARS = 2000;
const PARSE_TIMEOUT_MS = 15_000;
const WORKER_OLD_GEN_MB = 256;

function workerLimits() {
  // Tests lower it to prove an out-of-memory parse is refused; it can only be lowered, never raised.
  const v = Number(process.env.IMPORT_PARSE_MEMORY_MB);
  const old = Number.isFinite(v) && v > 0 ? Math.min(v, WORKER_OLD_GEN_MB) : WORKER_OLD_GEN_MB;
  return { maxOldGenerationSizeMb: old, maxYoungGenerationSizeMb: Math.min(32, old), stackSizeMb: 4 };
}

const OLE = [0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1];
const startsWith = (b: Buffer, sig: readonly number[]) => b.length >= sig.length && sig.every((x, i) => b[i] === x);

/** Parses an uploaded file. Throws ImportFileError. */
export async function parseUpload(bytes: Buffer, limits: { maxRows: number; preferSheet?: string }): Promise<ParsedSheet> {
  if (bytes.length === 0) throw new ImportFileError('empty_file');
  if (bytes.length > FILE_MAX_BYTES) throw new ImportFileError('too_large');

  if (startsWith(bytes, [0x50, 0x4b, 0x03, 0x04])) {
    let clean;
    try {
      clean = sanitizeXlsx(bytes, limits);
    } catch (e) {
      if (e instanceof XlsxRefusal) throw new ImportFileError(e.code);
      throw new ImportFileError('unsafe_file');
    }
    const matrix = await parseInWorker(clean.zip, clean.sheetName);
    return safeShape('xlsx', clean.sheetName, null, matrix, limits.maxRows);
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
  return safeShape('csv', null, decoded.encoding, records, limits.maxRows);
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

/** Same caps and shape for both formats. */
function shape(
  format: 'xlsx' | 'csv',
  sheetName: string | null,
  encoding: 'utf-8' | 'windows-1252' | null,
  matrix: readonly (readonly ImportCell[])[],
  maxRows: number,
): ParsedSheet {
  if (matrix.length > maxRows + 1 + 2 * XLSX_LIMITS.rowSlack) throw new ImportFileError('too_many_rows');
  const rows: ImportCell[][] = matrix.map((r) => {
    const out = r.map((c): ImportCell => {
      if (typeof c !== 'string') return c ?? null;
      const t = c.trim();
      if (t.length > IMPORT_MAX_CELL_CHARS) throw new ImportFileError('cell_too_long');
      return t === '' ? null : t;
    });
    while (out.length > 0 && isBlank(out[out.length - 1] ?? null)) out.pop();
    return out;
  });
  while (rows.length > 0 && rows[rows.length - 1]!.length === 0) rows.pop();
  const headerIdx = rows.findIndex((r) => r.length > 0);
  if (headerIdx < 0) throw new ImportFileError('empty_file');
  const data = rows.slice(headerIdx + 1);
  let width = 0;
  for (let i = headerIdx; i < rows.length; i++) width = Math.max(width, rows[i]!.length);
  if (width > IMPORT_MAX_COLUMNS) throw new ImportFileError('too_many_columns');
  const filled = data.filter((r) => r.length > 0).length;
  if (filled > maxRows || data.length > maxRows + XLSX_LIMITS.rowSlack) throw new ImportFileError('too_many_rows');
  const header = rows[headerIdx]!;
  const headers = Array.from({ length: width }, (_, j) => {
    const c = header[j] ?? null;
    return c === null ? '' : String(c);
  });
  const padded = data.map((r) => Array.from({ length: width }, (_, j) => r[j] ?? null));
  return { format, sheetName, encoding, headers, rows: padded, headerRow: headerIdx + 1 };
}

// ---------------------------------------------------------------- worker
// One parser thread per API process, started on the first xlsx and kept warm (starting a thread
// under tsx takes seconds on a busy machine). The 15 s limit counts the parse itself; the start
// has its own limit. The thread is killed on a timeout, on any error, after MAX_USES parses and
// after IDLE_MS without work, and never keeps the process alive.

const WORKER_URL = new URL('./xlsx-worker.ts', import.meta.url);
/** The worker is TypeScript: it runs under tsx's loader (in `npm start`, vitest and the CLIs alike). */
const TSX_LOADER = pathToFileURL(join(dirname(createRequire(import.meta.url).resolve('tsx/package.json')), 'dist', 'loader.mjs')).href;
const STARTUP_TIMEOUT_MS = 60_000;
const MAX_USES = 25;
const IDLE_MS = 60_000;

type DoneMsg = { type: 'done'; id: number; ok: true; rows: ImportCell[][] } | { type: 'done'; id: number; ok: false; error: string };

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

function spawn(): ParserThread {
  stats.spawned++;
  const worker = new Worker(WORKER_URL, {
    execArgv: ['--import', TSX_LOADER],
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

async function parseInWorker(zip: Buffer, sheet: string): Promise<ImportCell[][]> {
  await acquire();
  try {
    if (idleTimer) clearTimeout(idleTimer);
    const t = thread ?? (thread = spawn());
    await withTimeout(t.ready, STARTUP_TIMEOUT_MS, () => {
      stats.killed++;
      kill(t);
    });
    t.uses++;
    const id = nextJobId++;
    const copy = new Uint8Array(zip).buffer; // own ArrayBuffer, moved to the thread
    const job = new Promise<ImportCell[][]>((resolve, reject) => {
      t.onDone = (msg) => {
        if (msg.id !== id) return;
        if (msg.ok) resolve(msg.rows);
        else {
          kill(t); // a library error: start clean next time
          reject(new ImportFileError('unsupported_type'));
        }
      };
      t.onDeath = (code) => reject(new ImportFileError(code));
      t.worker.postMessage({ id, zip: copy, sheet }, [copy]);
    });
    try {
      return await withTimeout(job, parseTimeoutMs(), () => {
        stats.killed++;
        kill(t);
      });
    } finally {
      t.onDone = null;
      t.onDeath = null;
      if (thread === t && t.uses >= MAX_USES) kill(t);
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
