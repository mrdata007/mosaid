// W4-4: the occasional payment voucher (one page, French or Arabic) and the yearly list per payee (PDF and CSV) for the
// annual declaration. Pure renderers: every figure comes from the payroll.occasional_get / payroll.occasional_year ops
// (the database computes it); nothing is computed here but formatting. Free text and Arabic labels go through
// pdf/arabic.ts (shaping, right to left). Pay data: these bytes are only streamed to the caller, never stored.
import type { OccasionalPayment, OccasionalYearRow, OccasionalCompany, z } from '@erp/contract';
import PDFDocument from 'pdfkit';
import { csv } from '../export/csv.js';
import { column, type Lang } from '../export/columns.js';
import { heightOf, text } from '../pdf/arabic.js';
import { pageMargins, useLetterhead, type Letterhead } from '../pdf/letterhead.js';
import { CURRENCY_LABEL, money } from '../pdf/render.js';

type Payment = z.output<typeof OccasionalPayment>;
type YearRow = z.output<typeof OccasionalYearRow>;
type Company = z.output<typeof OccasionalCompany>;

const T = {
  voucher: ['Reçu de paiement — rémunération occasionnelle', 'وصل أداء — أجرة عرضية'],
  number: ['N°', 'رقم'],
  draft: ['BROUILLON — sans valeur', 'مسودة — بدون قيمة'],
  cancelled: ['ANNULÉ', 'ملغى'],
  date: ['Date du paiement', 'تاريخ الأداء'],
  payee: ['Bénéficiaire', 'المستفيد'],
  name: ['Nom et prénom', 'الاسم الكامل'],
  cin: ['CIN', 'رقم البطاقة الوطنية'],
  address: ['Adresse', 'العنوان'],
  rib: ['RIB se terminant par', 'الحساب البنكي المنتهي بـ'],
  service: ['Prestation', 'الخدمة المقدمة'],
  gross: ['Montant brut', 'المبلغ الإجمالي'],
  withholding: ['Retenue à la source IR', 'الاقتطاع من المنبع برسم الضريبة على الدخل'],
  net: ['Net payé', 'المبلغ الصافي المؤدى'],
  method: ['Mode de paiement', 'طريقة الأداء'],
  virement: ['Virement bancaire', 'تحويل بنكي'],
  cheque: ['Chèque', 'شيك'],
  law: [
    // {article}: the CGI article of the payment date.
    'Retenue à la source au titre de l’IR sur le montant brut, sans déduction (CGI, art. 58-II-C et {article}), versée au Trésor par le payeur. Elle ne dispense pas le bénéficiaire de la déclaration annuelle (art. 82).',
    // Article numbers only: Latin letters inside an Arabic line reorder badly ("58-II-C"); the French voucher has them.
    'اقتطاع من المنبع برسم الضريبة على الدخل من المبلغ الإجمالي دون أي خصم (المدونة العامة للضرائب، المادتان 58 و73)، يدفعه المؤدي إلى الخزينة. ولا يعفي المستفيد من الإقرار السنوي (المادة 82).',
  ],
  payer: ['Pour l’entreprise', 'عن المقاولة'],
  received: ['Le bénéficiaire (lu et reçu)', 'المستفيد (قرأ وتسلم)'],
  reason: ['Motif de l’annulation', 'سبب الإلغاء'],
  yearTitle: ['Paiements occasionnels — état annuel par bénéficiaire', 'الأداءات العرضية — بيان سنوي حسب المستفيد'],
  year: ['Année', 'السنة'],
  payments: ['Paiements', 'عدد الأداءات'],
  total: ['Total', 'المجموع'],
  yearNote: [
    'Paiements confirmés de l’année, par date de paiement. Document de travail pour la déclaration annuelle, pas une déclaration.',
    'الأداءات المؤكدة خلال السنة حسب تاريخ الأداء. وثيقة عمل للإقرار السنوي، وليست إقراراً.',
  ],
  page: ['Page', 'صفحة'],
} as const;
const pick = (lang: Lang, k: keyof typeof T) => T[k][lang === 'fr' ? 0 : 1];
const pct = (bp: number) => `${(bp / 100).toFixed(bp % 100 === 0 ? 0 : 2).replace('.', ',')} %`;
const frDay = (iso: string) => `${iso.slice(8, 10)}/${iso.slice(5, 7)}/${iso.slice(0, 4)}`;
const dh = (centimes: number) => `${money(centimes)} ${CURRENCY_LABEL}`;

function collect(doc: InstanceType<typeof PDFDocument>): Promise<Buffer> {
  const chunks: Buffer[] = [];
  return new Promise((resolve, reject) => {
    doc.on('data', (c: Buffer) => chunks.push(c));
    doc.on('end', () => resolve(Buffer.concat(chunks)));
    doc.on('error', reject);
  });
}

function masthead(company: Company): string[] {
  const ids = [company.ice ? `ICE ${company.ice}` : null, company.taxId ? `IF ${company.taxId}` : null, company.rc ? `RC ${company.rc}` : null]
    .filter((x): x is string => x !== null);
  const place = [company.address, company.city].filter((x): x is string => !!x && x.trim() !== '').join(', ');
  return [ids.join('    '), place].filter((x) => x !== '');
}

