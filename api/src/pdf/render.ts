// One fixed A4 template for quotes, delivery notes and invoices (Plan 4b V9), sales and purchase orders. Every value comes from
// the database as read by the caller; nothing is computed here but formatting (centimes -> "1 234,56").
// Helvetica (a PDF standard font, WinAnsi: French accents and the em dash print as they are). Free text
// (names, addresses, item labels, dates line values) goes through arabic.ts: Arabic runs in IBM Plex Sans Arabic (T02-001).
// Streams are not compressed: the text stays searchable and the tests read it.
// [Docs: pdfkit.org/docs (Getting started, Text, Vector graphics), pdfkit 0.20.2]
import { CANCELLED_MARK, DRAFT_MARK } from '@erp/contract';
import PDFDocument from 'pdfkit';
import { heightOf, text as arText } from './arabic.js';

export type PdfLang = 'fr' | 'ar';

/** The fixed words of the page (the document's own title and date labels are chosen where the PdfDoc is made). */
export const PDF_WORDS = {
  fr: { designation: 'Désignation', qty: 'Qté', unitPrice: 'Prix unitaire', discount: 'Rem. %', vat: 'TVA', amountHt: 'Montant HT', vatRate: 'Taux TVA', baseHt: 'Base HT', vatAmount: 'Montant TVA', totalHt: 'Total HT', totalTtc: 'Total TTC', netHt: 'Net HT', netToPay: 'Net à payer', amountTtc: 'Montant TTC', depositsDeducted: 'Acomptes déduits', depositsRestored: 'Acomptes rétablis', netToRefund: 'Net à rembourser' },
  // Arabic follows the quote screens (ar/ventes.json) and the Calculateur annex.
  ar: { designation: 'البيان', qty: 'الكمية', unitPrice: 'ثمن الوحدة', discount: 'تخفيض %', vat: 'الضريبة', amountHt: 'المبلغ (HT)', vatRate: 'نسبة الضريبة', baseHt: 'الأساس دون ضريبة', vatAmount: 'مبلغ الضريبة', totalHt: 'المبلغ دون ضريبة (HT)', totalTtc: 'المجموع شامل الضريبة (TTC)', netHt: 'الصافي دون ضريبة (HT)', netToPay: 'الصافي للأداء', amountTtc: 'المبلغ شامل الضريبة (TTC)', depositsDeducted: 'الدفعات المسبقة المخصومة', depositsRestored: 'الدفعات المسبقة المسترجعة', netToRefund: 'الصافي للاسترداد' },
} as const;
/** Labels of the seller / buyer legal lines on an Arabic page (#457). The French page keeps its own words. */
const LEGAL_AR = { capital: 'رأس المال', ice: 'التعريف الموحد للمقاولة (ICE)', if: 'التعريف الضريبي (IF)', rc: 'السجل التجاري (RC)', patente: 'الرسم المهني (TP)', cnss: 'الصندوق الوطني للضمان الاجتماعي (CNSS)' } as const;
/** Left-to-right isolate around a value (arabic.ts draws nothing for the marks): "100 000 DH" keeps its order in an Arabic line. */
const LRI = '\u2066';
const PDI = '\u2069';
const MARKS = { fr: { draft: DRAFT_MARK, cancelled: CANCELLED_MARK }, ar: { draft: 'مسودة — بدون قيمة', cancelled: 'ملغى' } } as const;

