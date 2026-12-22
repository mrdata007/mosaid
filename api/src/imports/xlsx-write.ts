// Our own small xlsx writer (plan D8): templates and result reports. Uncompressed ZIP (the writer
// of xlsx-safe.ts), inline strings, no shared strings, no second library. Every text goes through
// safeCell, so no caller can forget to neutralise a formula-looking value; numbers are written as
// number cells (a number cell can never be a formula). Columns listed in `textColumns` are
// formatted as Text, so Excel keeps the leading zeros of an ICE / phone typed in later.
import { writeStoredZip } from './xlsx-safe.js';

export type WriteCell = string | number | boolean | null;

export interface XlsxSheet {
  /** 1-31 characters, none of [ ] : * ? / \ ; unique in the workbook (case ignored). */
  name: string;
  /** First row = header (bold, frozen). */
  rows: readonly (readonly WriteCell[])[];
  /** 0-based columns formatted as Text (whole column, including cells typed later). */
  textColumns?: readonly number[];
  /** Column widths in characters, by 0-based column (default 18). */
  widths?: readonly number[];
  /** Freeze and bold the first row (default true). */
  header?: boolean;
}

const MAX_CELL = 32_767;
// = + - @ (also full-width ＝ ＋ － ＠), alone or after leading spaces / line breaks; or a leading tab / CR / LF.
const FORMULA_START = /^[\t\r\n]|^[\s 　]*[=+\-@＝＋－＠]/;
// XML 1.0 forbids these; lone surrogates too.
const XML_INVALID = /[\u0000-\u0008\u000b\u000c\u000e-\u001f￾￿]|[\ud800-\udbff](?![\udc00-\udfff])|(?<![\ud800-\udbff])[\udc00-\udfff]/g;

/**
 * The text a cell is written with. Text starting with = + - @ (full-width too, also after leading
 * spaces or line breaks), tab, CR or LF gets a leading ' so no
 * spreadsheet ever runs it as a formula; booleans -> oui / non; null -> ''.
 */
export function safeCell(v: WriteCell): string {
  if (v === null) return '';
  if (typeof v === 'boolean') return v ? 'oui' : 'non';
  const s = (typeof v === 'number' ? (Number.isFinite(v) ? String(v) : '') : v).replace(XML_INVALID, '');
  const out = FORMULA_START.test(s) ? `'${s}` : s;
  return out.length > MAX_CELL ? out.slice(0, MAX_CELL) : out;
}

/**
 * The text safeCell was given, from the text it wrote: takes off the one ' it puts before a formula start. Any other
 * leading ' is somebody's own text ("'Aïn Chock") and stays.
 */
export function readSafeCell(s: string): string {
  return s.startsWith("'") && FORMULA_START.test(s.slice(1)) ? s.slice(1) : s;
}

const esc = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

export function columnLetters(index: number): string {
  let n = index + 1;
  let s = '';
  while (n > 0) {
    const r = (n - 1) % 26;
    s = String.fromCharCode(65 + r) + s;
    n = Math.floor((n - 1) / 26);
  }
  return s;
}

const NS_MAIN = 'http://schemas.openxmlformats.org/spreadsheetml/2006/main';
const NS_REL = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';
const NS_PKG_REL = 'http://schemas.openxmlformats.org/package/2006/relationships';
const XML_HEAD = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n';

// Styles: 0 normal, 1 Text (@), 2 bold header, 3 bold header of a Text column.
const STYLES =
  XML_HEAD +
  `<styleSheet xmlns="${NS_MAIN}">` +
  '<fonts count="2"><font><sz val="11"/><name val="Calibri"/><family val="2"/></font><font><b/><sz val="11"/><name val="Calibri"/><family val="2"/></font></fonts>' +
  '<fills count="2"><fill><patternFill patternType="none"/></fill><fill><patternFill patternType="gray125"/></fill></fills>' +
  '<borders count="1"><border><left/><right/><top/><bottom/><diagonal/></border></borders>' +
  '<cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs>' +
  '<cellXfs count="4">' +
  '<xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0"/>' +
  '<xf numFmtId="49" fontId="0" fillId="0" borderId="0" xfId="0" applyNumberFormat="1"/>' +
  '<xf numFmtId="0" fontId="1" fillId="0" borderId="0" xfId="0" applyFont="1"/>' +
  '<xf numFmtId="49" fontId="1" fillId="0" borderId="0" xfId="0" applyNumberFormat="1" applyFont="1"/>' +
  '</cellXfs>' +
  '<cellStyles count="1"><cellStyle name="Normal" xfId="0" builtinId="0"/></cellStyles>' +
  '</styleSheet>';

function checkNames(sheets: readonly XlsxSheet[]): void {
  if (sheets.length < 1 || sheets.length > 10) throw new Error('xlsx_sheet_count');
  const seen = new Set<string>();
  for (const s of sheets) {
    if (s.name.length < 1 || s.name.length > 31 || /[[\]:*?/\\]/.test(s.name) || /^'|'$/.test(s.name) || XML_INVALID.test(s.name)) {
      XML_INVALID.lastIndex = 0;
      throw new Error('xlsx_sheet_name');
    }
    const k = s.name.toLowerCase();
    if (seen.has(k)) throw new Error('xlsx_sheet_name');
    seen.add(k);
  }
}

