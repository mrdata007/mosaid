// The xlsx gate (plan D3 step 4). Our own code, Node zlib only. An uploaded .xlsx is a ZIP we do
// not trust: we read its central directory and local headers ourselves, refuse anything odd, inflate
// the XML parts ourselves with a hard output cap (so a zip bomb that lies about its sizes stops
// after its declared size + 1 byte), refuse DTDs, count the rows of the sheet to read, and re-pack
// the checked parts into a fresh uncompressed ZIP. Only that clean ZIP reaches read-excel-file, so
// no second zip reader can see something this file did not check.
//
// Also the ZIP writer used by xlsx-write.ts (stored entries, no compression).
import { crc32, inflateRawSync } from 'node:zlib';
import type { ImportFileErrorCode } from '@erp/contract';
import { zipKind } from '../files/drive-sniff.js';

export const XLSX_LIMITS = {
  /** Entries in the ZIP (an Excel file has 10-30). */
  maxEntries: 100,
  /** Real (inflated) bytes of one XML part. */
  maxPartBytes: 30 * 1024 * 1024,
  /** Real bytes of all XML parts together. */
  maxTotalBytes: 40 * 1024 * 1024,
  /** Styled blank rows tolerated past the row cap before the file is refused unread. */
  rowSlack: 1000,
  /** Highest column a cell may name before parsing (the 60-column cap applies after). */
  maxColumnIndex: 256,
} as const;

/** A refusal from the gate; parse.ts turns it into an ImportFileError with the same code. */
export class XlsxRefusal extends Error {
  constructor(readonly code: ImportFileErrorCode) {
    super(code);
    this.name = 'XlsxRefusal';
  }
}

const refuse = (code: ImportFileErrorCode): never => {
  throw new XlsxRefusal(code);
};

const SIG_LOCAL = 0x04034b50;
const SIG_CENTRAL = 0x02014b50;
const SIG_EOCD = 0x06054b50;
const SIG_ZIP64_LOCATOR = 0x07064b50;
const XLSX_MIME = 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';

