// Payroll C7: the bulletin de paie, ONE bilingual A4 page (French + Arabic, spec §4.1; research C15 / C16). Every
// figure comes from the payslip as C6 froze it at posting (payslips / payslip_lines, read by app.payroll_payslip_print)
// and every identity mention and the payment date from the row frozen at the first print (payslip_mentions, 0976).
// Nothing is computed here but formatting: centimes -> "1 234,56", dates -> "31/03/2026", the period's first and
// last day. Lines are grouped (salary and hours, primes, benefits in kind, deductions, employer share) by their
// stored rubric code and ledger key, never re-added.
// The 12 mentions of arrêté 346-05 (as listed by the research, C15) and where each is printed:
//   1 employer (name, address, CNSS affiliation n°)   header, "Employeur"
//   2 employee (name, CNSS n°, CIN)                    header, "Salarié"
//   3 job / category                                   header, "Emploi / catégorie"
//   4 hire date                                        header, "Date d'embauche"
//   5 paid period and paid time, overtime hours/rate   "Période", "Heures payées" (hourly) or "Paie : mensuelle",
//                                                      "Heures supplémentaires" (hours, premium, hourly rate)
//   6 paid days                                        "Jours payés"
//   7 primes                                           section "Primes et indemnités" (or "néant")
//   8 benefits in kind                                 section "Avantages en nature" (or "néant")
//   9 gross                                            "Salaire brut"
//  10 each deduction                                   section "Retenues", one row per stored line
//  11 net                                              "Salaire net", "Net à payer"
//  12 payment date (and delivery date)                 "Payé le", "Délivré le"
// Helvetica (WinAnsi) for French and Western digits, IBM Plex Sans Arabic for every Arabic run (arabic.ts). Streams
// are not compressed (the text layer stays readable by the tests). Same input -> same bytes (creation date = the
// first print, frozen): a re-print is the same document.
// Layouts by version (PAYSLIP_RENDERERS): a payslip is always drawn with the layout frozen at its first print
// (mentions.layoutVersion). A new layout is a new entry (v2 ...); an existing entry is never changed.
// [Docs: pdfkit.org/docs (Text, Vector graphics), pdfkit 0.20.2]
import { CANCELLED_MARK, PAYSLIP_PDF_LAYOUT, type PayslipDocument } from '@erp/contract';
import PDFDocument from 'pdfkit';
import { heightOf as arHeight, text as arText } from './arabic.js';
import { CURRENCY_LABEL, money } from './render.js';

/** The layout a first print freezes (contract PAYSLIP_PDF_LAYOUTS). */
export { PAYSLIP_PDF_LAYOUT };

type Line = PayslipDocument['lines'][number];

export const MONTHS_FR = ['janvier', 'février', 'mars', 'avril', 'mai', 'juin', 'juillet', 'août', 'septembre', 'octobre', 'novembre', 'décembre'];
/** Month names as used in Morocco (Bulletin officiel). */
export const MONTHS_AR = ['يناير', 'فبراير', 'مارس', 'أبريل', 'ماي', 'يونيو', 'يوليوز', 'غشت', 'شتنبر', 'أكتوبر', 'نونبر', 'دجنبر'];

const METHOD: Record<string, [string, string]> = {
  virement: ['virement', 'تحويل بنكي'],
  especes: ['espèces', 'نقدا'],
  cheque: ['chèque', 'شيك'],
};

const BASIS: Record<string, [string, string]> = {
  mois: ['mensuelle', 'شهري'],
  jour: ['journalière', 'يومي'],
  heure: ['horaire', 'بالساعة'],
};

/** "2026-03-31" -> "31/03/2026". */
export const frDate = (iso: string): string => iso.slice(0, 10).split('-').reverse().join('/');

