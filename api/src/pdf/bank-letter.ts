// 1483 Bank letters: the PDF of « Ordre de virement » (OV-YYYY-NNNN) and « Demande de chéquier / carnet d'effets »
// (DC-YYYY-NNNN). French, A4, the company letterhead (name, ICE / IF / RC as on the other documents), place and date,
// the bank, « Objet : ... », the body, the signature block with a stamp area. Every figure comes from the letter's
// snapshot in the database (amounts, total, words, RIBs); nothing is computed here but formatting. The letter moves no
// money: it says so nowhere and claims nothing about certification. Deterministic bytes (compress: false, fixed date).
import PDFDocument from 'pdfkit';
import { heightOf as arHeight, text as arText } from './arabic.js';
import { LETTERHEAD_PAGE_NUMBER, LETTERHEAD_SAFE, pageMargins, useLetterhead, type Letterhead } from './letterhead.js';
import { CURRENCY_LABEL, money, partyOf } from './render.js';

export interface BankLetterTransferLine {
  beneficiary: string;
  bankName: string | null;
  rib: string;
  reference: string;
  amountCentimes: number;
}

interface LetterCommon {
  displayNumber: string;
  companyName: string;
  company: Record<string, unknown> | null;
  city: string;
  letterDate: string;
  bankName: string;
  agency: string | null;
  /** The company's own debit account, unsealed for this print only. */
  debitRib: string;
  creationDate: Date;
  /** 1605: the company's letterhead picture, or none. */
  letterhead?: Letterhead | null;
}
export interface TransferOrderLetter extends LetterCommon {
  kind: 'transfer_order';
  lines: BankLetterTransferLine[];
  totalCentimes: number;
  totalWordsFr: string;
}
export interface BookRequestLetter extends LetterCommon {
  kind: 'book_request';
  bookKind: 'cheque' | 'lcn';
  quantity: number;
  series: string;
  firstNumber: string;
  lastNumber: string;
  freeLeaves: number;
}
export type BankLetterDoc = TransferOrderLetter | BookRequestLetter;

const frDate = (iso: string): string => iso.slice(0, 10).split('-').reverse().join('/');

/** "011519000001205000534921" -> "011 519 0000012050005349 21" (bank, city, account, key). */
export function formatRib(rib: string): string {
  return /^[0-9]{24}$/.test(rib) ? [rib.slice(0, 3), rib.slice(3, 6), rib.slice(6, 22), rib.slice(22)].join(' ') : rib; // non-breaking spaces: a RIB never breaks across two lines
}

function drawBox(doc: PDFDocument, x: number, y: number, w: number, h: number, color: string): void {
  doc.moveTo(x, y).lineTo(x + w, y).lineTo(x + w, y + h).lineTo(x, y + h).lineTo(x, y).stroke(color);
}

export function bankLetterTitle(d: BankLetterDoc): string {
  return d.kind === 'transfer_order'
    ? 'Ordre de virement'
    : d.bookKind === 'cheque'
      ? 'Demande de chéquier'
      : "Demande de carnet d'effets (LCN)";
}

