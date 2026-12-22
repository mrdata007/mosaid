// Calculateur de devis phase 2b: the customer-safe ANNEX of a quote made from a calculation (architecture 4.2, 5).
// The quote has flat lines and no section titles (Lead Q5): this A4 document shows the quote's own lines under their
// groups and sections, with the quantities, units, unit prices, line totals and section totals exactly as the quote
// says them, and the quote's own Total HT / TVA / Total TTC. It is built ONLY from:
//   * the quote as quotes.get answers it (lines, prices, totals, number, dates, customer);
//   * calc.annex_map: the group and section title each quote line sits under (a hidden "merged" section has no row);
//   * the company letterhead (documents.legal), like every other quote PDF (render.ts patterns, arabic.ts for Arabic text).
// It carries no cost, margin, rate, formula, hidden section or "Base de prix" information: those are not in its inputs
// (api/test/calc-annex.test.ts reads the PDF text to prove it). Nothing here computes a price: a section total is the
// sum of the quote's own line totals; the document totals are the quote's own.
// FR, or AR laid out right to left (columns mirrored, right-aligned text, the Arabic font through arabic.ts).
// Streams are not compressed (the text stays searchable, the tests read it); the creation date is the quote's, so the
// same quote gives the same bytes and re-filing an unchanged annex adds no version.
import { CANCELLED_MARK, DRAFT_MARK } from '@erp/contract';
import PDFDocument from 'pdfkit';
import { heightOf, text as arText } from './arabic.js';
import { LETTERHEAD_PAGE_NUMBER, LETTERHEAD_SAFE, pageMargins, useLetterhead, type Letterhead } from './letterhead.js';
import { CURRENCY_LABEL, money, qtyFr, type PdfParty } from './render.js';

export type AnnexLang = 'fr' | 'ar';

/** What the annex needs of quotes.get (the same fields the quote PDF reads). */
export interface AnnexQuote {
  displayNumber: string | null;
  status: string;
  quoteDate: string | null;
  validUntil: string | null;
  createdAt: string;
  htCentimes: number;
  vatCentimes: number;
  ttcCentimes: number;
  lines: {
    quoteLineId: string;
    position: number;
    description: string;
    qty: string;
    unitPriceCentimes: number;
    listPriceCentimes: number | null;
    discountBp: number | null;
    htCentimes: number;
  }[];
}
/** calc.annex_map rows. */
export interface AnnexMapRow {
  quoteLineId: string;
  position: number;
  unit: string | null;
  sectionId: string | null;
  sectionTitle: string | null;
  priceNo: string | null;
  groupId: string | null;
  groupTitle: string | null;
}

export interface AnnexLine {
  description: string;
  qty: string;
  unit: string | null;
  unitPriceCentimes: number;
  listPriceCentimes: number | null;
  discountBp: number | null;
  htCentimes: number;
}
export interface AnnexSection {
  /** null: a quote line outside any section (the whole calculation as one line). */
  title: string | null;
  priceNo: string | null;
  lines: AnnexLine[];
  /** Sum of the quote's own line totals (HT) of this section. */
  totalCentimes: number;
  /** A section that is one quote line whose text is the section's own title: printed as that one line, no heading, no total row. */
  compact: boolean;
}
export interface AnnexGroup {
  title: string | null;
  sections: AnnexSection[];
  totalCentimes: number;
}
export interface AnnexDoc {
  lang: AnnexLang;
  company: PdfParty;
  buyer: PdfParty;
  /** null while the quote is a draft (no number yet). */
  number: string | null;
  dates: [string, string][];
  draft: boolean;
  cancelled: boolean;
  groups: AnnexGroup[];
  totals: { ht: number; vat: number; ttc: number };
  creationDate: Date;
  /** 1605: the company's letterhead picture, or none. */
  letterhead?: Letterhead | null;
}

const frDate = (iso: string | null | undefined): string | null => (iso ? iso.split('-').reverse().join('/') : null);
const NONE = '—';
const pct = (bp: number) => `${(bp / 100).toFixed(bp % 100 === 0 ? 0 : 2).replace('.', ',')} %`;