/** A timestamp's calendar day in Casablanca, "31/03/2026" (the delivery date of the first print). */
export function casablancaDay(ts: string): string {
  const parts = new Intl.DateTimeFormat('en-GB', { timeZone: 'Africa/Casablanca', day: '2-digit', month: '2-digit', year: 'numeric' }).formatToParts(new Date(ts));
  const get = (t: string) => parts.find((p) => p.type === t)?.value ?? '';
  return `${get('day')}/${get('month')}/${get('year')}`;
}

/** "8.50" -> "8,5"; whole numbers without decimals. */
export function num(n: number): string {
  const s = Number.isInteger(n) ? String(n) : n.toFixed(2).replace(/0+$/, '').replace(/\.$/, '');
  return s.replace('.', ',');
}

/** 448 -> "4,48 %"; an overtime line's rate is its premium: 2500 -> "+25 %". */
export function rateText(l: Pick<Line, 'rateBp' | 'rubric'>): string {
  if (l.rateBp === null) return '';
  const v = num(Math.round(l.rateBp) / 100);
  return `${isOvertime(l) ? '+' : ''}${v} %`;
}

const UNIT: Record<string, string> = { day: 'j', hour: 'h' };
export const qtyText = (l: Pick<Line, 'quantity' | 'unit'>): string =>
  l.quantity === null ? '' : `${num(l.quantity)}${l.unit && UNIT[l.unit] ? ` ${UNIT[l.unit]}` : ''}`;

export const isOvertime = (l: Pick<Line, 'rubric'>): boolean => l.rubric.startsWith('hs_');
/** The net to pay rounded up to the whole dirham ("Arrondies", 1175): a gain AFTER the net, never in the gross. */
export const isNetRounding = (l: Pick<Line, 'rubric'>): boolean => l.rubric === 'arrondi_net';
/** Benefits in kind: rubrics named avantage_* (none in the 2026 seed: a company adds its own). */
export const isBenefitInKind = (l: Pick<Line, 'rubric'>): boolean => l.rubric.startsWith('avantage');
/** Primes and allowances: the seniority bonus, prime_* / indemnite_* rubrics, and every gain posted as a bonus or allowance. */
export const isPrime = (l: Pick<Line, 'rubric' | 'kind' | 'ledgerKey'>): boolean =>
  l.kind === 'gain' && !isBenefitInKind(l) &&
  (l.rubric === 'anciennete' || l.rubric.startsWith('prime') || l.rubric.startsWith('indemnite') ||
    l.ledgerKey === 'payroll_bonuses' || l.ledgerKey === 'payroll_allowances');

/** The CNSS rubrics of a payslip (employee and employer share; the 1010 posting guard and 1173 use the same list). */
const CNSS_RUBRICS: readonly string[] = ['cnss', 'amo', 'cnss_employer', 'allocations_familiales', 'amo_employer', 'tfp'];

/**
 * P1-17 (1173): the payslip, as frozen at posting, carries CNSS: anything but the engine's marker cnss_subject = 0
 * with no CNSS line holding an amount. Only a payslip outside the CNSS (a gérant non assujetti) may lack the
 * employee's CNSS number.
 */
export const payslipCarriesCnss = (d: Pick<PayslipDocument, 'totals' | 'lines'>): boolean =>
  d.totals.cnss_subject !== 0 ||
  d.lines.some((l) => CNSS_RUBRICS.includes(l.rubric) && (l.deductionCentimes !== 0 || l.employerCentimes !== 0));

/** The mandatory mentions a document lacks (the renderer never prints a half-empty payslip). */
export function payslipGaps(d: PayslipDocument): string[] {
  const m = d.mentions;
  const out: string[] = [];
  const blank = (s: string | null | undefined) => !s || s.trim() === '';
  if (blank(m.employerAddress)) out.push('employer_address');
  if (blank(m.employerCnss)) out.push('employer_cnss');
  // P1-17: no CNSS number (NULL) only for a payslip outside the CNSS; an empty one is always missing.
  if (m.employeeCnss === null ? payslipCarriesCnss(d) : blank(m.employeeCnss)) out.push('employee_cnss');
  if (blank(m.employeeJob)) out.push('employee_job');
  if (blank(m.employeeHiredOn)) out.push('employee_hired_on');
  if (blank(m.paidOn)) out.push('paid_on');
  return out;
}

