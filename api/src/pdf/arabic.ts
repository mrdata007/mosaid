// T02-001: Arabic text in the server PDFs (names, addresses, item labels, notes, company name).
// Helvetica (WinAnsi) has no Arabic glyphs, so a string holding Arabic is drawn here instead of with
// doc.text: split into lines (greedy word wrap, same width rule as pdfkit), each line put in visual
// order by the Unicode bidi algorithm (bidi-js), then drawn run by run: Arabic runs with IBM Plex Sans
// Arabic (the web app's font, OFL, ./fonts), everything else (French, Western digits, punctuation)
// with the caller's Helvetica, as today. Shaping (joined letter forms, lam-alef) is done by fontkit,
// pdfkit's own font engine, from the font's GSUB table: it gets each Arabic run in logical order and
// returns the glyphs shaped and right-to-left.
// A string with no Arabic goes straight to doc.text, so those PDFs keep the same bytes as before.
// [Docs: pdfkit.org/docs/text (fonts, baseline), github.com/lojjic/bidi-js README, pdfkit 0.20.2]
import { readFileSync } from 'node:fs';
import bidiModule from 'bidi-js';
import type PDFDocument from 'pdfkit';

type Doc = InstanceType<typeof PDFDocument>;
type TextOptions = NonNullable<Parameters<Doc['heightOfString']>[1]>;

// bidi-js is CommonJS (module.exports = factory); its types describe an ES default export. Either shape works.
type Factory = typeof bidiModule.default;
const loaded = bidiModule as unknown as Factory | { default: Factory };
const bidi = (typeof loaded === 'function' ? loaded : loaded.default)();

/** Arabic letters, marks, Arabic-Indic digits, presentation forms, and the joiners ZWNJ / ZWJ. */
const AR = '\u0600-\u06FF\u0750-\u077F\u0870-\u08FF\uFB50-\uFDFF\uFE70-\uFEFF\u200C\u200D';
const ARABIC = new RegExp(`[${AR}]`);
/** Logical-order pieces: a stretch of Arabic, or a stretch of anything else. */
const PIECES = new RegExp(`[${AR}]+|[^${AR}]+`, 'g');
const isArabic = (ch: string) => ARABIC.test(ch);
/** LRI / RLI / FSI / PDI: a caller wraps a number-and-unit value in LRI...PDI so its words keep their order inside an Arabic line. */
const ISOLATE = /[\u2066-\u2069]/;

export function hasArabic(s: string | null | undefined): boolean {
  return typeof s === 'string' && ARABIC.test(s);
}

export const ARABIC_FONT = 'MosaidArabic';
export const ARABIC_FONT_BOLD = 'MosaidArabic-Bold';
let fonts: { regular: Buffer; bold: Buffer } | null = null;
function fontFiles() {
  fonts ??= {
    regular: readFileSync(new URL('./fonts/IBMPlexSansArabic-Regular.ttf', import.meta.url)),
    bold: readFileSync(new URL('./fonts/IBMPlexSansArabic-Bold.ttf', import.meta.url)),
  };
  return fonts;
}

/** One piece of a line, left to right. Arabic runs stay in logical order: the font engine reverses them. */
export interface Run {
  text: string;
  arabic: boolean;
}

/**
 * The runs of one line of text (no wrapping), left to right on the page. Base direction from the first
 * strong letter (UBA rule P2): "شركة الأطلس SARL" puts SARL at the left. Mirrored brackets in right-to-left
 * parts are swapped. Arabic-Indic digits in a left-to-right part are split one per run so they keep their order.
 */
export function visualRuns(line: string): Run[] {
  if (line === '') return [];
  const levels = bidi.getEmbeddingLevels(line);
  const order = bidi.getReorderedIndices(line, levels);
  const mirror = bidi.getMirroredCharactersMap(line, levels.levels);
  const runs: Run[] = [];
  let cur: { arabic: boolean; idx: number[] } | null = null;
  const flush = () => {
    if (!cur) return;
    if (cur.arabic) {
      const rtl = cur.idx.length < 2 || cur.idx[0]! > cur.idx[1]!;
      if (rtl) runs.push({ text: [...cur.idx].sort((a, b) => a - b).map((i) => line[i]).join(''), arabic: true });
      else for (const i of cur.idx) runs.push({ text: line[i]!, arabic: true });
    } else {
      runs.push({ text: cur.idx.map((i) => mirror.get(i) ?? line[i]).join(''), arabic: false });
    }
    cur = null;
  };
  for (const i of order) {
    if (ISOLATE.test(line[i]!)) continue; // direction marks steer the reordering only; nothing is drawn for them
    const ar = isArabic(line[i]!);
    // An Arabic run is one stretch of logically consecutive letters (a word): the font shapes it whole.
    const prev = cur?.idx[cur.idx.length - 1];
    if (cur && cur.arabic === ar && (!ar || prev === undefined || Math.abs(prev - i) === 1)) cur.idx.push(i);
    else {
      flush();
      cur = { arabic: ar, idx: [i] };
    }
  }
  flush();
  return runs;
}

