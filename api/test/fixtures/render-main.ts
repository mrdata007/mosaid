// FROZEN copy of api/src/pdf/render.ts as on origin/main before #444. Used only by pdf-quote-lang.test.ts to prove the French page is byte-identical. Do not edit.
// One fixed A4 template for quotes, delivery notes and invoices (Plan 4b V9), sales and purchase orders. Every value comes from
// the database as read by the caller; nothing is computed here but formatting (centimes -> "1 234,56").
// Helvetica (a PDF standard font, WinAnsi: French accents and the em dash print as they are). Free text
// (names, addresses, item labels, dates line values) goes through arabic.ts: Arabic runs in IBM Plex Sans Arabic (T02-001).
// Streams are not compressed: the text stays searchable and the tests read it.
// [Docs: pdfkit.org/docs (Getting started, Text, Vector graphics), pdfkit 0.20.2]
import { CANCELLED_MARK, DRAFT_MARK } from '@erp/contract';
import PDFDocument from 'pdfkit';
import { heightOf, text as arText } from '../../src/pdf/arabic.js';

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
export interface PdfDoc {
  title: string;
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
  /** Fixed for a posted invoice so the bytes are the same every time. */
  creationDate: Date;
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
  opts?: { printedName?: string | null; legacy?: boolean },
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
    const identity = [printed ? null : legalName, showForm, cap ? `capital ${cap}` : null].filter(Boolean);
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
    ['ICE', get('ice')],
    ['IF', get('if', 'tax_id')],
    ['RC', rc],
    ['Patente', get('patente', 'professional_tax')],
    ['CNSS', get('cnss', 'cnss_number')],
  ];
  for (const [k, v] of ids) if (v) out.push(`${k} : ${v}`);
  const contact = [get('phone'), get('email')].filter(Boolean);
  if (contact.length) out.push(contact.join(' — '));
  return out;
}

/** Build a PDF party header: prints the name once in bold and passes it to legalLines so name and legal form are never duplicated. */
export function partyOf(legal: Record<string, unknown> | null, fallbackName: string): PdfParty {
  const raw = typeof legal?.legal_name === 'string' && legal.legal_name.trim() !== '' ? legal.legal_name.trim() : fallbackName;
  return { name: raw, lines: legalLines(legal, { printedName: raw }) };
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
    doc.font('Helvetica-Bold').fontSize(12);
    arText(doc, d.seller.name, 40, 40, { width: 260 });
    doc.font('Helvetica').fontSize(8);
    for (const l of d.seller.lines) arText(doc, l, undefined, undefined, { width: 260 });

    // Title on one line: 16 pt, smaller (down to 12) when it would wrap ("Bon de commande BC-…").
    const title = d.number ? `${d.title} ${d.number}` : d.title;
    let size = 16;
    doc.font('Helvetica-Bold').fontSize(size);
    while (size > 12 && doc.widthOfString(title) > W - 360) doc.fontSize(--size);
    doc.text(title, 320, 40, { width: W - 360, align: 'right' });
    doc.font('Helvetica').fontSize(9);
    for (const [k, v] of d.dates) arText(doc, `${k} : ${v}`, undefined, undefined, { width: W - 360, align: 'right' });

    // The buyer block and the lines move down only when the dates above run long (payment terms on several
    // lines); otherwise they stay at 140 / 230 as before.
    const buyerTop = d.legacyLayout ? 140 : Math.max(140, doc.y + 8);
    doc.font('Helvetica-Bold').fontSize(10);
    arText(doc, d.buyer.name, 320, buyerTop, { width: W - 360 });
    doc.font('Helvetica').fontSize(8);
    for (const l of d.buyer.lines) arText(doc, l, undefined, undefined, { width: W - 360 });

    // Lines
    let y = d.legacyLayout ? 230 : Math.max(230, doc.y + 12);
    const prices = d.totals !== null;
    const hasDiscount = prices && d.lines.some((l) => (l.discountBp ?? 0) > 0 && l.listPriceCentimes !== null && l.listPriceCentimes !== undefined);
    const head = prices
      ? hasDiscount
        ? ['Désignation', 'Qté', 'Prix unitaire', 'Rem. %', 'TVA', 'Montant HT']
        : ['Désignation', 'Qté', 'Prix unitaire', 'TVA', 'Montant HT']
      : ['Désignation', 'Qté'];
    const xs = prices ? (hasDiscount ? [40, 260, 305, 385, 440, 490] : [40, 300, 350, 440, 490]) : [40, 450];
    const ws = prices ? (hasDiscount ? [215, 40, 75, 50, 45, W - 530] : [255, 45, 85, 45, W - 530]) : [400, W - 490];
    doc.font('Helvetica-Bold').fontSize(9);
    head.forEach((h, i) => doc.text(h, xs[i], y, { width: ws[i], align: i === 0 ? 'left' : 'right' }));
    y += 16;
    doc.moveTo(40, y - 3).lineTo(W - 40, y - 3).stroke('#999999');
    doc.font('Helvetica').fontSize(9);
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
      const rowHeight = Math.max(16, heightOf(doc, l.description, { width: ws[0] }) + 3);
      const proofWidth = W - 80;
      const proofHeight = l.vatEvidence ? heightOf(doc, l.vatEvidence, { width: proofWidth }) + 4 : 0;
      if (y + rowHeight + proofHeight > doc.page.height - doc.page.margins.bottom) {
        doc.addPage();
        y = doc.page.margins.top;
      }
      cells.forEach((c, i) => arText(doc, c, xs[i], y, { width: ws[i], align: i === 0 ? 'left' : 'right' }));
      y += rowHeight;
      if (l.vatEvidence) {
        arText(doc, l.vatEvidence, 40, y, { width: proofWidth });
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
        ['Taux TVA', 'Base HT', 'Montant TVA'].forEach((h, i) => doc.text(h, cols[i]![0], by, { width: cols[i]![1], align: i === 0 ? 'left' : 'right' }));
        doc.font('Helvetica');
        for (const r of breakdown) {
          by += 15;
          [pct(r.rateBp), `${money(r.htCentimes)} ${CURRENCY_LABEL}`, `${money(r.vatCentimes)} ${CURRENCY_LABEL}`].forEach((c, i) =>
            doc.text(c, cols[i]![0], by, { width: cols[i]![1], align: i === 0 ? 'left' : 'right' }),
          );
        }
      }
      const rows: [string, number][] = [
        ['Total HT', d.totals.ht],
        ['TVA', d.totals.vat],
        ['Total TTC', d.totals.ttc],
      ];
      for (const [k, v] of rows) {
        doc.font(k === 'Total TTC' ? 'Helvetica-Bold' : 'Helvetica').text(k, 350, y, { width: 130, align: 'right' });
        doc.text(`${money(v)} ${CURRENCY_LABEL}`, 480, y, { width: W - 520, align: 'right' });
        y += 15;
      }
    }

    if (d.draft || d.cancelled) {
      doc.save();
      doc.rotate(-40, { origin: [W / 2, doc.page.height / 2] });
      doc.font('Helvetica-Bold').fontSize(34).fillColor('#cc0000', 0.25);
      doc.text(d.draft ? DRAFT_MARK : CANCELLED_MARK, 0, doc.page.height / 2 - 30, { width: W, align: 'center', lineBreak: false });
      doc.restore();
    }
    doc.end();
  });
}