export class PayslipIncomplete extends Error {
  constructor(readonly missing: string[]) {
    super('payslip_incomplete');
  }
}

/** "Bulletin de paie - BP-2026-0001.pdf". */
export const payslipFileName = (d: Pick<PayslipDocument, 'number'>): string => `Bulletin de paie - ${d.number}.pdf`.replace(/[\\/:*?"<>|]/g, '-');

const lastDay = (year: number, month: number): string => {
  const days = new Date(Date.UTC(year, month, 0)).getUTCDate();
  return `${String(days).padStart(2, '0')}/${String(month).padStart(2, '0')}/${year}`;
};

const NIL_FR = 'néant';
const NIL_AR = 'لا شيء';

export type PayslipRenderer = (d: PayslipDocument) => Promise<Buffer>;

/** A layout version the server does not have (a payslip frozen by a newer server, or a bad row). */
export class PayslipLayoutUnknown extends Error {
  constructor(readonly version: string) {
    super('payslip_layout_unknown');
  }
}

/**
 * Draws a payslip with the layout of its first print. `renderers` is every layout by version (tests pass a stub v2);
 * never a half-empty payslip: a missing mandatory mention is refused first.
 */
export function renderPayslip(d: PayslipDocument, renderers: Readonly<Record<string, PayslipRenderer>> = PAYSLIP_RENDERERS): Promise<Buffer> {
  const gaps = payslipGaps(d);
  if (gaps.length > 0) return Promise.reject(new PayslipIncomplete(gaps));
  const draw = Object.prototype.hasOwnProperty.call(renderers, d.mentions.layoutVersion) ? renderers[d.mentions.layoutVersion] : undefined;
  if (!draw) return Promise.reject(new PayslipLayoutUnknown(d.mentions.layoutVersion));
  return draw(d);
}

/** Keep the original v1 output reproducible for archives. */
function renderPayslipV1(d: PayslipDocument): Promise<Buffer> {
  return drawPayslip(d);
}

type Settlement = NonNullable<PayslipDocument['settlement']>;

function renderPayslipV2(d: PayslipDocument): Promise<Buffer> {
  if (!d.settlement) return Promise.reject(new Error('missing_wage_settlement'));
  return drawPayslip(d, d.settlement);
}

/** A current statement of an old v1 slip keeps the original first-print data intact.
 * Its historical date never constitutes proof of payment. */
export function renderPayslipStatement(d: PayslipDocument): Promise<Buffer> {
  if (d.mentions.layoutVersion !== 'v1') return renderPayslip(d);
  const gaps = payslipGaps(d);
  if (gaps.length) return Promise.reject(new PayslipIncomplete(gaps));
  return renderPayslipV2(d);
}

function drawPayslip(d: PayslipDocument, settlement?: Settlement): Promise<Buffer> {
  const m = d.mentions;
  const cancelled = d.status === 'annule';
  return new Promise((resolve, reject) => {
    const doc = new PDFDocument({
      size: 'A4',
      margin: 30,
      compress: false,
      info: { Title: `Bulletin de paie ${d.number}`, Producer: 'Mosaid', Creator: 'Mosaid', CreationDate: new Date(m.printedAt) },
    });
    const chunks: Buffer[] = [];
    doc.on('data', (c) => chunks.push(c));
    doc.on('end', () => resolve(Buffer.concat(chunks)));
    doc.on('error', reject);

    const W = doc.page.width;
    const L = 30;
    const R = W - 30;
    const full = R - L;
    const rule = (y: number, color = '#999999') => doc.moveTo(L, y).lineTo(R, y).stroke(color);
    /** A French text at the left and its Arabic beside it at the right of the same box. */
    const pair = (fr: string, ar: string, x: number, y: number, width: number, bold = false) => {
      doc.font(bold ? 'Helvetica-Bold' : 'Helvetica');
      if (ar === '') {
        arText(doc, fr, x, y, { width, lineBreak: false });
        return;
      }
      arText(doc, fr, x, y, { width: width * 0.58, lineBreak: false });
      arText(doc, ar, x + width * 0.58, y, { width: width * 0.42, align: 'right', lineBreak: false });
    };

    // ---- title ---------------------------------------------------------------------------------------------------
    let y = 30;
    doc.font('Helvetica-Bold').fontSize(15);
    pair('BULLETIN DE PAIE', 'ورقة الأداء', L, y, full, true);
    y += 20;
    doc.fontSize(9);
    const period = `${MONTHS_FR[d.month - 1]} ${d.year}`;
    pair(`N° ${d.number} — Période : ${period} (du 01/${String(d.month).padStart(2, '0')}/${d.year} au ${lastDay(d.year, d.month)})`,
      `فترة الأداء : ${MONTHS_AR[d.month - 1]} ${d.year}`, L, y, full);
    y += 16;
    rule(y);
    y += 6;

    // ---- employer | employee -------------------------------------------------------------------------------------
    const half = (full - 12) / 2;
    const xE = L;
    const xS = L + half + 12;
    doc.fontSize(8.5);
    pair('Employeur', 'المشغل', xE, y, half, true);
    pair('Salarié', 'الأجير', xS, y, half, true);
    y += 13;
    const employer: [string, string][] = [
      [m.employerName, ''],
      [m.employerAddress, ''],
      [`N° d'affiliation CNSS : ${m.employerCnss}`, ''],
      // The official Arabic label is long: it gets its own line, so it never runs under the French text.
      ['', 'رقم الانخراط بالصندوق الوطني للضمان الاجتماعي (CNSS)'],
    ];
    if (m.employerIce) employer.push([`ICE : ${m.employerIce}`, 'التعريف الموحد للمقاولة (ICE)']);
    if (m.employerTaxId) employer.push([`IF : ${m.employerTaxId}`, 'التعريف الضريبي (IF)']);
    const method = d.payMethod ? METHOD[d.payMethod] : null;
    const employee: [string, string][] = [
      [m.employeeName, ''],
      // P1-17: NULL = a payslip outside the CNSS (checked by payslipGaps): said in both languages, never left blank.
      m.employeeCnss === null
        ? ['N° CNSS : non assujetti (gérant)', 'غير خاضع للضمان الاجتماعي (مسير)']
        : [`N° CNSS : ${m.employeeCnss}`, ''],
    ];
    if (m.employeeCnss !== null) employee.push(['', 'رقم التسجيل في الصندوق الوطني للضمان الاجتماعي']);
    if (m.employeeCin) employee.push([`CIN : ${m.employeeCin}`, 'رقم البطاقة الوطنية']);
    employee.push(
      [`Emploi / catégorie : ${m.employeeJob}`, 'الشغل / الفئة المهنية'],
      [`Date d'embauche : ${frDate(m.employeeHiredOn)}`, 'تاريخ التشغيل'],
      [`Personnes à charge : ${d.dependents}`, 'الأشخاص المتكفل بهم'],
    );
    const headerPair = (fr: string, ar: string, x: number, yPos: number, width: number, bold = false): number => {
      doc.font(bold ? 'Helvetica-Bold' : 'Helvetica');
      const frW = ar === '' ? width : width * 0.58;
      if (ar === '') {
        const h = fr ? arHeight(doc, fr, { width: frW }) : 0;
        if (fr) arText(doc, fr, x, yPos, { width: frW });
        return h > 11.5 ? h + 2 : 11.5;
      }
      const h = fr ? arHeight(doc, fr, { width: frW }) : 0;
      if (fr) arText(doc, fr, x, yPos, { width: frW });
      arText(doc, ar, x + width * 0.58, yPos, { width: width * 0.42, align: 'right', lineBreak: false });
      return h > 11.5 ? h + 2 : 11.5;
    };
    const rows = Math.max(employer.length, employee.length);
    for (let i = 0; i < rows; i++) {
      const e = employer[i];
      const s = employee[i];
      const eH = e ? headerPair(e[0], e[1], xE, y, half, i === 0) : 11.5;
      const sH = s ? headerPair(s[0], s[1], xS, y, half, i === 0) : 11.5;
      y += Math.max(11.5, eH, sH);
    }
    y += 3;
    rule(y);
    y += 6;

    // ---- time paid -------------------------------------------------------------------------------------------------
    const hours = d.lines.filter((l) => l.kind === 'gain' && l.unit === 'hour' && !isOvertime(l) && l.quantity !== null);
    const overtime = d.lines.filter(isOvertime);
    pair(`Jours payés : ${num(d.daysDeclared)} j`, 'الأيام المؤدى عنها', L, y, half);
    // Hours are printed when the payslip has an hours line (hourly pay); otherwise the stored way of paying says
    // what the paid time is (a month, or the days above).
    if (hours.length > 0) pair(`Heures payées : ${hours.map((l) => qtyText(l)).join(' + ')}`, 'الساعات المؤدى عنها', xS, y, half);
    else pair(`Paie : ${BASIS[d.payBasis]![0]}`, `نمط الأجر : ${BASIS[d.payBasis]![1]}`, xS, y, half);
    y += 11.5;
    const ot = overtime.length > 0
      ? overtime.map((l) => `${qtyText(l)} à ${rateText(l)}${l.baseCentimes !== null ? ` (taux horaire ${money(l.baseCentimes)} ${CURRENCY_LABEL})` : ''}`).join(' ; ')
      : NIL_FR;
    pair(`Heures supplémentaires : ${ot}`, overtime.length > 0 ? 'الساعات الإضافية' : `الساعات الإضافية : ${NIL_AR}`, L, y, full);
    y += 14;

    // ---- the lines -------------------------------------------------------------------------------------------------
    // Columns: rubric (FR) | rubric (AR) | base | rate | number | gains | deductions
    const cols: [number, number][] = [[L, 128], [L + 128, 112], [L + 240, 62], [L + 302, 48], [L + 350, 44], [L + 394, 70], [L + 464, full - 464]];
    const head: [string, string][] = [['Rubrique', 'البند'], ['', ''], ['Base', 'الأساس'], ['Taux', 'النسبة'], ['Nombre', 'العدد'], ['Gains', 'المستحقات'], ['Retenues', 'الاقتطاعات']];
    doc.font('Helvetica-Bold').fontSize(8);
    head.forEach(([fr, ar], i) => {
      const [x, w] = cols[i]!;
      const align = i < 2 ? (i === 1 ? 'right' : 'left') : 'right';
      if (fr) arText(doc, fr, x, y, { width: w, align, lineBreak: false });
      if (ar) arText(doc, ar, x, y + 9, { width: w, align: i === 0 ? 'left' : 'right', lineBreak: false });
    });
    y += 21;
    rule(y - 2);

    const kinds = d.lines.filter((l) => l.kind !== 'info');
    const rounding = kinds.filter(isNetRounding);
    const salary = kinds.filter((l) => l.kind === 'gain' && !isPrime(l) && !isBenefitInKind(l) && !isNetRounding(l));
    const primes = kinds.filter(isPrime);
    const benefits = kinds.filter((l) => l.kind === 'gain' && isBenefitInKind(l));
    const deductions = kinds.filter((l) => l.kind === 'deduction');
    const refunds = kinds.filter((l) => l.kind === 'refund');
    const employerLines = kinds.filter((l) => l.kind === 'employer');
    // One page always: the row height shrinks when a payslip has many lines (never under 9 pt).
    const count = salary.length + primes.length + benefits.length + deductions.length + refunds.length + rounding.length
      + employerLines.length + 14;
    const step = Math.max(9, Math.min(12, ((settlement ? 720 : 742) - y) / count));
    const total = (key: string): number | null => (typeof d.totals[key] === 'number' ? d.totals[key]! : null);

    const lineRow = (l: Line, amount: 'gain' | 'deduction' | 'employer') => {
      doc.font('Helvetica').fontSize(8);
      arText(doc, l.labelFr, cols[0]![0], y, { width: cols[0]![1], lineBreak: false });
      arText(doc, l.labelAr, cols[1]![0], y, { width: cols[1]![1], align: 'right', lineBreak: false });
      const cells = [
        l.baseCentimes === null ? '' : money(l.baseCentimes),
        rateText(l),
        qtyText(l),
        amount === 'gain' ? money(l.gainCentimes) : amount === 'employer' ? money(l.employerCentimes) : '',
        amount === 'deduction' ? money(l.deductionCentimes) : '',
      ];
      cells.forEach((c, i) => {
        if (c) doc.text(c, cols[i + 2]![0], y, { width: cols[i + 2]![1], align: 'right', lineBreak: false });
      });
      y += step;
    };
    const section = (fr: string, ar: string) => {
      doc.font('Helvetica-Bold').fontSize(8);
      arText(doc, fr, cols[0]![0], y, { width: cols[0]![1] + 120, lineBreak: false });
      arText(doc, ar, cols[1]![0], y, { width: cols[1]![1], align: 'right', lineBreak: false });
      y += step;
    };
    const nil = () => {
      doc.font('Helvetica').fontSize(8);
      arText(doc, NIL_FR, cols[0]![0] + 8, y, { width: cols[0]![1], lineBreak: false });
      arText(doc, NIL_AR, cols[1]![0], y, { width: cols[1]![1], align: 'right', lineBreak: false });
      y += step;
    };
    const totalRow = (fr: string, ar: string, centimes: number | null, col: 5 | 6, size = 8.5) => {
      if (centimes === null) return;
      doc.font('Helvetica-Bold').fontSize(size);
      arText(doc, fr, cols[0]![0], y, { width: cols[0]![1] + 110, lineBreak: false });
      arText(doc, ar, cols[1]![0] + 40, y, { width: cols[1]![1] + 72, align: 'right', lineBreak: false });
      doc.text(`${money(centimes)} ${CURRENCY_LABEL}`, cols[col]![0] - 30, y, { width: cols[col]![1] + 30, align: 'right', lineBreak: false });
      y += step + (size > 9 ? 4 : 1);
    };

    section('Salaire et heures', 'الأجر والساعات');
    for (const l of salary) lineRow(l, 'gain');
    section('Primes et indemnités', 'المنح والتعويضات');
    if (primes.length === 0) nil();
    for (const l of primes) lineRow(l, 'gain');
    section('Avantages en nature', 'الامتيازات العينية');
    if (benefits.length === 0) nil();
    for (const l of benefits) lineRow(l, 'gain');
    rule(y - 2, '#cccccc');
    totalRow('Salaire brut', 'الأجر الإجمالي', total('gross_centimes'), 5);
    section('Retenues', 'الاقتطاعات');
    if (deductions.length === 0) nil();
    for (const l of deductions) lineRow(l, 'deduction');
    rule(y - 2, '#cccccc');
    totalRow('Salaire net imposable', 'الأجر الصافي الخاضع للضريبة', total('net_taxable_centimes'), 5, 8);
    totalRow('Salaire net', 'الأجر الصافي', total('net_centimes'), 5);
    if (refunds.length > 0) {
      section('Remboursements de frais', 'استرجاع المصاريف');
      for (const l of refunds) lineRow(l, 'gain');
    }
    // 1175: "Arrondies", the rounding of the net to pay up to the whole dirham (only when the payslip has one).
    for (const l of rounding) lineRow(l, 'gain');
    rule(y - 2);
    y += 2;
    totalRow('NET À PAYER', 'الصافي الواجب أداؤه', total('net_to_pay_centimes'), 5, 12);
    rule(y - 2);
    y += 4;

    // ---- employer share (for information) -------------------------------------------------------------------------
    section("Charges patronales (pour information)", 'مساهمات المشغل (للإعلام)');
    for (const l of employerLines) lineRow(l, 'employer');
    totalRow('Total charges patronales', 'مجموع مساهمات المشغل', total('employer_total_centimes'), 5, 8);
    y += 4;
    rule(y - 2);

    // ---- payment ---------------------------------------------------------------------------------------------------
    doc.fontSize(9);
    if (!settlement) {
      pair(`Payé le : ${frDate(m.paidOn)}${method ? ` — par ${method[0]}` : ''}`, `تاريخ الأداء${method ? ` — ${method[1]}` : ''}`, L, y, full, true);
    } else {
      const original = m.layoutVersion === 'v1';
      const planned = original ? 'Date indiquée au premier tirage' : 'Paiement prévu le';
      const plannedAr = original ? 'التاريخ المدوّن عند أول طبع' : 'تاريخ الأداء المتوقّع';
      const nextRow = () => {
        if (y < 787) return;
        doc.addPage();
        y = 30;
        pair(d.number, 'بيان أداء الأجور', L, y, full, true);
        y += 14;
      };
      nextRow();
      pair(`${planned} : ${frDate(m.paidOn)}${method ? ` — par ${method[0]}` : ''}`, `${plannedAr}${method ? ` — ${method[1]}` : ''}`, L, y, full, true);
      y += 13;
      nextRow();
      const last = settlement.dates.at(-1);
      const status = {
        unpaid: ['Aucun règlement des salaires enregistré', 'لم يُسجّل أي أداء للأجور'],
        partial: ['Salaires de la période réglés en partie', 'أداء جزئي لأجور الفترة'],
        settled: [`Salaires de la période soldés le ${last ? frDate(last) : ''}`, 'تاريخ تسوية جميع أجور الفترة'],
        nothing_due: ['Aucun salaire à régler pour la période', 'لا توجد أجور مستحقة للفترة'],
        cancelled: ['Paie annulée', 'أجور الفترة ملغاة'],
      } as const;
      const [fr, ar] = status[settlement.state];
      pair(fr, ar, L, y, full, true);
      doc.fontSize(8);
      if (settlement.state === 'partial' || settlement.dates.length > 1) {
        for (let i = 0; i < settlement.dates.length; i += 4) {
          y += 12;
          nextRow();
          const dates = settlement.dates.slice(i, i + 4).map(frDate).join(' · ');
          pair(`Versements de la période : ${dates}`, 'تواريخ أداء أجور الفترة', L, y, full);
        }
      }
      if (settlement.dates.length) {
        y += 12;
        nextRow();
        pair('Ces dates concernent la paie globale, sans preuve de réception individuelle.', 'هذه التواريخ تخص مجموع الأجور ولا تثبت التوصل الفردي.', L, y, full);
      }
      nextRow();
    }
    y += 13;
    doc.fontSize(8);
    pair(`Délivré le : ${casablancaDay(m.printedAt)} — paie ${d.runNumber}`, 'تاريخ التسليم', L, y, full);

    if (cancelled) {
      doc.save();
      doc.rotate(-40, { origin: [W / 2, doc.page.height / 2] });
      doc.font('Helvetica-Bold').fontSize(40).fillColor('#cc0000', 0.25);
      doc.text(CANCELLED_MARK, 0, doc.page.height / 2 - 30, { width: W, align: 'center', lineBreak: false });
      doc.restore();
    }
    doc.end();
  });
}

/** Every payslip layout by version (PAYSLIP_PDF_LAYOUTS in the contract lists the same keys). */
export const PAYSLIP_RENDERERS: Readonly<Record<string, PayslipRenderer>> = Object.freeze({ v1: renderPayslipV1, v2: renderPayslipV2 });
