// 1605: a company's own A4 letterhead picture behind every page of the documents it hands out.
// A generator given a Letterhead: draws the picture first on each page (stored once in the file), writes only inside the
// safe area (below the picture's header, above its footer band), leaves out its own company block at the top, and the
// company's legal mentions are printed here inside the footer band, from the company's data: the artwork needs no typed
// text and never goes out of date. Without a Letterhead nothing here runs and every PDF keeps its bytes.
// A4 portrait only. The bytes stay fixed: same content and same picture = same file.
import { LEGAL_AR, partyOf, type PdfLang, type PdfParty } from '@erp/contract';
import type PDFDocument from 'pdfkit';
import { hasArabic, text as arText, textWidth } from './arabic.js';

type Doc = InstanceType<typeof PDFDocument>;

export interface Letterhead {
  /** The picture's file id: a posted invoice has one stored PDF per letterhead. */
  id: string;
  image: Buffer;
  companyName: string;
  /** The company's live legal row, for papers that carry no full legal block of their own. */
  legal: Record<string, unknown> | null;
}

/** Points kept free at the top and the foot of each page (a page is 841.89 high). */
export const LETTERHEAD_SAFE = { top: 112, bottom: 104 } as const;
/** Where a page number goes, from the foot of the page: under the safe area, above the footer band. */
export const LETTERHEAD_PAGE_NUMBER = 100;
const FOOTER = { top: 80, bottom: 14 } as const;
const FOOTER_COLOUR = '#26302b';

/** Page margins of a new document: the generator's own margin, or the safe area on a letterhead. */
export function pageMargins(letterhead: Letterhead | null | undefined, margin: number): { margin: number } | { margins: { top: number; bottom: number; left: number; right: number } } {
  return letterhead ? { margins: { top: LETTERHEAD_SAFE.top, bottom: LETTERHEAD_SAFE.bottom, left: margin, right: margin } } : { margin };
}

/** What pdfkit remembers between two texts (0.20.2): put back after drawing in the middle of a page change. */
interface State { x: number; y: number; _font: unknown; _fontSize: number; _fillColor: unknown }

/** Call right after the document is made: this page and every later one get the picture and the legal footer. */
export function useLetterhead(doc: Doc, letterhead: Letterhead | null | undefined, seller?: PdfParty | null, lang: PdfLang = 'fr'): void {
  if (!letterhead) return;
  const picture = doc.openImage(letterhead.image);
  const party = seller ?? partyOf(letterhead.legal, letterhead.companyName, lang);
  const paint = () => {
    const state = doc as unknown as State;
    const { x, y, _font, _fontSize, _fillColor } = state;
    const bottom = doc.page.margins.bottom;
    doc.page.margins.bottom = 0; // the footer sits under the text area: no new page for it
    doc.save();
    doc.image(picture, 0, 0, { width: doc.page.width, height: doc.page.height });
    doc.font('Helvetica').fillColor(FOOTER_COLOUR);
    drawFooter(doc, party);
    doc.restore();
    doc.page.margins.bottom = bottom;
    Object.assign(state, { x, y, _font, _fontSize, _fillColor });
  };
  paint();
  doc.on('pageAdded', paint);
}

const ID_LABELS = ['ICE', 'IF', 'RC', 'Patente', 'CNSS', LEGAL_AR.ice, LEGAL_AR.if, LEGAL_AR.rc, LEGAL_AR.patente, LEGAL_AR.cnss].map((l) => `${l} : `);
const isId = (line: string) => ID_LABELS.some((l) => line.startsWith(l));

/** Name and address, then the legal numbers, then phone and e-mail; as large as the band allows. */
function drawFooter(doc: Doc, party: PdfParty): void {
  const firstId = party.lines.findIndex(isId);
  const ids = party.lines.filter(isId);
  const rest = party.lines.filter((l) => !isId(l));
  const before = firstId < 0 ? rest.length : firstId;
  const groups = [[party.name, ...rest.slice(0, before)], ids, rest.slice(before)].filter((g) => g.length > 0);
  const width = doc.page.width - 80;
  const room = FOOTER.top - FOOTER.bottom;
  let rows: string[] = [];
  let size = 9;
  for (; ; size -= 0.5) { // 3: far past the longest name and address the forms take
    doc.fontSize(size);
    rows = groups.flatMap((g) => pack(doc, g, width));
    if (size <= 3 || (rows.length * size * 1.35 <= room && rows.every((r) => textWidth(doc, r) <= width))) break;
  }
  const step = size * 1.35;
  let y = doc.page.height - FOOTER.top + Math.max(0, (room - rows.length * step) / 2);
  for (const r of rows) {
    // Centred here: given a width, pdfkit would wrap a row that just fits, over the next one.
    arText(doc, r, 40 + (width - textWidth(doc, r)) / 2, y, { lineBreak: false });
    y += step;
  }
}

/**
 * Pieces of one row. In a row holding Arabic, each Latin piece is kept whole (FSI ... PDI, not drawn): else the "1" of
 * "1 rue ..." would jump to the other side of the Arabic piece before it.
 */
const joined = (pieces: string[]) => {
  const mixed = pieces.some(hasArabic);
  return pieces.map((p) => (mixed && !hasArabic(p) ? `\u2068${p}\u2069` : p)).join('  ·  ');
};

/** A piece wider than the band, cut between words into pieces that fit (a single endless word: between letters). */
function fit(doc: Doc, piece: string, width: number): string[] {
  if (textWidth(doc, piece) <= width) return [piece];
  const out: string[] = [];
  let line = '';
  for (const word of piece.split(/\s+/)) {
    const longer = line ? `${line} ${word}` : word;
    if (textWidth(doc, longer) <= width) {
      line = longer;
      continue;
    }
    if (line) out.push(line);
    line = '';
    for (const letter of word) {
      if (line && textWidth(doc, line + letter) > width) {
        out.push(line);
        line = '';
      }
      line += letter;
    }
  }
  return line ? [...out, line] : out;
}

/** Pieces side by side while they fit; only a piece too wide for a whole row is cut. */
function pack(doc: Doc, pieces: string[], width: number): string[] {
  const rows: string[][] = [];
  for (const p of pieces.flatMap((piece) => fit(doc, piece, width))) {
    const last = rows[rows.length - 1];
    if (last && textWidth(doc, joined([...last, p])) <= width) last.push(p);
    else rows.push([p]);
  }
  return rows.map(joined);
}