export interface PdfParty {
  name: string;
  lines: string[];
}
export interface PdfLine {
  description: string;
  qty: string;
  /** null: a purchase order line typed as a total (no unit price / rate, A3d): printed as a dash. */
  unitPriceCentimes?: number | null;
  listPriceCentimes?: number | null;
  discountBp?: number | null;
  vatRateBp?: number | null;
  htCentimes?: number;
  vatEvidence?: string | null;
}
/** 1570: one deducted deposit on a final invoice (amounts as stored on the deduction lines: negative). */
export interface PdfDeduction {
  label: string;
  /**
   * 1571: the label as v4 printed it before the order was named on the block ("Acompte FA-… du …"). Not drawn: used
   * only to recognise a final invoice PDF already stored at its v4 id (routes.ts invoiceLayoutV4NoOrder).
   */
  legacyLabel?: string;
  vatBreakdown: { rateBp: number; htCentimes: number; vatCentimes: number }[];
  ht: number;
  vat: number;
  ttc: number;
}
export interface PdfDoc {
  title: string;
  /** Basis captured on the document. Old print layouts omit the suffix. */
  unitPriceBasis?: 'HT' | 'TTC' | null;
  number: string | null;
  dates: [string, string][];
  draft: boolean;
  /** Cancelled document (quote, delivery note): ANNULÉ mark instead of the draft one. */
  cancelled: boolean;
  seller: PdfParty;
  buyer: PdfParty;
  lines: PdfLine[];
  totals: { ht: number; vat: number; ttc: number } | null;
  /**
   * Invoices and credit notes (W3-A1): base HT and VAT of each rate present, as the database summed them from the
   * stored lines. Printed beside the totals; absent or empty: nothing printed.
   */
  vatBreakdown?: { rateBp: number; htCentimes: number; vatCentimes: number }[] | null;
  /**
   * 1570: deposits a final invoice (or a credit note) deducts, one block each after the totals (which are then the
   * document's lines before deduction): its label ("Acompte FA-… du jj/mm/aaaa"), VAT per rate and totals, negative.
   * Absent or empty: nothing printed (the bytes as before).
   */
  deductions?: PdfDeduction[] | null;
  /** 1570: a credit note giving deductions back heads the blocks "Acomptes rétablis" instead of "Acomptes déduits". */
  deductionsRestored?: boolean;
  /**
   * 1569 (owner decision): a credit note with deposit content (on a deposit invoice, or giving deductions back) labels
   * its amount "Net à rembourser": the Total TTC row (no deduction block) or the net row. Absent: the bytes as before.
   */
  refund?: boolean;
  /** 1570: printed after the deduction blocks: Net HT, TVA, Net à payer (the document's stored header). Absent: nothing. */
  net?: { ht: number; vat: number; ttc: number } | null;
  /** Fixed for a posted invoice so the bytes are the same every time. */
  creationDate: Date;
  /** Language of the printed words: 'ar' mirrors the page right to left (#444). Absent = 'fr', the bytes as before. */
  lang?: PdfLang;
  /** Layout v1 (before W3-A1): buyer at 140 and lines at 230 whatever the dates (recognising a stored v1 invoice PDF). */
  legacyLayout?: boolean;
  /** Pre-D6 seller block (v1/v2 layout): used only to recognise already-stored v1/v2 posted invoice PDFs. */
  legacySeller?: PdfParty;
  /** Pre-D6 buyer block (v1/v2 layout): used only to recognise already-stored v1/v2 posted invoice PDFs. */
  legacyBuyer?: PdfParty;
}

/** The currency label printed after every amount (W10c: "DH", as people say it; MAD stays in data exports and code). */
export const CURRENCY_LABEL = 'DH';

/** 9072000 -> "90 720,00" (plain spaces: WinAnsi has no narrow no-break space). */
export function money(centimes: number): string {
  const neg = centimes < 0;
  const abs = Math.abs(centimes);
  const units = Math.floor(abs / 100).toString().replace(/\B(?=(\d{3})+(?!\d))/g, ' ');
  return `${neg ? '-' : ''}${units},${String(abs % 100).padStart(2, '0')}`;
}

/** "2.000" -> "2", "2.500" -> "2,5" (French decimal comma, no trailing zeros). */
export function qtyFr(q: string): string {
  const t = q.includes('.') ? q.replace(/0+$/, '').replace(/\.$/, '') : q;
  return t.replace('.', ',');
}

const NONE = '—';
const pct = (bp: number) => `${(bp / 100).toFixed(bp % 100 === 0 ? 0 : 2).replace('.', ',')} %`;