/** Same families as drive-sniff's EXCEL_PARTS (an Excel file holds nothing else). */
const EXCEL_PARTS = [/^\[Content_Types\]\.xml$/, /^_rels\//, /^docProps\//, /^customXml\//, /^xl\//];
/** drive-sniff's FORBIDDEN_PART, widened: code, macros, OLE objects, ActiveX, embedded programs. */
const FORBIDDEN_PART =
  /(vbaProject|vbaData|vbaProjectSignature|\/activeX\/|\/embeddings\/|\/oleObject|\.(bin|exe|dll|js|vbs|vba|bat|cmd|ps1|scr|msi|jar|com|hta|wsf|lnk)$)/i;
/** Allowed .bin parts (printer settings only). */
const ALLOWED_BIN = /^xl\/printerSettings\/printerSettings\d+\.bin$/;

interface ZipEntry {
  name: string;
  flags: number;
  method: number;
  crc: number;
  compSize: number;
  size: number;
  localOffset: number;
  dataStart: number;
}

/** Central directory + local headers, checked. Every refusal is unsafe_file unless the file is no ZIP at all. */
function readZip(buf: Buffer): ZipEntry[] {
  let eocd = -1;
  for (let p = buf.length - 22; p >= Math.max(0, buf.length - 22 - 0xffff); p--) {
    if (buf.readUInt32LE(p) === SIG_EOCD && p + 22 + buf.readUInt16LE(p + 20) === buf.length) {
      eocd = p;
      break;
    }
  }
  if (eocd < 0) refuse('unsupported_type');
  if (eocd >= 20 && buf.readUInt32LE(eocd - 20) === SIG_ZIP64_LOCATOR) refuse('unsafe_file');
  const disk = buf.readUInt16LE(eocd + 4);
  const cdDisk = buf.readUInt16LE(eocd + 6);
  const entriesHere = buf.readUInt16LE(eocd + 8);
  const entries = buf.readUInt16LE(eocd + 10);
  const cdSize = buf.readUInt32LE(eocd + 12);
  const cdOffset = buf.readUInt32LE(eocd + 16);
  if (entries === 0xffff || cdSize === 0xffffffff || cdOffset === 0xffffffff) refuse('unsafe_file'); // ZIP64
  if (disk !== 0 || cdDisk !== 0 || entriesHere !== entries) refuse('unsafe_file');
  if (entries === 0) refuse('unsupported_type');
  if (entries > XLSX_LIMITS.maxEntries) refuse('unsafe_file');
  if (cdOffset + cdSize !== eocd) refuse('unsafe_file');

  const out: ZipEntry[] = [];
  const seen = new Set<string>();
  let p = cdOffset;
  for (let n = 0; n < entries; n++) {
    if (p + 46 > eocd || buf.readUInt32LE(p) !== SIG_CENTRAL) refuse('unsafe_file');
    const flags = buf.readUInt16LE(p + 8);
    const method = buf.readUInt16LE(p + 10);
    const crc = buf.readUInt32LE(p + 16);
    const compSize = buf.readUInt32LE(p + 20);
    const size = buf.readUInt32LE(p + 24);
    const nameLen = buf.readUInt16LE(p + 28);
    const extraLen = buf.readUInt16LE(p + 30);
    const commentLen = buf.readUInt16LE(p + 32);
    const diskStart = buf.readUInt16LE(p + 34);
    const localOffset = buf.readUInt32LE(p + 42);
    const end = p + 46 + nameLen + extraLen + commentLen;
    if (end > eocd) refuse('unsafe_file');
    // bit 0 encrypted, bit 6 strong encryption, bit 13 central directory encrypted
    if (flags & (0x1 | 0x40 | 0x2000)) refuse('unsafe_file');
    if (method !== 0 && method !== 8) refuse('unsafe_file');
    if (compSize === 0xffffffff || size === 0xffffffff || localOffset === 0xffffffff || diskStart !== 0) refuse('unsafe_file');
    for (let e = p + 46 + nameLen; e + 4 <= p + 46 + nameLen + extraLen; ) {
      const id = buf.readUInt16LE(e);
      const len = buf.readUInt16LE(e + 2);
      if (id === 0x0001 || id === 0x9901) refuse('unsafe_file'); // ZIP64 sizes, AES encryption
      e += 4 + len;
    }
    const nameBytes = buf.subarray(p + 46, p + 46 + nameLen);
    let name = '';
    try {
      name = new TextDecoder('utf-8', { fatal: true }).decode(nameBytes);
    } catch {
      refuse('unsafe_file');
    }
    if (
      name === '' ||
      /[\u0000-\u001f\u007f\\:]/.test(name) ||
      name.startsWith('/') ||
      name.includes('//') ||
      name.split('/').some((seg) => seg === '..' || seg === '.')
    ) {
      refuse('unsafe_file');
    }
    const lower = name.toLowerCase();
    if (seen.has(lower)) refuse('unsafe_file');
    seen.add(lower);
    out.push({ name, flags, method, crc, compSize, size, localOffset, dataStart: 0 });
    p = end;
  }
  if (p !== eocd) refuse('unsafe_file');

  // Local headers: same name and method as the central directory, data inside the file, no overlap.
  for (const e of out) {
    const lp = e.localOffset;
    if (lp + 30 > cdOffset || buf.readUInt32LE(lp) !== SIG_LOCAL) refuse('unsafe_file');
    const lflags = buf.readUInt16LE(lp + 6);
    const lmethod = buf.readUInt16LE(lp + 8);
    const lnameLen = buf.readUInt16LE(lp + 26);
    const lextraLen = buf.readUInt16LE(lp + 28);
    if (lflags & (0x1 | 0x40) || lmethod !== e.method) refuse('unsafe_file');
    const lname = buf.subarray(lp + 30, lp + 30 + lnameLen).toString('utf8');
    if (lname !== e.name) refuse('unsafe_file');
    e.dataStart = lp + 30 + lnameLen + lextraLen;
    if (e.dataStart + e.compSize > cdOffset) refuse('unsafe_file');
  }
  const byOffset = [...out].sort((a, b) => a.localOffset - b.localOffset);
  for (let i = 1; i < byOffset.length; i++) {
    const prev = byOffset[i - 1]!;
    if (byOffset[i]!.localOffset < prev.dataStart + prev.compSize) refuse('unsafe_file'); // overlapping entries
  }
  return out;
}

/** The real bytes of one entry, never more than its declared size (+1 byte to notice a lie). */
function inflateEntry(buf: Buffer, e: ZipEntry): Buffer {
  const raw = buf.subarray(e.dataStart, e.dataStart + e.compSize);
  let data: Buffer;
  if (e.method === 0) {
    data = raw;
  } else {
    try {
      data = inflateRawSync(raw, { maxOutputLength: e.size + 1 });
    } catch {
      return refuse('unsafe_file'); // more bytes than declared (a lying bomb), or broken data
    }
  }
  if (data.length !== e.size || crc32(data) !== e.crc) refuse('unsafe_file');
  return data;
}

/** Refuses DTDs and entity declarations (XXE, billion laughs), UTF-16 parts and NUL bytes. */
function checkXml(data: Buffer): void {
  if (data.length >= 2 && ((data[0] === 0xff && data[1] === 0xfe) || (data[0] === 0xfe && data[1] === 0xff))) refuse('unsafe_file');
  if (data.includes(0)) refuse('unsafe_file');
  for (let i = data.indexOf('<!'); i >= 0; i = data.indexOf('<!', i + 2)) {
    const next = data[i + 2] ?? 0;
    // '<!--' comments and '<![CDATA[' are fine; '<!DOCTYPE', '<!ENTITY', '<!ELEMENT', ... are not.
    if ((next >= 0x41 && next <= 0x5a) || (next >= 0x61 && next <= 0x7a)) refuse('unsafe_file');
  }
}

function xmlUnescape(s: string): string {
  return s.replace(/&(amp|lt|gt|quot|apos|#\d+|#x[0-9a-f]+);/gi, (_, ent: string) => {
    const e = ent.toLowerCase();
    if (e === 'amp') return '&';
    if (e === 'lt') return '<';
    if (e === 'gt') return '>';
    if (e === 'quot') return '"';
    if (e === 'apos') return "'";
    const code = e.startsWith('#x') ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10);
    return code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : '';
  });
}