/** The voucher of one payment: a draft carries the draft mark and no number; a reversed one ANNULÉ and its reason. */
export function voucherPdf(p: Payment, lang: Lang, creationDate: Date, letterhead: Letterhead | null = null): Promise<Buffer> {
  const rtl = lang === 'ar';
  const align = rtl ? 'right' : 'left';
  const doc = new PDFDocument({
    size: 'A4', ...pageMargins(letterhead, 48), compress: false,
    info: { Title: `${pick('fr', 'voucher')} ${p.number ?? ''}`.trim(), Producer: 'Mosaid', Creator: 'Mosaid', CreationDate: creationDate },
  });
  const bytes = collect(doc);
  const M = 48;
  const W = doc.page.width - 2 * M;
  useLetterhead(doc, letterhead, null, lang);
  let y = doc.page.margins.top;
  const line = (s: string, size: number, bold = false, gap = 4, opts: { align?: 'left' | 'right' | 'center' } = {}) => {
    doc.font(bold ? 'Helvetica-Bold' : 'Helvetica').fontSize(size);
    const o = { width: W, align: opts.align ?? align };
    const h = heightOf(doc, s, o);
    text(doc, s, M, y, o);
    y += h + gap;
  };
  // A label and its value on one row (label on the reading side).
  const pair = (label: string, value: string, bold = false) => {
    doc.font('Helvetica').fontSize(10);
    const lw = 215;
    const vw = W - lw - 10;
    const hv = (() => { doc.font(bold ? 'Helvetica-Bold' : 'Helvetica'); return heightOf(doc, value, { width: vw, align }); })();
    doc.font('Helvetica');
    const h = Math.max(heightOf(doc, label, { width: lw, align }), hv);
    const [lx, vx] = rtl ? [M + W - lw, M] : [M, M + lw + 10];
    text(doc, label, lx, y, { width: lw, align });
    doc.font(bold ? 'Helvetica-Bold' : 'Helvetica');
    text(doc, value, vx, y, { width: vw, align });
    y += h + 6;
  };

  if (!letterhead) {
    line(p.company.name, 13, true, 2);
    for (const l of masthead(p.company)) line(l, 9, false, 2);
    y += 14;
  }
  line(pick(lang, 'voucher'), 16, true, 6, { align: 'center' });
  if (p.status === 'brouillon') line(pick(lang, 'draft'), 13, true, 6, { align: 'center' });
  if (p.status === 'annule') line(pick(lang, 'cancelled'), 13, true, 6, { align: 'center' });
  y += 8;
  if (p.number) pair(pick(lang, 'number'), p.number, true);
  pair(pick(lang, 'date'), frDay(p.paidOn));
  y += 6;
  line(pick(lang, 'payee'), 11, true, 6);
  pair(pick(lang, 'name'), p.payee.fullName);
  pair(pick(lang, 'cin'), p.payee.cin);
  pair(pick(lang, 'address'), p.payee.address);
  if (p.payee.ribLast4) pair(pick(lang, 'rib'), `**** ${p.payee.ribLast4}`);
  y += 6;
  pair(pick(lang, 'service'), p.description);
  y += 6;
  doc.moveTo(M, y).lineTo(M + W, y).stroke('#999999');
  y += 10;
  pair(pick(lang, 'gross'), dh(p.grossCentimes));
  pair(`${pick(lang, 'withholding')} (${pct(p.rateBp)})`, dh(p.withholdingCentimes));
  pair(pick(lang, 'net'), dh(p.netCentimes), true);
  doc.moveTo(M, y).lineTo(M + W, y).stroke('#999999');
  y += 10;
  pair(pick(lang, 'method'), pick(lang, p.method));
  // The French words come from the database (app.amount_in_words); the Arabic list is not reviewed yet (impacts doc B7).
  if (lang === 'fr') line(`Arrêté le présent reçu à la somme nette de ${p.netWordsFr}.`, 10, false, 8);
  if (p.status === 'annule' && p.cancelReason) pair(pick(lang, 'reason'), p.cancelReason);
  y += 6;
  // From 2027 the rate comes from the transitional art. 247-XXXXVIII, on top of art. 73-II-G-1°.
  line(pick(lang, 'law').replace('{article}', p.paidOn >= '2027-01-01' ? '73-II-G-1° et 247-XXXXVIII' : '73-II-G-1°'), 8, false, 18);
  // Two signature boxes (on a letterhead: never over its footer).
  if (letterhead && y + 80 > doc.page.height - doc.page.margins.bottom) {
    doc.addPage();
    y = doc.page.margins.top;
  }
  const bw = (W - 20) / 2;
  const boxes = rtl ? [pick(lang, 'payer'), pick(lang, 'received')].reverse() : [pick(lang, 'payer'), pick(lang, 'received')];
  boxes.forEach((label, i) => {
    const x = M + i * (bw + 20);
    doc.moveTo(x, y).lineTo(x + bw, y).lineTo(x + bw, y + 80).lineTo(x, y + 80).lineTo(x, y).stroke('#999999');
    doc.font('Helvetica').fontSize(9);
    text(doc, label, x + 6, y + 6, { width: bw - 12, align });
  });
  doc.end();
  return bytes;
}

