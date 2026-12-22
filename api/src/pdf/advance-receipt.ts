import PDFDocument from 'pdfkit';
import { text as arText } from './arabic.js';
import { pageMargins, useLetterhead, type Letterhead } from './letterhead.js';
import { CURRENCY_LABEL, money } from './render.js';

export interface AdvanceReceiptData {
  id: string;
  displayNumber: string;
  givenOn: string;
  amountCentimes: number;
  method: 'virement' | 'especes' | 'cheque';
  bankAccountLabel: string | null;
  cashRegisterName: string | null;
  recoverMode: 'next' | 'fixed';
  recoverCentimes: number | null;
  note: string | null;
  createdAt: string;
  employee: {
    displayName: string;
    idNumber: string | null;
    cnssNumber: string | null;
  };
  company: {
    name: string;
    address: string | null;
    city: string | null;
    ice: string | null;
    rc: string | null;
    cnss: string | null;
  };
}

const frDate = (iso: string): string => iso.slice(0, 10).split('-').reverse().join('/');

const METHOD_FR: Record<AdvanceReceiptData['method'], string> = {
  virement: 'Virement bancaire',
  especes: 'Espèces (Caisse)',
  cheque: 'Chèque',
};

const METHOD_AR: Record<AdvanceReceiptData['method'], string> = {
  virement: 'تحويل بنكي',
  especes: 'نقداً',
  cheque: 'شيك',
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

/** Renders a deterministic bilingual (FR + AR) PDF receipt for a mid-month salary advance, ready to sign. */
export function renderAdvanceReceiptPdf(a: AdvanceReceiptData, letterhead: Letterhead | null = null): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    const doc = new PDFDocument({
      size: 'A4',
      ...pageMargins(letterhead, 44),
      compress: false,
      info: {
        Title: `Reçu d'avance ${a.displayNumber}`,
        CreationDate: new Date(a.createdAt),
      },
    });
    const chunks: Buffer[] = [];
    doc.on('data', (c: Buffer) => chunks.push(c));
    doc.on('end', () => resolve(Buffer.concat(chunks)));
    doc.on('error', reject);

    const W = doc.page.width;
    const left = 44;
    const contentW = W - left * 2;
    useLetterhead(doc, letterhead);
    let y = doc.page.margins.top;

    // Header: Company & Title
    doc.font('Helvetica-Bold').fontSize(14).fillColor('#111827');
    if (!letterhead) arText(doc, a.company.name, left, y, { width: 280 });
    doc.font('Helvetica-Bold').fontSize(13);
    doc.text("REÇU D'AVANCE SUR SALAIRE", left, y, { width: contentW, align: 'right' });
    y += 18;
    doc.font('Helvetica').fontSize(10);
    arText(doc, 'إيصال تسبيق على الأجر', left, y, { width: contentW, align: 'right' });
    y += 16;

    doc.fontSize(9).fillColor('#4b5563');
    const legalParts = [
      a.company.address,
      a.company.city,
      a.company.ice ? `ICE: ${a.company.ice}` : null,
      a.company.rc ? `RC: ${a.company.rc}` : null,
      a.company.cnss ? `CNSS: ${a.company.cnss}` : null,
    ].filter(Boolean);
    if (legalParts.length > 0 && !letterhead) {
      arText(doc, legalParts.join(' • '), left, y, { width: 320 });
    }
    doc.font('Helvetica-Bold').fillColor('#111827').text(`N° ${a.displayNumber}`, left, y, { width: contentW, align: 'right' });
    y += 14;
    doc.font('Helvetica').text(`Date : ${frDate(a.givenOn)}`, left, y, { width: contentW, align: 'right' });
    y += 24;

    doc.moveTo(left, y).lineTo(W - left, y).stroke('#d1d5db');
    y += 18;

    // Employee box
    doc.font('Helvetica-Bold').fontSize(10).fillColor('#111827');
    arText(doc, 'Bénéficiaire / المستفيد(ة)', left, y, { width: contentW });
    y += 16;
    doc.font('Helvetica').fontSize(10);
    arText(doc, `Nom complet / الاسم الكامل : ${a.employee.displayName}`, left, y, { width: contentW });
    y += 16;
    if (a.employee.idNumber) {
      arText(doc, `CIN / ر.ب.و : ${a.employee.idNumber}`, left, y, { width: contentW });
      y += 15;
    }
    if (a.employee.cnssNumber) {
      doc.text(`N° CNSS : ${a.employee.cnssNumber}`, left, y);
      y += 15;
    }
    y += 10;

    // Advance details box
    const amountLabel = `${money(a.amountCentimes)} ${CURRENCY_LABEL}`;
    const sourceText = a.bankAccountLabel
      ? `${METHOD_FR[a.method]} — ${a.bankAccountLabel}`
      : a.cashRegisterName
        ? `${METHOD_FR[a.method]} — ${a.cashRegisterName}`
        : METHOD_FR[a.method];
    const recoverFr = a.recoverMode === 'fixed' && a.recoverCentimes
      ? `Retenue mensuelle de ${money(a.recoverCentimes)} ${CURRENCY_LABEL} jusqu'à remboursement`
      : 'Retenue intégrale sur le prochain bulletin de paie';
    const recoverAr = a.recoverMode === 'fixed' && a.recoverCentimes
      ? `اقتطاع شهري قدره ${money(a.recoverCentimes)} درهم إلى حين الاسترداد الكامل`
      : 'اقتطاع كلي من ورقة الأداء المقبلة';

    drawBox(doc, left, y, contentW, a.note ? 108 : 88, '#9ca3af');
    let by = y + 12;
    doc.font('Helvetica-Bold').fontSize(11);
    doc.text(`Montant versé : ${amountLabel}`, left + 12, by, { width: contentW - 24 });
    arText(doc, `المبلغ المؤدى : ${money(a.amountCentimes)} درهم`, left + 12, by, { width: contentW - 24, align: 'right' });
    by += 20;
    doc.font('Helvetica').fontSize(9.5);
    arText(doc, `Mode de règlement : ${sourceText} (${METHOD_AR[a.method]})`, left + 12, by, { width: contentW - 24 });
    by += 18;
    arText(doc, `Récupération : ${recoverFr}`, left + 12, by, { width: contentW - 24 });
    by += 16;
    arText(doc, recoverAr, left + 12, by, { width: contentW - 24, align: 'right' });
    if (a.note) {
      by += 18;
      arText(doc, `Note / ملاحظة : ${a.note}`, left + 12, by, { width: contentW - 24 });
    }
    y += (a.note ? 108 : 88) + 22;

    // Declaration & Signatures
    doc.font('Helvetica').fontSize(9.5).fillColor('#111827');
    arText(
      doc,
      `Je soussigné(e) ${a.employee.displayName} reconnais avoir reçu ce jour à titre d'avance sur salaire la somme de ${amountLabel}, qui sera retenue sur ma paie selon les modalités ci-dessus.`,
      left, y, { width: contentW },
    );
    y += 32;
    arText(
      doc,
      `أنا الموقع(ة) أسفله أشهد بأنني توصلت بالمبلغ المذكور أعلاه كتسبيق على الأجر ليتم اقتطاعه وفق الشروط أعلاه.`,
      left, y, { width: contentW, align: 'right' },
    );
    y += 42;

    const sigW = (contentW - 30) / 2;
    doc.font('Helvetica-Bold').fontSize(9.5);
    arText(doc, "Pour l'employeur / عن المشغل", left, y, { width: sigW, align: 'center' });
    arText(doc, 'Signature du salarié / توقيع الأجير', left + sigW + 30, y, { width: sigW, align: 'center' });
    y += 14;
    doc.font('Helvetica').fontSize(8.5).fillColor('#6b7280');
    arText(doc, '(Cachet et signature)', left, y, { width: sigW, align: 'center' });
    arText(doc, '(« Lu et approuvé » / « قرأت ووافقت »)', left + sigW + 30, y, { width: sigW, align: 'center' });
    y += 12;
    drawBox(doc, left, y, sigW, 64, '#d1d5db');
    drawBox(doc, left + sigW + 30, y, sigW, 64, '#d1d5db');

    doc.end();
  });
}
