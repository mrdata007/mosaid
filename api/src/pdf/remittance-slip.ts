// W4-7b: Remittance / deposit-slip PDF ("Bordereau de remise à l'encaissement") for existing
// public.bank_deposits (received cheques and LCN, server-numbered REM-YYYY-NNNN).
// Every total and the amount in words come from the database; nothing is summed here.
// Deterministic bytes (compress: false, fixed CreationDate). Never claims certification or CNDP compliance.
import { CANCELLED_MARK, DRAFT_MARK } from '@erp/contract';
import PDFDocument from 'pdfkit';
import { drawBankMark, findBankMark } from './bank-marks.js';
import { heightOf as arHeight, text as arText } from './arabic.js';
import { CURRENCY_LABEL, money, type PdfParty } from './render.js';

export interface RemittanceSlipLine {
  method: 'cash' | 'cheque' | 'transfer' | 'lcn';
  instrumentNumber: string | null;
  bankName: string | null;
  drawerName: string | null;
  customerName: string;
  dueDate: string | null;
  paidOn: string;
  amountCentimes: number;
}

export interface RemittanceSlipDoc {
  company: PdfParty;
  status: 'draft' | 'done' | 'cancelled';
  displayNumber: string | null;
  bankName: string | null;
  bankAccount: string | null;
  depositedOn: string | null;
  totalCentimes: number;
  totalWordsFr: string;
  note: string | null;
  lines: RemittanceSlipLine[];
  creationDate: Date;
}

const frDate = (iso: string | null | undefined): string => (iso ? iso.slice(0, 10).split('-').reverse().join('/') : '—');

const METHOD_LABEL: Record<RemittanceSlipLine['method'], string> = {
  cheque: 'Chèque',
  lcn: 'LCN',
  transfer: 'Virement',
  cash: 'Espèces',
};

function drawBox(doc: PDFDocument, x: number, y: number, w: number, h: number, color: string): void {
  doc
    .moveTo(x, y)
    .lineTo(x + w, y)
    .lineTo(x + w, y + h)
    .lineTo(x, y + h)
    .lineTo(x, y)
    .stroke(color);
}