const yearColumns = [
  column('fullName', T.name[0], T.name[1]),
  column('cin', T.cin[0], T.cin[1], 'code'),
  column('address', T.address[0], T.address[1]),
  column('payments', T.payments[0], T.payments[1], 'int'),
  column('grossCentimes', T.gross[0], T.gross[1], 'money'),
  column('withholdingCentimes', T.withholding[0], T.withholding[1], 'money'),
  column('netCentimes', T.net[0], T.net[1], 'money'),
];

/** Totals of the year (integer centimes). */
export function yearTotals(rows: YearRow[]) {
  return rows.reduce(
    (t, r) => ({ payments: t.payments + r.payments, grossCentimes: t.grossCentimes + r.grossCentimes,
      withholdingCentimes: t.withholdingCentimes + r.withholdingCentimes, netCentimes: t.netCentimes + r.netCentimes }),
    { payments: 0, grossCentimes: 0, withholdingCentimes: 0, netCentimes: 0 },
  );
}

/** The yearly list as CSV (";" separated, BOM, formula-safe cells as every export), a total row last. */
export async function yearCsv(rows: YearRow[], lang: Lang): Promise<string> {
  const total = { fullName: pick(lang, 'total'), cin: '', address: '', ...yearTotals(rows) };
  let out = '';
  for await (const part of csv({ columns: yearColumns, rows: [...rows, total] }, lang)) out += part;
  return out;
}

/** The yearly list as a PDF (A4 landscape), a total row last, the note that it is a working document. */
export function yearPdf(year: number, company: Company, rows: YearRow[], lang: Lang, creationDate: Date): Promise<Buffer> {
  const rtl = lang === 'ar';
  const align = rtl ? 'right' : 'left';
  const doc = new PDFDocument({
    size: [841.89, 595.28], margin: 0, bufferPages: true, compress: false,
    info: { Title: `${pick('fr', 'yearTitle')} ${year}`, Producer: 'Mosaid', Creator: 'Mosaid', CreationDate: creationDate },
  });
  const bytes = collect(doc);
  const M = 32;
  const W = doc.page.width - 2 * M;
  const bottom = doc.page.height - 44;
  const cols = rtl ? [...yearColumns].reverse() : yearColumns;
  const weights = cols.map((c) => (c.id === 'address' ? 3 : c.id === 'fullName' ? 2.2 : c.id === 'payments' ? 0.8 : 1.3));
  const sum = weights.reduce((a, b) => a + b, 0);
  const widths = weights.map((w) => (w * W) / sum);
  let y = M;
  const line = (s: string, size: number, bold = false) => {
    doc.font(bold ? 'Helvetica-Bold' : 'Helvetica').fontSize(size);
    const h = heightOf(doc, s, { width: W, align });
    text(doc, s, M, y, { width: W, align });
    y += h + 3;
  };
  const cell = (c: (typeof yearColumns)[number], row: Record<string, unknown>) => {
    const v = row[c.id];
    if (c.type === 'money') return money(Number(v));
    return v === null || v === undefined ? '' : String(v);
  };
  const drawRow = (values: string[], bold: boolean) => {
    doc.font(bold ? 'Helvetica-Bold' : 'Helvetica').fontSize(8);
    const h = Math.max(12, ...values.map((v, i) => heightOf(doc, v, { width: widths[i]! - 6 }))) + 6;
    if (y + h > bottom) {
      doc.addPage();
      header();
      doc.font(bold ? 'Helvetica-Bold' : 'Helvetica').fontSize(8);
    }
    let x = M;
    values.forEach((v, i) => {
      text(doc, v, x + 3, y + 3, { width: widths[i]! - 6, align: cols[i]!.type === 'money' || cols[i]!.type === 'int' ? 'right' : align });
      x += widths[i]!;
    });
    y += h;
    doc.moveTo(M, y).lineTo(M + W, y).stroke('#dddddd');
  };
  function header() {
    y = M;
    line(company.name, 12, true);
    for (const l of masthead(company)) line(l, 8);
    line(pick(lang, 'yearTitle'), 14, true);
    line(`${pick(lang, 'year')} ${year}`, 10);
    y += 4;
    drawRow(cols.map((c) => c[lang]), true);
  }
  header();
  for (const r of rows) drawRow(cols.map((c) => cell(c, r)), false);
  drawRow(cols.map((c) => cell(c, { fullName: pick(lang, 'total'), cin: '', address: '', ...yearTotals(rows) })), true);
  y += 8;
  if (y + 24 > bottom) { doc.addPage(); header(); }
  line(pick(lang, 'yearNote'), 8);
  const { count } = doc.bufferedPageRange();
  for (let n = 0; n < count; n++) {
    doc.switchToPage(n);
    doc.font('Helvetica').fontSize(8);
    text(doc, `${pick(lang, 'page')} ${n + 1} / ${count}`, M, bottom + 12, { width: W, align: rtl ? 'left' : 'right' });
  }
  doc.end();
  return bytes;
}