/** The words of the page, by language. Arabic follows the quote screens (ar/ventes.json). */
export const ANNEX_WORDS = {
  fr: {
    title: 'Annexe au devis',
    titleNoNumber: 'Annexe au devis',
    date: 'Date',
    validUntil: "Valable jusqu'au",
    designation: 'Désignation',
    qty: 'Qté',
    unit: 'Unité',
    unitPrice: 'Prix unitaire',
    discount: 'Rem. %',
    amount: 'Montant HT',
    totalOf: 'Total',
    group: 'Total',
    totalHt: 'Total HT',
    vat: 'TVA',
    totalTtc: 'Total TTC',
    note: 'Cette annexe détaille les lignes du devis. Le devis fait foi.',
    page: 'page',
    draft: DRAFT_MARK,
    cancelled: CANCELLED_MARK,
  },
  ar: {
    title: 'ملحق عرض الأثمان',
    titleNoNumber: 'ملحق عرض الأثمان',
    date: 'التاريخ',
    validUntil: 'صالح إلى غاية',
    designation: 'البيان',
    qty: 'الكمية',
    unit: 'الوحدة',
    unitPrice: 'ثمن الوحدة',
    discount: 'تخفيض %',
    amount: 'المبلغ دون ضريبة (HT)',
    totalOf: 'مجموع',
    group: 'مجموع',
    totalHt: 'المبلغ دون ضريبة (HT)',
    vat: 'الضريبة على القيمة المضافة',
    totalTtc: 'المجموع شامل الضريبة (TTC)',
    note: 'هذا الملحق يفصّل أسطر عرض الأثمان، والمعتمد هو عرض الأثمان.',
    page: 'صفحة',
    draft: 'مسودة — بدون قيمة',
    cancelled: 'ملغى',
  },
} as const;

/** Description without the section prefix the quote writer adds ("Section — label") when the page shows the section. */
function stripSection(description: string, sectionTitle: string | null): string {
  if (!sectionTitle) return description;
  const prefix = `${sectionTitle} — `;
  return description.startsWith(prefix) && description.length > prefix.length ? description.slice(prefix.length) : description;
}

/**
 * Group the quote's lines by the sections and groups the map names, in the quote's own order (consecutive rows of the
 * same section make one section; consecutive sections of the same group make one group). Pure.
 */
export function buildAnnexGroups(quote: AnnexQuote, rows: AnnexMapRow[]): AnnexGroup[] {
  const byLine = new Map(quote.lines.map((l) => [l.quoteLineId, l]));
  const ordered = [...rows].sort((a, b) => a.position - b.position);
  const groups: AnnexGroup[] = [];
  let curKey: string | null | undefined;
  let curGroupKey: string | null | undefined;
  let rowsOfSection: AnnexMapRow[] = [];
  const flush = () => {
    if (rowsOfSection.length === 0) return;
    const first = rowsOfSection[0]!;
    const lines: AnnexLine[] = [];
    for (const r of rowsOfSection) {
      const l = byLine.get(r.quoteLineId);
      if (!l) continue;
      lines.push({
        description: stripSection(l.description, r.sectionTitle),
        qty: l.qty,
        unit: r.unit,
        unitPriceCentimes: l.unitPriceCentimes,
        listPriceCentimes: l.listPriceCentimes,
        discountBp: l.discountBp,
        htCentimes: l.htCentimes,
      });
    }
    if (lines.length === 0) {
      rowsOfSection = [];
      return;
    }
    const title = first.sectionTitle;
    const heading = title ? (first.priceNo ? `${first.priceNo} ${title}` : title) : null;
    const compact =
      title === null ||
      (lines.length === 1 && (lines[0]!.description.startsWith(title) || (heading !== null && lines[0]!.description.startsWith(heading))));
    const section: AnnexSection = {
      title: title === null ? null : heading,
      priceNo: first.priceNo,
      lines,
      totalCentimes: lines.reduce((s, l) => s + l.htCentimes, 0),
      compact,
    };
    const gKey = first.groupId;
    const last = groups[groups.length - 1];
    if (last && curGroupKey === gKey && gKey !== null) {
      last.sections.push(section);
      last.totalCentimes += section.totalCentimes;
    } else {
      groups.push({ title: first.groupTitle, sections: [section], totalCentimes: section.totalCentimes });
    }
    curGroupKey = gKey;
    rowsOfSection = [];
  };
  for (const r of ordered) {
    const key = r.sectionId;
    if (rowsOfSection.length > 0 && (key !== curKey || key === null)) flush();
    curKey = key;
    rowsOfSection.push(r);
  }
  flush();
  return groups;
}