/** pdfkit internals read here (pdfkit 0.20.2): the current font's PDF name and ascender (per 1000 em). */
interface Internals {
  _font: { name: string; ascender: number };
  _fontSize: number;
  x: number;
  y: number;
}
const internals = (doc: Doc) => doc as unknown as Internals;

function arabicFontFor(doc: Doc, latin: string): string {
  const f = fontFiles();
  const bold = /Bold/i.test(latin);
  doc.registerFont(bold ? ARABIC_FONT_BOLD : ARABIC_FONT, bold ? f.bold : f.regular);
  return bold ? ARABIC_FONT_BOLD : ARABIC_FONT;
}

/** Width of a piece of text in logical order, Arabic stretches measured with the Arabic font. */
function widthOf(doc: Doc, latin: string, arabic: string, s: string): number {
  let w = 0;
  for (const m of s.replace(/[\u2066-\u2069]/g, '').matchAll(PIECES)) {
    const seg = m[0];
    if (isArabic(seg[0]!)) {
      doc.font(arabic);
      w += doc.widthOfString(seg);
      doc.font(latin);
    } else w += doc.widthOfString(seg);
  }
  return w;
}

/** Greedy word wrap at spaces, like pdfkit's: a word longer than the width gets a line of its own. */
function wrap(doc: Doc, latin: string, arabic: string, text: string, width: number | undefined): string[] {
  const out: string[] = [];
  for (const para of text.split('\n')) {
    if (width === undefined) {
      out.push(para);
      continue;
    }
    const words = para.split(/(?<= )/); // keep the space with the word before it
    let line = '';
    for (const w of words) {
      const next = line + w;
      if (line !== '' && widthOf(doc, latin, arabic, next.trimEnd()) > width) {
        out.push(line.trimEnd());
        line = w;
      } else line = next;
    }
    out.push(line.trimEnd());
  }
  return out;
}

/**
 * Same call shape as doc.text(text, x, y, options), for any free-text field. No Arabic: exactly doc.text.
 * Arabic: drawn by lines and runs (see the header); afterwards doc.x is back at x and doc.y under the
 * last line, so the next doc.text(..., { width }) flows on as with pdfkit's own text.
 */
export function text(doc: Doc, s: string, x?: number, y?: number, options: TextOptions = {}): Doc {
  if (!hasArabic(s)) return x === undefined ? doc.text(s, options) : doc.text(s, x, y, options);
  const d = internals(doc);
  const x0 = x ?? d.x;
  let top = y ?? d.y;
  const latin = d._font.name;
  const arabic = arabicFontFor(doc, latin);
  const lineHeight = doc.currentLineHeight(true);
  const align = options.align ?? 'left';
  for (const line of wrap(doc, latin, arabic, s, options.lineBreak === false ? undefined : options.width)) {
    const runs = visualRuns(line);
    const widths = runs.map((r) => {
      if (!r.arabic) return doc.widthOfString(r.text);
      doc.font(arabic);
      const w = doc.widthOfString(r.text);
      doc.font(latin);
      return w;
    });
    const total = widths.reduce((a, b) => a + b, 0);
    const room = options.width ?? total;
    let cx = align === 'right' ? x0 + room - total : align === 'center' ? x0 + (room - total) / 2 : x0;
    // Arabic glyphs on the Helvetica baseline (pdfkit puts the baseline at top + ascender of the font).
    const baseline = -((d._font.ascender / 1000) * d._fontSize);
    runs.forEach((r, i) => {
      if (r.arabic) {
        doc.font(arabic);
        doc.text(r.text, cx, top, { lineBreak: false, baseline });
        doc.font(latin);
      } else doc.text(r.text, cx, top, { lineBreak: false });
      cx += widths[i]!;
    });
    top += lineHeight;
  }
  d.x = x0;
  d.y = top;
  return doc;
}

/** Measure the same shaped runs that text() draws. */
export function textWidth(doc: Doc, s: string): number {
  if (!hasArabic(s)) return doc.widthOfString(s);
  const latin = internals(doc)._font.name;
  const arabic = arabicFontFor(doc, latin);
  let total = 0;
  for (const run of visualRuns(s)) {
    doc.font(run.arabic ? arabic : latin);
    total += doc.widthOfString(run.text);
  }
  doc.font(latin);
  return total;
}

/** Measure the height with the same wrapping as text(). */
export function heightOf(doc: Doc, s: string, options: TextOptions = {}): number {
  if (!hasArabic(s)) return doc.heightOfString(s, options);
  const latin = internals(doc)._font.name;
  const arabic = arabicFontFor(doc, latin);
  return wrap(doc, latin, arabic, s, options.width).length * doc.currentLineHeight(true);
}