function attrs(tagBody: string): Record<string, string> {
  const out: Record<string, string> = {};
  for (const m of tagBody.matchAll(/([A-Za-z_][\w.:-]*)\s*=\s*("([^"]*)"|'([^']*)')/g)) {
    out[m[1] as string] = xmlUnescape(m[3] ?? m[4] ?? '');
  }
  return out;
}

interface SheetRef {
  name: string;
  part: string | null;
}

/** Sheet names in workbook order with their part path (from xl/_rels/workbook.xml.rels). */
function listSheets(workbook: string, rels: string | undefined): SheetRef[] {
  const targets = new Map<string, string>();
  for (const m of (rels ?? '').matchAll(/<(?:[\w.-]+:)?Relationship\b([^>]*)>/g)) {
    const a = attrs(m[1] ?? '');
    if (a.Id && a.Target) targets.set(a.Id, a.Target);
  }
  const sheets: SheetRef[] = [];
  for (const m of workbook.matchAll(/<(?:[\w.-]+:)?sheet\b([^>]*)>/g)) {
    const a = attrs(m[1] ?? '');
    const rid = Object.entries(a).find(([k]) => /(^|:)id$/.test(k) && k !== 'sheetId')?.[1];
    const target = rid ? targets.get(rid) : undefined;
    let part: string | null = null;
    if (target) {
      const t = target.startsWith('/') ? target.slice(1) : `xl/${target.replace(/^\.\//, '')}`;
      part = t.split('/').some((s) => s === '..') ? null : t;
    }
    sheets.push({ name: a.name ?? '', part });
  }
  return sheets;
}

const foldName = (s: string) =>
  s
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .toLowerCase()
    .trim();

function columnIndex(letters: string): number {
  let n = 0;
  for (const ch of letters.toUpperCase()) n = n * 26 + (ch.charCodeAt(0) - 64);
  return n;
}

