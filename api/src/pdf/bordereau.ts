// MP1b: the bordereau des prix / détail estimatif of a tender (A4, several pages). Every figure and the
// amounts in words come from the database (documents.tender_bordereau: app.tender_totals for the VAT
// per lot and rate, app.amount_in_words); nothing is computed here but formatting. HT only on the
// lines, never a cost. One group per bid lot (lines without a lot first): its lines, then Total HT /
// TVA x % per rate / Total TTC and "Arrêté le présent bordereau à la somme de ...". Several groups: the
// tender total after them. Not filed yet: "Document de travail — non déposé" on every page, no number.
// Same font, money and quantity formats as render.ts (Helvetica, WinAnsi; streams not compressed); free text
// through arabic.ts as there (T02-001).
import { CANCELLED_MARK } from '@erp/contract';
import PDFDocument from 'pdfkit';
import { heightOf as arHeight, hasArabic, text as arText } from './arabic.js';
import { LETTERHEAD_PAGE_NUMBER, LETTERHEAD_SAFE, pageMargins, useLetterhead, type Letterhead } from './letterhead.js';
import { CURRENCY_LABEL, money, qtyFr, type PdfParty } from './render.js';

/** The working-copy mark (Verdict MP1 ruling 4): a bordereau printed before the filing. */
export const BORDEREAU_DRAFT_MARK = 'Document de travail — non déposé';

export interface BordereauFigures {
  htCentimes: number;
  vatCentimes: number;
  ttcCentimes: number;
  vatByRate: { rateBp: number; htCentimes: number; vatCentimes: number }[];
  ttcWords: string;
}
export interface BordereauLine {
  kind: 'section' | 'prix';
  priceNo: string | null;
  designation: string;
  unit: string | null;
  quantity: string | null;
  unitPriceCentimes: number | null;
  htCentimes: number | null;
}
export interface BordereauGroup extends BordereauFigures {
  lotNo: number | null;
  object: string | null;
  lines: BordereauLine[];
}
export interface BordereauDoc {
  company: PdfParty;
  reference: string;
  object: string;
  buyerName: string;
  /** Header lines under the title ("Date limite de dépôt : ..."). */
  dates: [string, string][];
  /** null = no mark (filed); else the mark printed across every page. */
  mark: typeof BORDEREAU_DRAFT_MARK | typeof CANCELLED_MARK | null;
  groups: BordereauGroup[];
  total: BordereauFigures;
  creationDate: Date;
  /** 1605: the company's letterhead picture, or none. */
  letterhead?: Letterhead | null;
}

const NONE = '—';
const pct = (bp: number) => `${(bp / 100).toFixed(bp % 100 === 0 ? 0 : 2).replace('.', ',')} %`;

/** "Arrêté le présent bordereau [du lot n° 2] à la somme de ... toutes taxes comprises." (one sentence). */
export function sentence(words: string, lotNo: number | null, total = false): string {
  const what = total ? "le montant total de l'offre" : lotNo === null ? 'le présent bordereau' : `le présent bordereau du lot n° ${lotNo}`;
  return `Arrêté ${what} à la somme de ${words} toutes taxes comprises.`;
}

