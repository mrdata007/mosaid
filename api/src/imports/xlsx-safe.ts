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

const NAME = /[A-Za-z_][\w.-]*(?::[A-Za-z_][\w.-]*)?/y;
const ATTR = /\s*([A-Za-z_][\w.-]*(?::[A-Za-z_][\w.-]*)?)\s*=\s*(?:"([^"]*)"|'([^']*)')/y;
const localName = (name: string) => (name.includes(':') ? name.slice(name.indexOf(':') + 1) : name);

/**
 * Every element whose local name is `wanted`, with its attributes keyed by LOCAL name, read the
 * way read-excel-file reads them (prefixes dropped, xmlns declarations ignored). A tag holding the
 * same local attribute twice (`id` and `r:id`, `name` and `x:name`) is refused: the library would
 * keep one of them and we must look at the very same value. Comments, CDATA and processing
 * instructions are skipped as the library's parser does. Linear in the input.
 */
function scanTags(xml: string, wanted: string): Map<string, string>[] {
  const out: Map<string, string>[] = [];
  let i = 0;
  while ((i = xml.indexOf('<', i)) >= 0) {
    const skipTo = (open: string, close: string): boolean => {
      if (!xml.startsWith(open, i)) return false;
      const e = xml.indexOf(close, i + open.length);
      if (e < 0) refuse('unsafe_file');
      i = e + close.length;
      return true;
    };
    if (skipTo('<!--', '-->') || skipTo('<![CDATA[', ']]>') || skipTo('<?', '?>')) continue;
    NAME.lastIndex = i + 1;
    const m = NAME.exec(xml);
    if (!m || localName(m[0]) !== wanted) {
      i++;
      continue;
    }
    // Attributes up to '>' (never inside quotes); '<' cannot appear in a tag.
    const attrs = new Map<string, string>();
    let p = NAME.lastIndex;
    for (;;) {
      ATTR.lastIndex = p;
      const a = ATTR.exec(xml);
      if (!a) break;
      p = ATTR.lastIndex;
      const name = a[1] as string;
      if (name === 'xmlns' || name.startsWith('xmlns:')) continue;
      const local = localName(name);
      if (attrs.has(local)) refuse('unsafe_file');
      attrs.set(local, xmlUnescape(a[2] ?? a[3] ?? ''));
    }
    const close = /\s*\/?>/y;
    close.lastIndex = p;
    if (!close.exec(xml)) refuse('unsafe_file');
    out.push(attrs);
    i = close.lastIndex;
  }
  return out;
}

const WORKSHEET_REL = new Set([
  'http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet',
  'http://purl.oclc.org/ooxml/officeDocument/relationships/worksheet',
]);

interface SheetRef {
  name: string;
  /** state="hidden" / "veryHidden" in workbook.xml (BUG-2: never read unless the person picks it). */
  hidden: boolean;
  /** The part read-excel-file will open for this sheet (its own rule: '/x' -> 'x', else 'xl/' + x), or null. */
  part: string | null;
}