/** Renders a clean, printable A4 remittance slip PDF for received cheques and LCN. */
export function renderRemittanceSlip(d: RemittanceSlipDoc): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    const titleNum = d.displayNumber ?? 'Brouillon';
    const doc = new PDFDocument({
      size: 'A4',
      margin: 20,
      compress: false,
      bufferPages: true,
      info: {
        Title: `Bordereau de remise ${titleNum}`,
        Producer: 'Mosaid',
        Creator: 'Mosaid',
        CreationDate: d.creationDate,
      },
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
    const bottom = H - 56;

    // Columns: N°, Type, N° pièce, Banque tirée, Tireur / Client, Échéance, Montant (DH)
    const xs = [40, 66, 114, 194, 286, 412, 474];
    const ws = [24, 46, 78, 90, 124, 60, right - 474];
    const headers = ['N°', 'Type', 'N° pièce', 'Banque tirée', 'Tireur / Client', 'Échéance', 'Montant'];

    const drawMark = () => {
      const mark = d.status === 'cancelled' ? CANCELLED_MARK : d.status === 'draft' ? DRAFT_MARK : null;
      if (!mark) return;
      doc.save();
      doc.fillColor('#b91c1c').font('Helvetica-Bold').fontSize(10);
      doc.text(mark, left, 22, { width: contentW, align: 'center' });
      doc.restore();
    };

    const drawTableHeader = (yPos: number): number => {
      doc.moveTo(left, yPos).lineTo(right, yPos).stroke('#9ca3af');
      doc.font('Helvetica-Bold').fontSize(8.5).fillColor('#111827');
      for (let i = 0; i < headers.length; i++) {
        doc.text(headers[i]!, xs[i]! + 2, yPos + 5, {
          width: ws[i]! - 4,
          align: i === headers.length - 1 ? 'right' : 'left',
          lineBreak: false,
        });
      }
      doc.moveTo(left, yPos + 20).lineTo(right, yPos + 20).stroke('#9ca3af');
      return yPos + 24;
    };

    drawMark();

    // Header: Company (left) & Remittance Title / Number (right)
    doc.font('Helvetica-Bold').fontSize(12).fillColor('#111827');
    arText(doc, d.company.name, left, 42, { width: 245 });
    doc.font('Helvetica').fontSize(8).fillColor('#374151');
    for (const line of d.company.lines) {
      arText(doc, line, left, undefined, { width: 245 });
    }
    const leftEnd = doc.y;

    doc.font('Helvetica-Bold').fontSize(13.5).fillColor('#111827');
    doc.text("Bordereau de remise à l'encaissement", 295, 42, { width: right - 295, align: 'right' });
    doc.font('Helvetica').fontSize(9.5).fillColor('#374151');
    arText(doc, 'حافظة إيداع الشيكات والكمبيالات', 295, 60, { width: right - 295, align: 'right' });
    doc.font('Helvetica-Bold').fontSize(11).fillColor('#111827');
    if (d.displayNumber) {
      doc.text(`N° ${d.displayNumber}`, 295, 76, { width: right - 295, align: 'right' });
    } else {
      doc.text(d.status === 'cancelled' ? 'Remise annulée' : 'Brouillon (non numéroté)', 295, 76, { width: right - 295, align: 'right' });
    }
    doc.font('Helvetica').fontSize(9).fillColor('#374151');
    doc.text(`Date du dépôt : ${frDate(d.depositedOn)}`, 295, 92, { width: right - 295, align: 'right' });
    doc.text(`Montants en ${CURRENCY_LABEL}`, 295, 105, { width: right - 295, align: 'right' });

    let y = Math.max(leftEnd, doc.y) + 14;

    // Bank & Summary Box
    const chequeCount = d.lines.filter((l) => l.method === 'cheque').length;
    const lcnCount = d.lines.filter((l) => l.method === 'lcn').length;
    const countParts: string[] = [];
    if (chequeCount > 0) countParts.push(`${chequeCount} chèque${chequeCount > 1 ? 's' : ''}`);
    if (lcnCount > 0) countParts.push(`${lcnCount} LCN`);
    const countSummary = countParts.length > 0 ? `${d.lines.length} (${countParts.join(', ')})` : `${d.lines.length}`;

    // Bank mark at the top of the box: our own coloured text mark for the main Moroccan banks.
    // Unknown bank: no box, the "Banque destinataire" line below already prints the name as text.
    const hasMark = findBankMark(d.bankName, d.bankAccount) !== null;
    const markH = hasMark ? 34 : 0;
    drawBox(doc, left, y, contentW, 54 + markH, '#d1d5db');
    if (hasMark) drawBankMark(doc, d.bankName, d.bankAccount, left + 10, y + 8, 150, 22);
    doc.font('Helvetica-Bold').fontSize(9).fillColor('#111827');
    arText(doc, `Banque destinataire : ${d.bankName ?? '—'}`, left + 10, y + 9 + markH, { width: 290 });
    doc.font('Helvetica').fontSize(9).fillColor('#374151');
    arText(doc, `Compte / RIB : ${d.bankAccount ?? '—'}`, left + 10, y + 25 + markH, { width: 290 });
    doc.text(`Nombre de valeurs : ${countSummary}`, left + 10, y + 39 + markH, { width: 290 });

    doc.font('Helvetica-Bold').fontSize(10.5).fillColor('#111827');
    doc.text(`Total : ${money(d.totalCentimes)} ${CURRENCY_LABEL}`, left + 305, y + 18 + markH, {
      width: contentW - 315,
      align: 'right',
    });

    y += 66 + markH;
    y = drawTableHeader(y);

    // Lines
    doc.font('Helvetica').fontSize(8.5).fillColor('#111827');
    d.lines.forEach((line, idx) => {
      const party = line.drawerName && line.drawerName !== line.customerName
        ? `${line.drawerName} (${line.customerName})`
        : line.customerName;
      const bankCell = line.bankName ?? '—';
      const numCell = line.instrumentNumber ?? '—';
      const dueCell = frDate(line.dueDate ?? line.paidOn);
      const rowH = Math.max(
        18,
        arHeight(doc, party, { width: ws[4]! - 4 }) + 6,
        arHeight(doc, bankCell, { width: ws[3]! - 4 }) + 6,
      );
      if (y + rowH > bottom) {
        doc.addPage();
        drawMark();
        y = drawTableHeader(46);
      }
      doc.font('Helvetica').fontSize(8.5).fillColor('#111827');
      doc.text(String(idx + 1), xs[0]! + 2, y + 2, { width: ws[0]! - 4, lineBreak: false });
      doc.text(METHOD_LABEL[line.method], xs[1]! + 2, y + 2, { width: ws[1]! - 4, lineBreak: false });
      arText(doc, numCell, xs[2]! + 2, y + 2, { width: ws[2]! - 4 });
      arText(doc, bankCell, xs[3]! + 2, y + 2, { width: ws[3]! - 4 });
      arText(doc, party, xs[4]! + 2, y + 2, { width: ws[4]! - 4 });
      doc.text(dueCell, xs[5]! + 2, y + 2, { width: ws[5]! - 4, lineBreak: false });
      doc.font('Helvetica-Bold').text(money(line.amountCentimes), xs[6]! + 2, y + 2, {
        width: ws[6]! - 4,
        align: 'right',
        lineBreak: false,
      });
      y += rowH;
      doc.moveTo(left, y - 2).lineTo(right, y - 2).stroke('#e5e7eb');
    });

    // Total & Amount in words + Note + Signatures
    const footerNeeded = d.note ? 165 : 140;
    if (y + footerNeeded > bottom) {
      doc.addPage();
      drawMark();
      y = 48;
    }

    y += 8;
    doc.font('Helvetica-Bold').fontSize(10).fillColor('#111827');
    doc.text(`Total de la remise (${d.lines.length} valeur${d.lines.length > 1 ? 's' : ''}) :`, left, y, { width: contentW - 120, align: 'right' });
    doc.text(`${money(d.totalCentimes)} ${CURRENCY_LABEL}`, right - 115, y, { width: 115, align: 'right' });
    y += 18;

    doc.font('Helvetica').fontSize(9).fillColor('#1f2937');
    const wordsSentence = `Arrêté le présent bordereau à la somme de ${d.totalWordsFr}.`;
    arText(doc, wordsSentence, left, y, { width: contentW });
    y = doc.y + 8;

    if (d.note) {
      doc.font('Helvetica').fontSize(8.5).fillColor('#4b5563');
      arText(doc, `Note : ${d.note}`, left, y, { width: contentW });
      y = doc.y + 10;
    }

    y += 10;
    const sigW = (contentW - 24) / 2;
    doc.font('Helvetica-Bold').fontSize(9).fillColor('#111827');
    doc.text('Cachet et signature du remettant', left, y, { width: sigW, align: 'center' });
    doc.text('Accusé de réception de la banque', left + sigW + 24, y, { width: sigW, align: 'center' });
    y += 13;
    doc.font('Helvetica').fontSize(8).fillColor('#6b7280');
    doc.text('(Date, signature et cachet)', left, y, { width: sigW, align: 'center' });
    doc.text('(Date, cachet et visa de l’agence)', left + sigW + 24, y, { width: sigW, align: 'center' });
    y += 12;
    drawBox(doc, left, y, sigW, 66, '#d1d5db');
    drawBox(doc, left + sigW + 24, y, sigW, 66, '#d1d5db');

    // Page numbers across all buffered pages
    const range = doc.bufferedPageRange();
    for (let i = 0; i < range.count; i++) {
      doc.switchToPage(range.start + i);
      doc.font('Helvetica').fontSize(8).fillColor('#6b7280');
      doc.text(`Page ${i + 1} / ${range.count}`, left, H - 34, { width: contentW, align: 'right', lineBreak: false });
    }

    doc.end();
  });
}