export function renderBordereau(d: BordereauDoc): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    const doc = new PDFDocument({
      size: 'A4',
      ...pageMargins(d.letterhead, 40),
      compress: false,
      bufferPages: true,
      info: { Title: `Bordereau des prix ${d.reference}`, Producer: 'Mosaid', Creator: 'Mosaid', CreationDate: d.creationDate },
    });
    const chunks: Buffer[] = [];
    doc.on('data', (c) => chunks.push(c));
    doc.on('end', () => resolve(Buffer.concat(chunks)));
    doc.on('error', reject);

    const W = doc.page.width;
    const H = doc.page.height;
    const lh = d.letterhead ?? null;
    useLetterhead(doc, lh, d.company);
    const TOP = lh ? LETTERHEAD_SAFE.top : 40;
    const BOTTOM = H - (lh ? LETTERHEAD_SAFE.bottom : 60);
    // Columns: N°, Désignation, Unité, Quantité, Prix unitaire HT, Montant HT.
    const xs = [40, 80, 290, 335, 395, 470];
    const ws = [36, 206, 42, 56, 72, W - 40 - 470];
    const head = ['N°', 'Désignation', 'Unité', 'Quantité', 'P.U. HT', 'Montant HT'];

    // Header (first page): our company left, title + reference + buyer right.
    if (!lh) {
      doc.font('Helvetica-Bold').fontSize(12);
      arText(doc, d.company.name, 40, 40, { width: 250 });
      doc.font('Helvetica').fontSize(8);
      for (const l of d.company.lines) arText(doc, l, undefined, undefined, { width: 250 });
    }
    const leftEnd = lh ? 0 : doc.y;
    doc.font('Helvetica-Bold').fontSize(14).text('Bordereau des prix — Détail estimatif', 300, TOP, { width: W - 340, align: 'right' });
    doc.font('Helvetica').fontSize(9);
    arText(doc, `Appel d'offres n° ${d.reference}`, undefined, undefined, { width: W - 340, align: 'right' });
    arText(doc, `Maître d'ouvrage : ${d.buyerName}`, undefined, undefined, { width: W - 340, align: 'right' });
    for (const [k, v] of d.dates) arText(doc, `${k} : ${v}`, undefined, undefined, { width: W - 340, align: 'right' });
    doc.text(`Montants en ${CURRENCY_LABEL}`, { width: W - 340, align: 'right' });
    let y = Math.max(leftEnd, doc.y) + 12;
    if (hasArabic(d.object)) {
      // No continued text across fonts: the label, then the object beside it in its own box.
      doc.font('Helvetica-Bold').fontSize(9).text('Objet :', 40, y, { lineBreak: false });
      const lw = doc.widthOfString('Objet : ');
      doc.font('Helvetica');
      arText(doc, d.object, 40 + lw, y, { width: W - 80 - lw });
    } else doc.font('Helvetica-Bold').fontSize(9).text('Objet :', 40, y, { continued: true }).font('Helvetica').text(` ${d.object}`, { width: W - 80 });
    y = doc.y + 10;

    const newPage = () => {
      doc.addPage();
      y = TOP;
    };
    const ensure = (h: number) => {
      if (y + h > BOTTOM) {
        newPage();
        return true;
      }
      return false;
    };
    const tableHead = () => {
      doc.font('Helvetica-Bold').fontSize(8.5);
      head.forEach((h, i) => doc.text(h, xs[i]!, y, { width: ws[i]!, align: i <= 1 ? 'left' : 'right' }));
      y += 14;
      doc.moveTo(40, y - 3).lineTo(W - 40, y - 3).stroke('#999999');
    };
    const figureRow = (label: string, value: number, bold = false) => {
      ensure(14);
      doc.font(bold ? 'Helvetica-Bold' : 'Helvetica').fontSize(9);
      doc.text(label, 290, y, { width: 175, align: 'right' });
      doc.text(`${money(value)} ${CURRENCY_LABEL}`, 470, y, { width: W - 510, align: 'right' });
      y += 14;
    };
    const foot = (f: BordereauFigures, lotNo: number | null, total: boolean) => {
      y += 4;
      figureRow(total ? "Total HT de l'offre" : 'Total HT', f.htCentimes);
      for (const r of f.vatByRate) figureRow(`TVA ${pct(r.rateBp)}${f.vatByRate.length > 1 ? ` (sur ${money(r.htCentimes)})` : ''}`, r.vatCentimes);
      if (f.vatByRate.length === 0) figureRow('TVA', 0);
      figureRow(total ? "Total TTC de l'offre" : 'Total TTC', f.ttcCentimes, true);
      const s = sentence(f.ttcWords, lotNo, total);
      doc.font('Helvetica-Oblique').fontSize(9);
      const h = doc.heightOfString(s, { width: W - 80 });
      ensure(h + 8);
      y += 4;
      doc.text(s, 40, y, { width: W - 80 });
      y += h + 12;
    };

    for (const g of d.groups) {
      ensure(60);
      if (g.lotNo !== null) {
        doc.font('Helvetica-Bold').fontSize(10);
        arText(doc, `Lot n° ${g.lotNo} : ${g.object ?? ''}`, 40, y, { width: W - 80 });
        y = doc.y + 6;
      }
      tableHead();
      for (const l of g.lines) {
        doc.font(l.kind === 'section' ? 'Helvetica-Bold' : 'Helvetica').fontSize(8.5);
        const h = Math.max(12, arHeight(doc, l.designation, { width: ws[1]! })) + 4;
        if (ensure(h)) tableHead();
        doc.font(l.kind === 'section' ? 'Helvetica-Bold' : 'Helvetica').fontSize(8.5);
        const cells =
          l.kind === 'section'
            ? [l.priceNo ?? '', l.designation]
            : [
                l.priceNo ?? '',
                l.designation,
                l.unit ?? '',
                l.quantity === null ? NONE : qtyFr(l.quantity),
                l.unitPriceCentimes === null ? NONE : money(l.unitPriceCentimes),
                l.htCentimes === null ? NONE : money(l.htCentimes),
              ];
        cells.forEach((c, i) => arText(doc, c, xs[i]!, y, { width: ws[i]!, align: i <= 1 ? 'left' : 'right' }));
        y += h;
      }
      doc.moveTo(40, y).lineTo(W - 40, y).stroke('#999999');
      foot(g, g.lotNo, false);
    }
    if (d.groups.length === 0) {
      doc.font('Helvetica').fontSize(9).text('Aucune ligne de prix.', 40, y, { width: W - 80 });
      y = doc.y + 10;
    }
    if (d.groups.length > 1) {
      ensure(90);
      doc.font('Helvetica-Bold').fontSize(10).text("Récapitulatif de l'offre", 40, y, { width: W - 80 });
      y = doc.y + 4;
      foot(d.total, null, true);
    }

    // Every page: the mark across it and "Page i / n" at the foot.
    const range = doc.bufferedPageRange();
    for (let i = range.start; i < range.start + range.count; i++) {
      doc.switchToPage(i);
      // The foot line sits in the bottom margin: no margin while writing it, so pdfkit adds no page.
      doc.page.margins.bottom = 0;
      doc.font('Helvetica').fontSize(8).fillColor('#666666');
      arText(doc, `${d.reference} — page ${i - range.start + 1} / ${range.count}`, 40, H - (lh ? LETTERHEAD_PAGE_NUMBER : 40), { width: W - 80, align: 'center', lineBreak: false });
      doc.fillColor('#000000');
      if (d.mark) {
        doc.save();
        doc.rotate(-40, { origin: [W / 2, H / 2] });
        doc.font('Helvetica-Bold').fontSize(30).fillColor('#cc0000', 0.25);
        doc.text(d.mark, 0, H / 2 - 30, { width: W, align: 'center', lineBreak: false });
        doc.restore();
      }
    }
    doc.end();
  });
}