/** The AnnexDoc from what the ops answered (pure: nothing read here). */
export function annexDoc(
  quote: AnnexQuote,
  rows: AnnexMapRow[],
  legal: { company: PdfParty; buyer: PdfParty },
  lang: AnnexLang,
): AnnexDoc {
  const draft = quote.status === 'draft';
  const dates: [string, string][] = [];
  const w = ANNEX_WORDS[lang];
  const d1 = frDate(quote.quoteDate);
  if (d1) dates.push([w.date, d1]);
  const d2 = frDate(quote.validUntil);
  if (d2) dates.push([w.validUntil, d2]);
  return {
    lang,
    company: legal.company,
    buyer: legal.buyer,
    number: draft ? null : quote.displayNumber,
    dates,
    draft,
    cancelled: quote.status === 'cancelled',
    groups: buildAnnexGroups(quote, rows),
    totals: { ht: quote.htCentimes, vat: quote.vatCentimes, ttc: quote.ttcCentimes },
    creationDate: new Date(quote.createdAt),
  };
}

/** The file name offered for the annex (the Drive document and the download). */
export function annexFileName(d: Pick<AnnexDoc, 'lang' | 'number'>): string {
  const base = d.lang === 'ar' ? 'ملحق عرض الأثمان' : 'Annexe au devis';
  return `${base}${d.number ? ` ${d.number}` : ''}.pdf`;
}

/**
 * The table's columns, designation first. Left to right in French; mirrored in Arabic (the designation is the column at
 * the right edge, the amount the one at the left edge). Margins are 40 pt.
 */
export function annexColumns(rtl: boolean, hasDiscount: boolean, pageWidth = 595.28): { widths: number[]; xs: number[] } {
  const L = 40;
  const R = pageWidth - 40;
  const usable = R - L;
  const widths = hasDiscount ? [205, 45, 40, 75, 45, usable - 410] : [250, 50, 45, 80, usable - 425];
  const xs = widths.map((bw, i) => {
    const offset = widths.slice(0, i).reduce((a, b) => a + b, 0);
    return rtl ? R - offset - bw : L + offset;
  });
  return { widths, xs };
}