/** Sheet names in workbook order with their part, resolved exactly as read-excel-file resolves it. */
function listSheets(workbook: string, rels: string | undefined): SheetRef[] {
  const targets = new Map<string, string>();
  for (const a of scanTags(rels ?? '', 'Relationship')) {
    const id = a.get('Id');
    const target = a.get('Target');
    if (id === undefined || target === undefined || !WORKSHEET_REL.has(a.get('Type') ?? '')) continue;
    if (targets.has(id)) refuse('unsafe_file');
    targets.set(id, target);
  }
  const sheets: SheetRef[] = [];
  const seen = new Set<string>();
  for (const a of scanTags(workbook, 'sheet')) {
    const name = a.get('name');
    const rid = a.get('id');
    if (!name || !rid) refuse('unsafe_file');
    if (seen.has(name!)) refuse('unsafe_file');
    seen.add(name!);
    const target = targets.get(rid!);
    const part = target === undefined || target === '' ? null : target.startsWith('/') ? target.slice(1) : `xl/${target}`;
    const state = a.get('state') ?? 'visible';
    sheets.push({ name: name!, hidden: state === 'hidden' || state === 'veryHidden', part });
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

/** Counts rows / checks every row and column index of a sheet part before any parsing. */
function checkSheetSize(xml: string, maxRows: number): void {
  const rowLimit = maxRows + 1 + XLSX_LIMITS.rowSlack;
  // Every r / prefix:r attribute is checked (the library keeps one of them, we do not guess which).
  const rAttrs = (body: string) => [...body.matchAll(/(?:^|\s)(?:[A-Za-z_][\w.-]*:)?r\s*=\s*(?:"([^"]*)"|'([^']*)')/g)].map((m) => m[1] ?? m[2] ?? '');
  let rows = 0;
  for (const m of xml.matchAll(/<(?:[A-Za-z_][\w.-]*:)?row\b([^>]*)>/g)) {
    rows++;
    if (rows > rowLimit) refuse('too_many_rows');
    for (const r of rAttrs(m[1] ?? '')) {
      if (!/^\d{1,7}$/.test(r) || Number(r) > rowLimit) refuse('too_many_rows');
    }
  }
  for (const m of xml.matchAll(/<(?:[A-Za-z_][\w.-]*:)?c\b([^>]*)>/g)) {
    for (const r of rAttrs(m[1] ?? '')) {
      const ref = /^([A-Za-z]{1,3})(\d{1,7})$/.exec(r);
      if (!ref) refuse('unsafe_file');
      if (columnIndex(ref![1] as string) > XLSX_LIMITS.maxColumnIndex) refuse('too_many_columns');
      if (Number(ref![2]) > rowLimit) refuse('too_many_rows');
    }
  }
}

/** A cell holding a value (`<v>` with something in it, or inline text): the sheet is not empty. */
const HAS_VALUE = /<(?:[A-Za-z_][\w.-]*:)?v>\s*[^<\s]|<(?:[A-Za-z_][\w.-]*:)?t(?:\s[^>]*)?>\s*[^<\s]/;
const HAS_FORMULA = /<(?:[A-Za-z_][\w.-]*:)?f\b/;
/** A cell's opening tag (its attributes; "/" when it closes itself). Linear: never looks past a '>'. */
const CELL_START = /<(?:[A-Za-z_][\w.-]*:)?c\b([^>]*?)(\/?)>/g;
const CELL_REF = /(?:^|\s)(?:[A-Za-z_][\w.-]*:)?r\s*=\s*(?:"([A-Za-z]{1,3})(\d{1,7})"|'([A-Za-z]{1,3})(\d{1,7})')/;
const HAS_V = /<(?:[A-Za-z_][\w.-]*:)?v\b/;
const MAX_FORMULA_CELLS = 10_000;

/**
 * BUG-7: the cells of a sheet holding a formula with NO saved value (no `<v>` at all: a file written by a
 * program, never saved by Excel), as [row, column] 0-based. A formula whose saved result is empty keeps its
 * `<v></v>` and is not one. The library reads such a cell as empty; parse.ts marks it.
 */
function formulaCellsWithoutValue(xml: string): [number, number][] {
  if (!HAS_FORMULA.test(xml)) return [];
  const out: [number, number][] = [];
  // a cell's content = from its opening tag to the next cell's (one pass, no backtracking over the sheet)
  let open: { attrs: string; from: number } | null = null;
  const close = (to: number) => {
    if (!open || out.length >= MAX_FORMULA_CELLS) return;
    const body = xml.slice(open.from, to);
    if (!HAS_FORMULA.test(body) || HAS_V.test(body)) return;
    const ref = CELL_REF.exec(open.attrs);
    if (ref) out.push([Number(ref[2] ?? ref[4]) - 1, columnIndex((ref[1] ?? ref[3]) as string) - 1]);
  };
  for (const m of xml.matchAll(CELL_START)) {
    close(m.index);
    open = m[2] === '/' ? null : { attrs: m[1] ?? '', from: m.index + m[0].length };
  }
  close(xml.length);
  return out;
}

/** BUG-6: the hidden columns of a sheet (`<col min max hidden="1">`), 0-based, never past maxColumnIndex. */
function hiddenColumnsOf(xml: string): number[] {
  const cols = /<(?:[A-Za-z_][\w.-]*:)?cols\b[\s\S]*?<\/(?:[A-Za-z_][\w.-]*:)?cols>/.exec(xml);
  if (!cols) return [];
  const out = new Set<number>();
  for (const a of scanTags(cols[0], 'col')) {
    const hidden = a.get('hidden');
    if (hidden !== '1' && hidden !== 'true') continue;
    const min = Number(a.get('min'));
    const max = Number(a.get('max'));
    if (!Number.isInteger(min) || !Number.isInteger(max) || min < 1 || max < min) continue;
    for (let c = min; c <= Math.min(max, XLSX_LIMITS.maxColumnIndex); c++) out.add(c - 1);
  }
  return [...out].sort((x, y) => x - y);
}

export interface SheetInfo {
  name: string;
  hidden: boolean;
  /** No cell with a value (or a part we cannot read): skipped unless asked for. */
  empty: boolean;
}

export interface CleanXlsx {
  /** A fresh, uncompressed ZIP holding only the checked XML parts. */
  zip: Buffer;
  /**
   * The sheet to read: preferSheet when the workbook has it (hidden or not: the person chose it), else the
   * first sheet that is neither hidden nor empty (BUG-2), else the first one not hidden, else the first.
   */
  sheetName: string;
  sheetNames: string[];
  /** Every sheet in workbook order, for the screen's choice. */
  sheets: SheetInfo[];
  /** Hidden columns of the sheet read, 0-based. */
  hiddenColumns: number[];
  /** Formula cells with no saved value in the sheet read, [row, column] 0-based. */
  formulaCells: [number, number][];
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
  const partOf = (s: SheetRef) => (s.part === null || !/^xl\/.+\.xml$/.test(s.part) ? undefined : parts.get(s.part));
  const infos: SheetInfo[] = sheets.map((s) => {
    const part = partOf(s);
    return { name: s.name, hidden: s.hidden, empty: !part || !HAS_VALUE.test(part.toString('latin1')) };
  });
  const wanted = opts.preferSheet ? foldName(opts.preferSheet) : null;
  const usable = sheets.findIndex((_, i) => !infos[i]!.hidden && !infos[i]!.empty);
  const visible = sheets.findIndex((_, i) => !infos[i]!.hidden);
  const chosen =
    (wanted !== null ? sheets.find((s) => foldName(s.name) === wanted) : undefined) ?? sheets[usable >= 0 ? usable : visible >= 0 ? visible : 0]!;
  // The exact part the library will open must be one we checked; anything else is refused.
  const chosenPart = chosen.part === null ? undefined : parts.get(chosen.part);
  if (!chosenPart || !/^xl\/.+\.xml$/.test(chosen.part ?? '')) refuse('unsafe_file');
  const sheetXml = chosenPart!.toString('latin1');
  checkSheetSize(sheetXml, opts.maxRows);

  const zip = writeStoredZip(kept.map((e) => ({ name: e.name, data: parts.get(e.name)! })));
  return {
    zip,
    sheetName: chosen.name,
    sheetNames: sheets.map((s) => s.name),
    sheets: infos,
    hiddenColumns: hiddenColumnsOf(sheetXml),
    formulaCells: formulaCellsWithoutValue(sheetXml),
  };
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