function normLegal(s: string): string {
  return s.toLowerCase().replace(/\./g, '').replace(/\s+/g, ' ').trim();
}

/** True when a party's name already carries its legal form as standalone word(s) (e.g. "Atlas SARL" / "Atlas S.A.R.L."). */
export function nameIncludesForm(name: string, form: string): boolean {
  const n = normLegal(name);
  const f = normLegal(form);
  if (!n || !f) return false;
  const escaped = f.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  return new RegExp(`(?:^|[\\s\\-—,/()·])${escaped}(?:$|[\\s\\-—,/()·])`).test(n);
}

/** Legal lines in the Moroccan order of the design: identity, address, then ICE / IF / RC / Patente / CNSS when present. */
export function legalLines(
  l: Record<string, unknown> | null,
  opts?: { printedName?: string | null; legacy?: boolean; lang?: PdfLang },
): string[] {
  if (!l) return [];
  const get = (...keys: string[]): string | null => {
    for (const k of keys) {
      const v = l[k];
      if (typeof v === 'string' && v.trim() !== '') return v.trim();
    }
    return null;
  };
  const out: string[] = [];
  const ar = opts?.lang === 'ar' && !opts?.legacy;
  if (opts?.legacy) {
    const identity = [get('legal_name'), get('legal_form'), get('capital', 'capital_text') ? `capital ${get('capital', 'capital_text')}` : null].filter(Boolean);
    if (identity.length) out.push(identity.join(' — '));
  } else {
    const printed = opts?.printedName?.trim() || null;
    const legalName = get('legal_name');
    const form = get('legal_form');
    const cap = get('capital', 'capital_text');
    const nameForCheck = printed ?? legalName ?? '';
    const showForm = form && !nameIncludesForm(nameForCheck, form) ? form : null;
    const identity = [printed ? null : legalName, showForm, cap ? (ar ? `${LEGAL_AR.capital} : ${LRI}${cap}${PDI}` : `capital ${cap}`) : null].filter(Boolean);
    if (identity.length) out.push(identity.join(' — '));
  }
  const place = [get('address'), get('city')].filter(Boolean);
  if (place.length) out.push(place.join(', '));
  const rcNum = get('rc', 'trade_register');
  const rcCity = opts?.legacy ? null : get('rc_city', 'trade_register_city');
  const rc = rcNum
    ? rcCity && !rcNum.toLowerCase().includes(rcCity.toLowerCase())
      ? `${rcNum} ${rcCity}`
      : rcNum
    : null;
  const ids: [string, string | null][] = [
    [ar ? LEGAL_AR.ice : 'ICE', get('ice')],
    [ar ? LEGAL_AR.if : 'IF', get('if', 'tax_id')],
    [ar ? LEGAL_AR.rc : 'RC', rc],
    [ar ? LEGAL_AR.patente : 'Patente', get('patente', 'professional_tax')],
    [ar ? LEGAL_AR.cnss : 'CNSS', get('cnss', 'cnss_number')],
  ];
  for (const [k, v] of ids) if (v) out.push(ar ? `${k} : ${LRI}${v}${PDI}` : `${k} : ${v}`);
  const contact = [get('phone'), get('email')].filter(Boolean);
  if (contact.length) out.push(contact.join(' — '));
  return out;
}

/** Build a PDF party header: prints the name once in bold and passes it to legalLines so name and legal form are never duplicated. */
export function partyOf(legal: Record<string, unknown> | null, fallbackName: string, lang?: PdfLang): PdfParty {
  const raw = typeof legal?.legal_name === 'string' && legal.legal_name.trim() !== '' ? legal.legal_name.trim() : fallbackName;
  return { name: raw, lines: legalLines(legal, { printedName: raw, ...(lang === 'ar' ? { lang } : {}) }) };
}