export function renderAnnex(d: AnnexDoc): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    const w = ANNEX_WORDS[d.lang];
    const rtl = d.lang === 'ar';
    const title = d.number ? `${w.title} ${d.number}` : w.title;
    const doc = new PDFDocument({
      size: 'A4',
      ...pageMargins(d.letterhead, 40),
      compress: false,
      bufferPages: true,
      info: { Title: title, Producer: 'Mosaid', Creator: 'Mosaid', CreationDate: d.creationDate },
    });
    const chunks: Buffer[] = [];
    doc.on('data', (c) => chunks.push(c));
    doc.on('end', () => resolve(Buffer.concat(chunks)));
    doc.on('error', reject);

    const W = doc.page.width;
    const H = doc.page.height;
    const L = 40;
    const R = W - 40;
    const USABLE = R - L;
    const lh = d.letterhead ?? null;
    useLetterhead(doc, lh, d.company, d.lang);
    const TOP = lh ? LETTERHEAD_SAFE.top : 40;
    const BOTTOM = H - (lh ? LETTERHEAD_SAFE.bottom : 60);
    /** Left edge of a box of width bw that starts `offset` points from the reading start (left in FR, right in AR). */
    const edge = (offset: number, bw: number) => (rtl ? R - offset - bw : L + offset);
    const startAlign = rtl ? 'right' : 'left';
    const endAlign = rtl ? 'left' : 'right';

    // ---- header: company at the reading start, title and dates at the other end -------------------------------------
    const half = 260;
    if (!lh) {
      doc.font('Helvetica-Bold').fontSize(12);
      arText(doc, d.company.name, edge(0, half), 40, { width: half, align: startAlign });
      doc.font('Helvetica').fontSize(8);
      for (const l of d.company.lines) arText(doc, l, undefined, undefined, { width: half, align: startAlign });
    }
    const leftEnd = lh ? 0 : doc.y;
    let size = 16;
    const side = W - 360;
    doc.font('Helvetica-Bold').fontSize(size);
    while (size > 12 && doc.widthOfString(title) > side && !rtl) doc.fontSize(--size);
    arText(doc, title, edge(USABLE - side, side), TOP, { width: side, align: endAlign });
    doc.font('Helvetica').fontSize(9);
    for (const [k, v] of d.dates) arText(doc, `${k} : ${v}`, undefined, undefined, { width: side, align: endAlign });
    const buyerTop = Math.max(leftEnd, doc.y) + 10;
    doc.font('Helvetica-Bold').fontSize(10);
    arText(doc, d.buyer.name, edge(USABLE - side, side), buyerTop, { width: side, align: endAlign });
    doc.font('Helvetica').fontSize(8);
    for (const l of d.buyer.lines) arText(doc, l, undefined, undefined, { width: side, align: endAlign });
    let y = Math.max(doc.y, buyerTop) + 14;

    // ---- the table ---------------------------------------------------------------------------------------------------
    const hasDiscount = d.groups.some((g) => g.sections.some((s) => s.lines.some((l) => (l.discountBp ?? 0) > 0 && l.listPriceCentimes !== null)));
    const { widths, xs } = annexColumns(rtl, hasDiscount, W);
    const head = hasDiscount ? [w.designation, w.qty, w.unit, w.unitPrice, w.discount, w.amount] : [w.designation, w.qty, w.unit, w.unitPrice, w.amount];
    const alignOf = (i: number): 'left' | 'right' => (i === 0 ? startAlign : endAlign);

    const ensure = (h: number): boolean => {
      if (y + h <= BOTTOM) return false;
      doc.addPage();
      y = TOP;
      return true;
    };
    const tableHead = () => {
      doc.font('Helvetica-Bold').fontSize(9);
      head.forEach((h, i) => arText(doc, h, xs[i]!, y, { width: widths[i]!, align: alignOf(i) }));
      y += 16;
      doc.moveTo(L, y - 3).lineTo(R, y - 3).stroke('#999999');
    };
    tableHead();
    const lineRow = (l: AnnexLine, indent: boolean) => {
      doc.font('Helvetica').fontSize(9);
      const dw = widths[0]! - (indent ? 10 : 0);
      const rowHeight = Math.max(16, heightOf(doc, l.description, { width: dw }) + 3);
      if (ensure(rowHeight)) tableHead();
      doc.font('Helvetica').fontSize(9);
      const discounted = (l.discountBp ?? 0) > 0 && l.listPriceCentimes !== null;
      const shown = discounted ? l.listPriceCentimes! : l.unitPriceCentimes;
      const cells = [
        l.description,
        qtyFr(l.qty),
        l.unit ?? NONE,
        money(shown),
        ...(hasDiscount ? [discounted ? pct(l.discountBp!) : NONE] : []),
        money(l.htCentimes),
      ];
      cells.forEach((c, i) => {
        const x = i === 0 ? xs[0]! + (indent && !rtl ? 10 : 0) : xs[i]!;
        arText(doc, c, x, y, { width: i === 0 ? dw : widths[i]!, align: alignOf(i) });
      });
      y += rowHeight;
    };
    const totalRow = (label: string, centimes: number, bold: boolean) => {
      if (ensure(18)) tableHead();
      doc.font(bold ? 'Helvetica-Bold' : 'Helvetica-Oblique').fontSize(9);
      const lw = USABLE - widths[widths.length - 1]!;
      arText(doc, label, edge(0, lw), y, { width: lw - 6, align: endAlign });
      arText(doc, `${money(centimes)} ${CURRENCY_LABEL}`, xs[xs.length - 1]!, y, { width: widths[widths.length - 1]!, align: endAlign });
      y += 16;
    };
    const heading = (text: string, bold: boolean, fontSize: number) => {
      doc.font('Helvetica-Bold').fontSize(fontSize);
      const h = Math.max(16, heightOf(doc, text, { width: USABLE }) + 6);
      // keep a heading with at least its first line
      if (ensure(h + 18)) tableHead();
      doc.font(bold ? 'Helvetica-Bold' : 'Helvetica').fontSize(fontSize);
      y += 4;
      arText(doc, text, edge(0, USABLE), y, { width: USABLE, align: startAlign });
      y += h - 4;
    };

    for (const g of d.groups) {
      if (g.title) heading(g.title, true, 10.5);
      for (const s of g.sections) {
        if (s.title && !s.compact) heading(s.title, true, 9.5);
        for (const l of s.lines) lineRow(l, !!s.title && !s.compact);
        if (!s.compact && s.title) totalRow(`${w.totalOf} ${s.title}`, s.totalCentimes, false);
      }
      if (g.title && g.sections.length > 0) totalRow(`${w.group} ${g.title}`, g.totalCentimes, true);
      y += 4;
    }
    doc.moveTo(L, y).lineTo(R, y).stroke('#999999');
    y += 10;

    // ---- the quote's own totals --------------------------------------------------------------------------------------
    ensure(15 * 3 + 40);
    const labelW = 200;
    const valueW = 110;
    const rowsOfTotals: [string, number, boolean][] = [
      [w.totalHt, d.totals.ht, false],
      [w.vat, d.totals.vat, false],
      [w.totalTtc, d.totals.ttc, true],
    ];
    for (const [k, v, bold] of rowsOfTotals) {
      doc.font(bold ? 'Helvetica-Bold' : 'Helvetica').fontSize(9);
      arText(doc, k, edge(USABLE - labelW - valueW, labelW), y, { width: labelW, align: endAlign });
      arText(doc, `${money(v)} ${CURRENCY_LABEL}`, edge(USABLE - valueW, valueW), y, { width: valueW, align: endAlign });
      y += 15;
    }
    y += 8;
    doc.font('Helvetica-Oblique').fontSize(8).fillColor('#444444');
    arText(doc, w.note, edge(0, USABLE), y, { width: USABLE, align: startAlign });
    doc.fillColor('#000000');

    // ---- every page: the mark across it and the page number at the foot ----------------------------------------------
    const range = doc.bufferedPageRange();
    for (let i = range.start; i < range.start + range.count; i++) {
      doc.switchToPage(i);
      doc.page.margins.bottom = 0;
      doc.font('Helvetica').fontSize(8).fillColor('#666666');
      arText(doc, `${title} — ${w.page} ${i - range.start + 1} / ${range.count}`, L, H - (lh ? LETTERHEAD_PAGE_NUMBER : 40), { width: USABLE, align: 'center', lineBreak: false });
      doc.fillColor('#000000');
      if (d.draft || d.cancelled) {
        doc.save();
        doc.rotate(-40, { origin: [W / 2, H / 2] });
        doc.font('Helvetica-Bold').fontSize(34).fillColor('#cc0000', 0.25);
        arText(doc, d.draft ? w.draft : w.cancelled, 0, H / 2 - 30, { width: W, align: 'center', lineBreak: false });
        doc.restore();
      }
    }
    doc.end();
  });
}