/** Counts rows / checks row and column indexes of a sheet part before any parsing. */
function checkSheetSize(xml: string, maxRows: number): void {
  const rowLimit = maxRows + 1 + XLSX_LIMITS.rowSlack;
  let rows = 0;
  for (const m of xml.matchAll(/<(?:[A-Za-z_][\w.-]*:)?row\b([^>]*)>/g)) {
    rows++;
    if (rows > rowLimit) refuse('too_many_rows');
    const r = /\br\s*=\s*["'](\d+)["']/.exec(m[1] ?? '');
    if (r && Number(r[1]) > rowLimit) refuse('too_many_rows');
  }
  for (const m of xml.matchAll(/<(?:[A-Za-z_][\w.-]*:)?c\b([^>]*)>/g)) {
    const ref = /\br\s*=\s*["']([A-Za-z]{1,4})(\d+)["']/.exec(m[1] ?? '');
    if (!ref) continue;
    if (columnIndex(ref[1] as string) > XLSX_LIMITS.maxColumnIndex) refuse('too_many_columns');
    if (Number(ref[2]) > rowLimit) refuse('too_many_rows');
  }
}

export interface CleanXlsx {
  /** A fresh, uncompressed ZIP holding only the checked XML parts. */
  zip: Buffer;
  /** The sheet to read (preferSheet when the workbook has it, else the first sheet). */
  sheetName: string;
  sheetNames: string[];
}

/** Checks an uploaded xlsx and re-packs it. Throws XlsxRefusal. `bytes` must start with "PK\x03\x04". */
export function sanitizeXlsx(bytes: Buffer, opts: { maxRows: number; preferSheet?: string }): CleanXlsx {
  const entries = readZip(bytes);
  const names = entries.map((e) => e.name);
  for (const name of names) {
    if (FORBIDDEN_PART.test(name) && !ALLOWED_BIN.test(name)) refuse('unsafe_file');
  }
  if (!names.includes('[Content_Types].xml') || !names.includes('xl/workbook.xml')) refuse('unsupported_type'); // docx, ods, a plain zip...
  if (!names.every((n) => EXCEL_PARTS.some((r) => r.test(n)))) refuse('unsafe_file');
  // Defence in depth: the Drive rules must agree this is an xlsx.
  if (zipKind(bytes, bytes.length) !== XLSX_MIME) refuse('unsafe_file');

  let declared = 0;
  const parts = new Map<string, Buffer>();
  const kept: ZipEntry[] = [];
  for (const e of entries) {
    if (e.name.endsWith('/')) continue; // directory entry
    if (!/\.(xml|rels)$/i.test(e.name)) continue; // images, printer settings: never read, never passed on
    if (e.size > XLSX_LIMITS.maxPartBytes) refuse('unsafe_file'); // honest bomb: refused before inflating
    declared += e.size;
    if (declared > XLSX_LIMITS.maxTotalBytes) refuse('unsafe_file');
    kept.push(e);
  }
  for (const e of kept) {
    const data = inflateEntry(bytes, e);
    checkXml(data);
    parts.set(e.name, data);
  }

  const contentTypes = parts.get('[Content_Types].xml')!.toString('utf8');
  if (/macroEnabled|vbaProject|\.addin/i.test(contentTypes)) refuse('unsafe_file');

  const sheets = listSheets(parts.get('xl/workbook.xml')!.toString('utf8'), parts.get('xl/_rels/workbook.xml.rels')?.toString('utf8'));
  if (sheets.length === 0) refuse('empty_file');
  const wanted = opts.preferSheet ? foldName(opts.preferSheet) : null;
  const chosen = (wanted !== null ? sheets.find((s) => foldName(s.name) === wanted) : undefined) ?? sheets[0]!;
  const chosenPart = chosen.part ? parts.get(chosen.part) : undefined;
  if (chosenPart) {
    checkSheetSize(chosenPart.toString('latin1'), opts.maxRows);
  } else {
    // Unusual layout: check every worksheet part.
    for (const [name, data] of parts) {
      if (/^xl\/worksheets\/[^/]+\.xml$/.test(name)) checkSheetSize(data.toString('latin1'), opts.maxRows);
    }
  }

  const zip = writeStoredZip(kept.map((e) => ({ name: e.name, data: parts.get(e.name)! })));
  return { zip, sheetName: chosen.name, sheetNames: sheets.map((s) => s.name) };
}

export interface ZipInput {
  name: string;
  data: Buffer;
}

/** A plain ZIP of stored (uncompressed) entries, fixed date 1980-01-01. Names must be unique. */
export function writeStoredZip(entries: readonly ZipInput[]): Buffer {
  if (entries.length > 0xfffe) throw new Error('zip_too_many_entries');
  const locals: Buffer[] = [];
  const centrals: Buffer[] = [];
  let offset = 0;
  for (const { name, data } of entries) {
    const nameBuf = Buffer.from(name, 'utf8');
    const crc = crc32(data);
    const flags = /[^\x20-\x7e]/.test(name) ? 0x0800 : 0; // UTF-8 names
    const local = Buffer.alloc(30);
    local.writeUInt32LE(SIG_LOCAL, 0);
    local.writeUInt16LE(20, 4); // version needed
    local.writeUInt16LE(flags, 6);
    local.writeUInt16LE(0, 8); // stored
    local.writeUInt16LE(0, 10); // time 00:00
    local.writeUInt16LE(0x21, 12); // date 1980-01-01
    local.writeUInt32LE(crc, 14);
    local.writeUInt32LE(data.length, 18);
    local.writeUInt32LE(data.length, 22);
    local.writeUInt16LE(nameBuf.length, 26);
    local.writeUInt16LE(0, 28);
    locals.push(local, nameBuf, data);

    const central = Buffer.alloc(46);
    central.writeUInt32LE(SIG_CENTRAL, 0);
    central.writeUInt16LE(20, 4); // made by
    central.writeUInt16LE(20, 6); // needed
    central.writeUInt16LE(flags, 8);
    central.writeUInt16LE(0, 10);
    central.writeUInt16LE(0, 12);
    central.writeUInt16LE(0x21, 14);
    central.writeUInt32LE(crc, 16);
    central.writeUInt32LE(data.length, 20);
    central.writeUInt32LE(data.length, 24);
    central.writeUInt16LE(nameBuf.length, 28);
    central.writeUInt32LE(offset, 42);
    centrals.push(central, nameBuf);
    offset += 30 + nameBuf.length + data.length;
  }
  const cd = Buffer.concat(centrals);
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(SIG_EOCD, 0);
  eocd.writeUInt16LE(entries.length, 8);
  eocd.writeUInt16LE(entries.length, 10);
  eocd.writeUInt32LE(cd.length, 12);
  eocd.writeUInt32LE(offset, 16);
  return Buffer.concat([...locals, cd, eocd]);
}