function sheetXml(sheet: XlsxSheet, selected: boolean): string {
  const header = sheet.header !== false && sheet.rows.length > 0;
  const text = new Set(sheet.textColumns ?? []);
  const width = Math.max(0, ...sheet.rows.map((r) => r.length), ...(sheet.textColumns ?? []).map((c) => c + 1), sheet.widths?.length ?? 0);
  const parts: string[] = [XML_HEAD, `<worksheet xmlns="${NS_MAIN}" xmlns:r="${NS_REL}">`];
  const last = sheet.rows.length > 0 && width > 0 ? `${columnLetters(width - 1)}${sheet.rows.length}` : 'A1';
  parts.push(`<dimension ref="${last === 'A1' ? 'A1' : `A1:${last}`}"/>`);
  parts.push(`<sheetViews><sheetView workbookViewId="0"${selected ? ' tabSelected="1"' : ''}>`);
  if (header) parts.push('<pane ySplit="1" topLeftCell="A2" activePane="bottomLeft" state="frozen"/><selection pane="bottomLeft"/>');
  parts.push('</sheetView></sheetViews><sheetFormatPr defaultRowHeight="15"/>');
  if (width > 0) {
    parts.push('<cols>');
    for (let c = 0; c < width; c++) {
      const w = Math.min(Math.max(sheet.widths?.[c] ?? 18, 2), 100);
      parts.push(`<col min="${c + 1}" max="${c + 1}" width="${w}" customWidth="1"${text.has(c) ? ' style="1"' : ''}/>`);
    }
    parts.push('</cols>');
  }
  parts.push('<sheetData>');
  sheet.rows.forEach((row, r) => {
    const isHeader = header && r === 0;
    const cells: string[] = [];
    row.forEach((v, c) => {
      if (v === null || v === '') return;
      const ref = `${columnLetters(c)}${r + 1}`;
      const style = isHeader ? (text.has(c) ? 3 : 2) : text.has(c) ? 1 : 0;
      const s = style ? ` s="${style}"` : '';
      if (typeof v === 'number' && Number.isFinite(v) && !text.has(c)) {
        cells.push(`<c r="${ref}"${s}><v>${v}</v></c>`);
      } else {
        const t = safeCell(v);
        if (t === '') return;
        cells.push(`<c r="${ref}"${s} t="inlineStr"><is><t xml:space="preserve">${esc(t)}</t></is></c>`);
      }
    });
    if (cells.length > 0) parts.push(`<row r="${r + 1}">${cells.join('')}</row>`);
  });
  parts.push('</sheetData></worksheet>');
  return parts.join('');
}

/** An .xlsx file (1-10 sheets) as bytes. Throws Error('xlsx_sheet_name' | 'xlsx_sheet_count') on bad names. */
export function writeXlsx(sheets: readonly XlsxSheet[]): Buffer {
  checkNames(sheets);
  const n = sheets.length;
  const contentTypes =
    XML_HEAD +
    '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">' +
    '<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>' +
    '<Default Extension="xml" ContentType="application/xml"/>' +
    '<Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/>' +
    sheets
      .map((_, i) => `<Override PartName="/xl/worksheets/sheet${i + 1}.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>`)
      .join('') +
    '<Override PartName="/xl/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml"/>' +
    '</Types>';
  const rootRels =
    XML_HEAD +
    `<Relationships xmlns="${NS_PKG_REL}">` +
    '<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/>' +
    '</Relationships>';
  const workbook =
    XML_HEAD +
    `<workbook xmlns="${NS_MAIN}" xmlns:r="${NS_REL}"><bookViews><workbookView activeTab="0"/></bookViews><sheets>` +
    sheets.map((s, i) => `<sheet name="${esc(s.name)}" sheetId="${i + 1}" r:id="rId${i + 1}"/>`).join('') +
    '</sheets></workbook>';
  const workbookRels =
    XML_HEAD +
    `<Relationships xmlns="${NS_PKG_REL}">` +
    sheets
      .map((_, i) => `<Relationship Id="rId${i + 1}" Type="${NS_REL}/worksheet" Target="worksheets/sheet${i + 1}.xml"/>`)
      .join('') +
    `<Relationship Id="rId${n + 1}" Type="${NS_REL}/styles" Target="styles.xml"/>` +
    '</Relationships>';
  return writeStoredZip([
    { name: '[Content_Types].xml', data: Buffer.from(contentTypes, 'utf8') },
    { name: '_rels/.rels', data: Buffer.from(rootRels, 'utf8') },
    { name: 'xl/workbook.xml', data: Buffer.from(workbook, 'utf8') },
    { name: 'xl/_rels/workbook.xml.rels', data: Buffer.from(workbookRels, 'utf8') },
    { name: 'xl/styles.xml', data: Buffer.from(STYLES, 'utf8') },
    ...sheets.map((s, i) => ({ name: `xl/worksheets/sheet${i + 1}.xml`, data: Buffer.from(sheetXml(s, i === 0), 'utf8') })),
  ]);
}