export function renderBankLetter(d: BankLetterDoc): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    const title = bankLetterTitle(d);
    const doc = new PDFDocument({
      size: 'A4',
      ...pageMargins(d.letterhead, 40),
      compress: false,
      bufferPages: true,
      info: { Title: `${title} ${d.displayNumber}`, Producer: 'Mosaid', Creator: 'Mosaid', CreationDate: d.creationDate },
    });
    const chunks: Buffer[] = [];
    doc.on('data', (c: Buffer) => chunks.push(c));
    doc.on('end', () => resolve(Buffer.concat(chunks)));
    doc.on('error', reject);

    const W = doc.page.width;
    const H = doc.page.height;
    const left = 40;
    const right = W - 40;
    const contentW = right - left;
    const lh = d.letterhead ?? null;
    const bottom = H - (lh ? LETTERHEAD_SAFE.bottom : 70);

    // Letterhead (left) and place + date (right)
    const party = partyOf(d.company, d.companyName);
    useLetterhead(doc, lh, party);
    if (!lh) {
      doc.font('Helvetica-Bold').fontSize(12).fillColor('#111827');
      arText(doc, party.name, left, 40, { width: 270 });
      doc.font('Helvetica').fontSize(8.5).fillColor('#374151');
      for (const line of party.lines) arText(doc, line, left, undefined, { width: 270 });
    }
    const headEnd = lh ? LETTERHEAD_SAFE.top + 14 : doc.y;
    doc.font('Helvetica').fontSize(10).fillColor('#111827');
    arText(doc, `${d.city}, le ${frDate(d.letterDate)}`, 320, lh ? LETTERHEAD_SAFE.top + 2 : 44, { width: right - 320, align: 'right' });

    // Addressee
    let y = Math.max(headEnd, 90) + 22;
    doc.font('Helvetica-Bold').fontSize(10.5).fillColor('#111827');
    doc.text('À Monsieur le Directeur', 320, y, { width: right - 320 });
    arText(doc, d.bankName, 320, undefined, { width: right - 320 });
    if (d.agency) {
      doc.font('Helvetica').fontSize(10);
      arText(doc, `Agence : ${d.agency}`, 320, undefined, { width: right - 320 });
    }
    y = Math.max(doc.y, y) + 18;

    // Subject
    doc.font('Helvetica-Bold').fontSize(11).fillColor('#111827');
    doc.text(`Objet : ${title} N° ${d.displayNumber}`, left, y, { width: contentW });
    y = doc.y + 12;
    doc.font('Helvetica').fontSize(10).fillColor('#1f2937');
    doc.text('Messieurs,', left, y, { width: contentW });
    y = doc.y + 8;

    if (d.kind === 'transfer_order') {
      doc.text(
        `Par le débit de notre compte n° ${formatRib(d.debitRib)} ouvert dans vos livres, nous vous prions de bien vouloir virer ` +
          `les sommes suivantes au profit des bénéficiaires ci-après :`,
        left,
        y,
        { width: contentW, align: 'left' },
      );
      y = doc.y + 12;

      // Columns: N°, Bénéficiaire, Banque, RIB (24 chiffres), Référence, Montant (DH)
      const xs = [40, 62, 160, 238, 392, 472];
      const ws = [22, 98, 78, 154, 80, right - 472];
      const headers = ['N°', 'Bénéficiaire', 'Banque', 'RIB (24 chiffres)', 'Référence', `Montant (${CURRENCY_LABEL})`];
      const header = (yy: number): number => {
        doc.moveTo(left, yy).lineTo(right, yy).stroke('#9ca3af');
        doc.font('Helvetica-Bold').fontSize(8.5).fillColor('#111827');
        headers.forEach((h, i) => {
          doc.text(h, xs[i]! + 2, yy + 5, { width: ws[i]! - 4, align: i === headers.length - 1 ? 'right' : 'left', lineBreak: false });
        });
        doc.moveTo(left, yy + 19).lineTo(right, yy + 19).stroke('#9ca3af');
        return yy + 23;
      };
      y = header(y);
      d.lines.forEach((l, idx) => {
        const bank = l.bankName ?? '—';
        const rowH = Math.max(
          18,
          arHeight(doc, l.beneficiary, { width: ws[1]! - 4 }) + 6,
          arHeight(doc, bank, { width: ws[2]! - 4 }) + 6,
          arHeight(doc, l.reference, { width: ws[4]! - 4 }) + 6,
        );
        if (y + rowH > bottom - 150) {
          doc.addPage();
          y = header(lh ? LETTERHEAD_SAFE.top + 2 : 46);
        }
        doc.font('Helvetica').fontSize(8.5).fillColor('#111827');
        doc.text(String(idx + 1), xs[0]! + 2, y + 2, { width: ws[0]! - 4, lineBreak: false });
        arText(doc, l.beneficiary, xs[1]! + 2, y + 2, { width: ws[1]! - 4 });
        arText(doc, bank, xs[2]! + 2, y + 2, { width: ws[2]! - 4 });
        doc.font('Courier').fontSize(8).text(formatRib(l.rib), xs[3]! + 2, y + 2, { width: ws[3]! - 4, lineBreak: false });
        doc.font('Helvetica').fontSize(8.5);
        arText(doc, l.reference, xs[4]! + 2, y + 2, { width: ws[4]! - 4 });
        doc.font('Helvetica-Bold').text(money(l.amountCentimes), xs[5]! + 2, y + 2, { width: ws[5]! - 4, align: 'right', lineBreak: false });
        y += rowH;
        doc.moveTo(left, y - 2).lineTo(right, y - 2).stroke('#e5e7eb');
      });

      if (y + 150 > bottom) {
        doc.addPage();
        y = lh ? LETTERHEAD_SAFE.top : 48;
      }
      y += 8;
      doc.font('Helvetica-Bold').fontSize(10).fillColor('#111827');
      doc.text(`Total (${d.lines.length} virement${d.lines.length > 1 ? 's' : ''}) :`, left, y, { width: contentW - 120, align: 'right' });
      doc.text(`${money(d.totalCentimes)} ${CURRENCY_LABEL}`, right - 115, y, { width: 115, align: 'right' });
      y += 20;
      doc.font('Helvetica').fontSize(9.5).fillColor('#1f2937');
      doc.text(`Arrêté le présent ordre de virement à la somme de ${d.totalWordsFr}.`, left, y, { width: contentW });
      y = doc.y + 12;
    } else {
      const what =
        d.bookKind === 'cheque'
          ? `${d.quantity} formule${d.quantity > 1 ? 's' : ''} de chèque (chéquier)`
          : `${d.quantity} formule${d.quantity > 1 ? 's' : ''} de lettre de change normalisée (LCN, carnet d'effets)`;
      doc.text(
        `Nous vous prions de bien vouloir mettre à notre disposition un nouveau ${d.bookKind === 'cheque' ? 'chéquier' : "carnet d'effets"} ` +
          `pour notre compte n° ${formatRib(d.debitRib)} ouvert dans vos livres.`,
        left,
        y,
        { width: contentW },
      );
      y = doc.y + 12;
      const rows: [string, string][] = [
        ['Type', d.bookKind === 'cheque' ? 'Chéquier (formules de chèque)' : "Carnet d'effets (LCN)"],
        ['Quantité demandée', what],
        ['Compte n°', formatRib(d.debitRib)],
        [
          'Carnet en cours',
          `${d.series ? `série ${d.series}, ` : ''}du n° ${d.firstNumber} au n° ${d.lastNumber} — ${d.freeLeaves} formule${d.freeLeaves > 1 ? 's' : ''} non utilisée${d.freeLeaves > 1 ? 's' : ''}`,
        ],
      ];
      for (const [k, v] of rows) {
        doc.font('Helvetica-Bold').fontSize(10).text(`${k} :`, left + 10, y, { width: 130 });
        doc.font('Helvetica').fontSize(10).text(v, left + 145, y, { width: contentW - 155 });
        y = Math.max(doc.y, y + 14) + 4;
      }
      y += 6;
    }

    doc.font('Helvetica').fontSize(10).fillColor('#1f2937');
    doc.text(
      "Nous vous prions d'agréer, Messieurs, l'expression de nos salutations distinguées.",
      left,
      y,
      { width: contentW },
    );
    y = doc.y + 18;
    if (y + 110 > (lh ? bottom : H - 40)) {
      doc.addPage();
      y = lh ? LETTERHEAD_SAFE.top : 48;
    }
    // Signature block: « Le gérant » and the stamp area
    const sigW = 220;
    doc.font('Helvetica-Bold').fontSize(10).fillColor('#111827');
    doc.text('Le gérant', right - sigW, y, { width: sigW, align: 'center' });
    y += 13;
    doc.font('Helvetica').fontSize(8).fillColor('#6b7280');
    doc.text('(Cachet et signature)', right - sigW, y, { width: sigW, align: 'center' });
    drawBox(doc, right - sigW, y + 14, sigW, 70, '#d1d5db');

    const range = doc.bufferedPageRange();
    for (let i = 0; i < range.count; i++) {
      doc.switchToPage(range.start + i);
      doc.page.margins.bottom = 0;
      doc.font('Helvetica').fontSize(8).fillColor('#6b7280');
      doc.text(`${d.displayNumber} — page ${i + 1} / ${range.count}`, left, H - (lh ? LETTERHEAD_PAGE_NUMBER : 34), { width: contentW, align: 'right', lineBreak: false });
    }
    doc.end();
  });
}