export function renderPdf(d: PdfDoc): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    const doc = new PDFDocument({
      size: 'A4',
      margin: 40,
      compress: false,
      info: { Title: d.number ? `${d.title} ${d.number}` : d.title, Producer: 'Mosaid', Creator: 'Mosaid', CreationDate: d.creationDate },
    });
    const chunks: Buffer[] = [];
    doc.on('data', (c) => chunks.push(c));
    doc.on('end', () => resolve(Buffer.concat(chunks)));
    doc.on('error', reject);

    const W = doc.page.width;
    const w = PDF_WORDS[d.lang ?? 'fr'];
    const rtl = d.lang === 'ar';
    // Every box is placed for a left-to-right page; on an Arabic page its x is mirrored and its alignment swapped.
    const X = (x: number, bw: number) => (rtl ? W - x - bw : x);
    /** Alignment for a box the French page leaves at pdfkit's default (left): nothing is passed on the French page, so its bytes stay. */
    const START = rtl ? ({ align: 'right' } as const) : {};
    const A = (a: 'left' | 'right'): 'left' | 'right' => (rtl ? (a === 'left' ? 'right' : 'left') : a);
    doc.font('Helvetica-Bold').fontSize(12);
    arText(doc, d.seller.name, X(40, 260), 40, { width: 260, ...START });
    doc.font('Helvetica').fontSize(8);
    for (const l of d.seller.lines) arText(doc, l, undefined, undefined, { width: 260, ...START });

    // Title on one line: 16 pt, smaller (down to 12) when it would wrap ("Bon de commande BC-…").
    const title = d.number ? `${d.title} ${d.number}` : d.title;
    let size = 16;
    doc.font('Helvetica-Bold').fontSize(size);
    while (size > 12 && !rtl && doc.widthOfString(title) > W - 360) doc.fontSize(--size);
    arText(doc, title, X(320, W - 360), 40, { width: W - 360, align: A('right') });
    doc.font('Helvetica').fontSize(9);
    for (const [k, v] of d.dates) arText(doc, `${k} : ${v}`, undefined, undefined, { width: W - 360, align: A('right') });

    // The buyer block and the lines move down only when the dates above run long (payment terms on several
    // lines); otherwise they stay at 140 / 230 as before.
    const buyerTop = d.legacyLayout ? 140 : Math.max(140, doc.y + 8);
    doc.font('Helvetica-Bold').fontSize(10);
    arText(doc, d.buyer.name, X(320, W - 360), buyerTop, { width: W - 360, ...START });
    doc.font('Helvetica').fontSize(8);
    for (const l of d.buyer.lines) arText(doc, l, undefined, undefined, { width: W - 360, ...START });

    // Lines
    let y = d.legacyLayout ? 230 : Math.max(230, doc.y + 12);
    const prices = d.totals !== null;
    const unitPrice = d.unitPriceBasis ? `${w.unitPrice} ${d.unitPriceBasis}` : w.unitPrice;
    const hasDiscount = prices && d.lines.some((l) => (l.discountBp ?? 0) > 0 && l.listPriceCentimes !== null && l.listPriceCentimes !== undefined);
    const head = prices
      ? hasDiscount
        ? [w.designation, w.qty, unitPrice, w.discount, w.vat, w.amountHt]
        : [w.designation, w.qty, unitPrice, w.vat, w.amountHt]
      : [w.designation, w.qty];
    const ws = prices ? (hasDiscount ? [215, 40, 75, 50, 45, W - 530] : [255, 45, 85, 45, W - 530]) : [400, W - 490];
    const xs = (prices ? (hasDiscount ? [40, 260, 305, 385, 440, 490] : [40, 300, 350, 440, 490]) : [40, 450]).map((x, i) => X(x, ws[i]!));
    const colAlign = (i: number) => A(i === 0 ? 'left' : 'right');
    // The heading row; repeated at the top of each continuation page on an Arabic page only (#458: the French page keeps its bytes).
    const drawHead = () => {
      doc.font('Helvetica-Bold').fontSize(9);
      head.forEach((h, i) => arText(doc, h, xs[i], y, { width: ws[i], align: colAlign(i) }));
      y += 16;
      doc.moveTo(40, y - 3).lineTo(W - 40, y - 3).stroke('#999999');
      doc.font('Helvetica').fontSize(9);
    };
    drawHead();
    for (const l of d.lines) {
      const discounted = (l.discountBp ?? 0) > 0 && l.listPriceCentimes !== null && l.listPriceCentimes !== undefined;
      const shownPrice = discounted ? l.listPriceCentimes : l.unitPriceCentimes;
      const cells = prices
        ? hasDiscount
          ? [
              l.description,
              qtyFr(l.qty),
              shownPrice === null ? NONE : money(shownPrice ?? 0),
              discounted ? pct(l.discountBp!) : NONE,
              l.vatRateBp === null ? NONE : pct(l.vatRateBp ?? 0),
              money(l.htCentimes ?? 0),
            ]
          : [
              l.description,
              qtyFr(l.qty),
              l.unitPriceCentimes === null ? NONE : money(l.unitPriceCentimes ?? 0),
              l.vatRateBp === null ? NONE : pct(l.vatRateBp ?? 0),
              money(l.htCentimes ?? 0),
            ]
        : [l.description, qtyFr(l.qty)];
      const rowHeight = Math.max(16, heightOf(doc, l.description, { width: ws[0]! }) + 3);
      const proofWidth = W - 80;
      const proofHeight = l.vatEvidence ? heightOf(doc, l.vatEvidence, { width: proofWidth }) + 4 : 0;
      if (y + rowHeight + proofHeight > doc.page.height - doc.page.margins.bottom) {
        doc.addPage();
        y = doc.page.margins.top;
        if (rtl) drawHead();
      }
      cells.forEach((c, i) => arText(doc, c, xs[i], y, { width: ws[i], align: colAlign(i) }));
      y += rowHeight;
      if (l.vatEvidence) {
        arText(doc, l.vatEvidence, X(40, proofWidth), y, { width: proofWidth, ...START });
        y += proofHeight;
      }
    }
    if (d.totals) {
      const breakdown = d.vatBreakdown ?? [];
      // Totals: 3 rows; the VAT per rate beside them: a heading + one row per rate.
      const blockHeight = 15 * Math.max(3, breakdown.length > 0 ? breakdown.length + 1 : 0) + 10;
      if (y + blockHeight > doc.page.height - doc.page.margins.bottom) {
        doc.addPage();
        y = doc.page.margins.top;
      }
      y += 10;
      if (breakdown.length > 0) {
        // VAT per rate (CGI art. 145: the VAT of each rate on the invoice), left of the totals.
        const cols: [number, number][] = [[40, 70], [115, 95], [215, 95]];
        let by = y;
        doc.font('Helvetica-Bold');
        [w.vatRate, w.baseHt, w.vatAmount].forEach((h, i) => arText(doc, h, X(cols[i]![0], cols[i]![1]), by, { width: cols[i]![1], align: A(i === 0 ? 'left' : 'right') }));
        doc.font('Helvetica');
        for (const r of breakdown) {
          by += 15;
          [pct(r.rateBp), `${money(r.htCentimes)} ${CURRENCY_LABEL}`, `${money(r.vatCentimes)} ${CURRENCY_LABEL}`].forEach((c, i) =>
            doc.text(c, X(cols[i]![0], cols[i]![1]), by, { width: cols[i]![1], align: A(i === 0 ? 'left' : 'right') }),
          );
        }
      }
      const rows: [string, number, boolean][] = [
        [w.totalHt, d.totals.ht, false],
        [w.vat, d.totals.vat, false],
        [d.refund && !d.net ? w.netToRefund : w.totalTtc, d.totals.ttc, true],
      ];
      for (const [k, v, bold] of rows) {
        // 350 + 130 and 480 + (W - 520): the label box ends where the value box starts.
        arText(doc.font(bold ? 'Helvetica-Bold' : 'Helvetica'), k, X(350, 130), y, { width: 130, align: A('right') });
        arText(doc, `${money(v)} ${CURRENCY_LABEL}`, X(480, W - 520), y, { width: W - 520, align: A('right') });
        y += 15;
      }
    }

    // 1570: the deposits deducted (one block each), then the net to pay. Only documents carrying them reach this code.
    if (d.totals && (d.deductions?.length || d.net)) {
      const cols: [number, number][] = [[40, 70], [115, 95], [215, 95]];
      const rateRows = (rows: { rateBp: number; htCentimes: number; vatCentimes: number }[], top: number): number => {
        let by = top;
        doc.font('Helvetica-Bold').fontSize(9);
        [w.vatRate, w.baseHt, w.vatAmount].forEach((h, i) => arText(doc, h, X(cols[i]![0], cols[i]![1]), by, { width: cols[i]![1], align: A(i === 0 ? 'left' : 'right') }));
        doc.font('Helvetica');
        for (const r of rows) {
          by += 15;
          [pct(r.rateBp), `${money(r.htCentimes)} ${CURRENCY_LABEL}`, `${money(r.vatCentimes)} ${CURRENCY_LABEL}`].forEach((c, i) =>
            arText(doc, c, X(cols[i]![0], cols[i]![1]), by, { width: cols[i]![1], align: A(i === 0 ? 'left' : 'right') }),
          );
        }
        return by + 15;
      };
      const totalRows = (rows: [string, number, boolean][], top: number): number => {
        let ty = top;
        for (const [k, v, bold] of rows) {
          arText(doc.font(bold ? 'Helvetica-Bold' : 'Helvetica').fontSize(9), k, X(350, 130), ty, { width: 130, align: A('right') });
          arText(doc, `${money(v)} ${CURRENCY_LABEL}`, X(480, W - 520), ty, { width: W - 520, align: A('right') });
          ty += 15;
        }
        return ty;
      };
      const fits = (h: number) => {
        if (y + h > doc.page.height - doc.page.margins.bottom) {
          doc.addPage();
          y = doc.page.margins.top;
        }
      };
      (d.deductions ?? []).forEach((b, n) => {
        fits((n === 0 ? 18 : 0) + 20 + 15 * Math.max(3, b.vatBreakdown.length + 1) + 10);
        y += 8;
        doc.moveTo(40, y - 3).lineTo(W - 40, y - 3).stroke('#999999');
        doc.font('Helvetica-Bold').fontSize(9);
        if (n === 0) {
          arText(doc, d.deductionsRestored ? w.depositsRestored : w.depositsDeducted, X(40, W - 80), y, { width: W - 80, ...START });
          y += 18;
        }
        arText(doc, b.label, X(40, W - 80), y, { width: W - 80, ...START });
        y += 16;
        const left = b.vatBreakdown.length > 0 ? rateRows(b.vatBreakdown, y) : y;
        const right = totalRows([[w.amountHt, b.ht, false], [w.vat, b.vat, false], [w.amountTtc, b.ttc, true]], y);
        y = Math.max(left, right);
      });
      if (d.net) {
        fits(15 * 3 + 12);
        y += 8;
        doc.moveTo(rtl ? 40 : 350, y - 3).lineTo(rtl ? W - 350 : W - 40, y - 3).stroke('#999999');
        y = totalRows([[w.netHt, d.net.ht, false], [w.vat, d.net.vat, false], [d.refund ? w.netToRefund : w.netToPay, d.net.ttc, true]], y);
      }
    }

    if (d.draft || d.cancelled) {
      const marks = MARKS[d.lang ?? 'fr'];
      doc.save();
      doc.rotate(-40, { origin: [W / 2, doc.page.height / 2] });
      doc.font('Helvetica-Bold').fontSize(34).fillColor('#cc0000', 0.25);
      arText(doc, d.draft ? marks.draft : marks.cancelled, 0, doc.page.height / 2 - 30, { width: W, align: 'center', lineBreak: false });
      doc.restore();
    }
    doc.end();
  });
}
