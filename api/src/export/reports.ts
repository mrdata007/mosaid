import {
  REPORT_GROUP_WORDS,
  ReportSpec,
  moroccoFormat,
  reportFigures,
  reportHasPeriod,
  reportRead,
  reportTitle,
  type OpOutput,
  type customersStatement,
  type meCompany,
  type vatSummary,
} from '@erp/contract';
import { ApiError } from '../errors.js';
import type { BatchTx } from '../executor.js';
import { column as c, dirhams, localDate, type Column, type ExportRow, type Lang } from './columns.js';
import { choice } from './lists/labels.js';
import { read } from './read.js';

export const reportOps = {
  aged_customers: 'receivables.aging',
  aged_suppliers: 'payables.aging',
  customer_statement: 'customers.statement',
  tax_report: 'vat.summary',
} as const;
export type ReportName = keyof typeof reportOps;
export const titles = {
  aged_customers: ['Balance âgée clients', 'أعمار ديون الزبناء'],
  aged_suppliers: ['Balance âgée fournisseurs', 'أعمار ديون الموردين'],
  customer_statement: ['Relevé client', 'كشف حساب الزبون'],
  tax_report: ['Rapport de taxes', 'تقرير الضرائب'],
} as const;
export interface Report {
  title: string;
  period: string;
  columns: Column[];
  rows: ExportRow[];
  /** Summary rows supplied by the op or added from integer-centime columns. */
  footerRows: ExportRow[];
  /** Plain-language notes shown in the PDF and appended as lines in xlsx (e.g. D4 opening-balance payments). */
  notes?: string[];
}
export const disclaimer = { fr: 'Document de travail, pas une déclaration', ar: 'وثيقة عمل، وليست إقراراً ضريبياً' };
export const pick = (lang: Lang, pair: readonly [string, string]) => pair[lang === 'fr' ? 0 : 1];

const aging = [
  c('totalOpenCentimes', 'Total dû', 'إجمالي المستحق', 'money'),
  c('notDueCentimes', 'Non échu', 'غير مستحق', 'money'),
  c('d1To30Centimes', '1–30 j', '1–30 يوماً', 'money'),
  c('d31To60Centimes', '31–60 j', '31–60 يوماً', 'money'),
  c('d61To90Centimes', '61–90 j', '61–90 يوماً', 'money'),
  c('d90PlusCentimes', 'Plus de 90 j', 'أكثر من 90 يوماً', 'money'),
  c('pendingInstrumentsCentimes', 'Effets en cours', 'أوراق قيد التحصيل', 'money'),
  c('unallocatedCentimes', 'Non affecté', 'غير مخصص', 'money'),
  c('creditCentimes', 'Crédit', 'دائن', 'money'),
];
const total = (rows: ExportRow[], key: string) =>
  rows.reduce((n, row) => n + BigInt(String(row[key] ?? 0)), 0n).toString();
const labelColumn = c('label', 'Rubrique', 'البند');
const vatColumns = [
  labelColumn,
  choice('side', 'Sens', 'الاتجاه', 'side'),
  choice('source', 'Source', 'المصدر', 'vatSource'),
  c('rate', 'Taux (%)', 'النسبة (%)', 'qty', (r) => (r.vatRateBp == null ? null : Number(r.vatRateBp) / 100)),
  c('baseHtCentimes', 'Base HT', 'الأساس دون الضريبة', 'money'),
  c('vatCentimes', 'TVA', 'الضريبة', 'money'),
];
const linesLabel = ['TVA sur pièces', 'الضريبة حسب الوثائق'] as const;
const settledLabel = ['TVA sur règlements', 'الضريبة حسب الأداءات'] as const;
/**
 * The VAT rows of the tax report and the accountant workbook. 0727: a company on the 'ttc' cost basis does not
 * recover VAT, so its purchase side is 'deductibleTtc' ("TVA non récupérable (incluse dans les coûts)"), as on the
 * screen; never "TVA déductible".
 */
export function vatRows(data: OpOutput<typeof vatSummary>, lang: Lang, ttc = false): ExportRow[] {
  const side = (s: string) => (ttc && s === 'deductible' ? 'deductibleTtc' : s);
  return [
    ...data.lines.map((r) => ({ ...r, side: side(r.side), label: pick(lang, linesLabel) })),
    ...data.settled.map((r) => ({ ...r, side: side(r.side), label: pick(lang, settledLabel) })),
  ];
}
/** Per-basis, per-side subtotal rows of the tax report (shared by the standalone export and the accountant workbook). */
export function vatFooterRows(rows: ExportRow[], lang: Lang): ExportRow[] {
  const totals = lang === 'ar' ? 'المجموع' : 'Total';
  const footerRows: ExportRow[] = [];
  for (const label of [pick(lang, linesLabel), pick(lang, settledLabel)]) {
    for (const side of new Set(rows.filter((r) => r.label === label).map((r) => r.side))) {
      const group = rows.filter((r) => r.label === label && r.side === side);
      footerRows.push({
        label: totals + ' ' + label,
        side,
        baseHtCentimes: label === pick(lang, linesLabel) ? total(group, 'baseHtCentimes') : null,
        vatCentimes: total(group, 'vatCentimes'),
      });
    }
  }
  return footerRows;
}
function formatDh(centimes: number): string {
  const raw = dirhams(centimes);
  const neg = raw.startsWith('-');
  const [whole, frac] = (neg ? raw.slice(1) : raw).split('.');
  const grouped = whole!.replace(/\B(?=(\d{3})+(?!\d))/g, ' ');
  return `${neg ? '-' : ''}${grouped},${frac} DH`;
}
/** D4: plain-language notes for cash-basis payments on imported pre-Mosaid opening invoices / supplier bills (0 VAT). */
export function openingVatNotes(
  openingSettled: OpOutput<typeof vatSummary>['openingSettled'],
  lang: Lang,
  isRange = false,
): string[] {
  const notes: string[] = [];
  const whenFr = isRange ? 'sur la période' : 'ce mois';
  const whenAr = isRange ? 'خلال الفترة' : 'هذا الشهر';
  for (const o of openingSettled ?? []) {
    if (o.totalCentimes <= 0) continue;
    const amount = formatDh(o.totalCentimes);
    if (o.side === 'collected') {
      notes.push(
        lang === 'ar'
          ? `تم تحصيل ${amount} ${whenAr} عن فواتير ما قبل Mosaid: لا تُحتسب ضريبتها على القيمة المضافة هنا. يُرجى مراجعة محاسبكم.`
          : `${amount} encaissés ${whenFr} sur des factures d'avant Mosaid : leur TVA n'est pas calculée ici. Voyez avec votre comptable.`,
      );
    } else {
      notes.push(
        lang === 'ar'
          ? `تم أداء ${amount} ${whenAr} عن فواتير مورّدين ما قبل Mosaid: لا تُحتسب ضريبتها على القيمة المضافة هنا. يُرجى مراجعة محاسبكم.`
          : `${amount} réglés ${whenFr} sur des factures fournisseurs d'avant Mosaid : leur TVA n'est pas calculée ici. Voyez avec votre comptable.`,
      );
    }
  }
  return notes;
}
type StatementLine = OpOutput<typeof customersStatement>['lines'][number];
const rasWords = {
  ras: ['Retenue à la source', 'الحجز في المنبع'],
  ras_reversed: ['Retenue à la source annulée', 'إلغاء الحجز في المنبع'],
} as const;
const certificate = ['certificat', 'الشهادة'] as const;
const depositWords = ["Facture d'acompte", 'فاتورة دفعة مسبقة'] as const;
const certificatePending = ['certificat à recevoir', 'الشهادة في انتظار التوصل بها'] as const;
/**
 * One Relevé client line as an export row. A RAS line (0900, #95) is labelled with its certificate reference,
 * or "Retenue à la source (certificat à recevoir)" when the certificate is not in yet; the screen says the same.
 */
export function statementRow(line: StatementLine, lang: Lang): ExportRow {
  // 1571: a facture d'acompte is named so (the screen says the same)
  if (line.kind === 'invoice' && line.isDeposit === true) return { ...line, label: pick(lang, depositWords) };
  if (line.kind !== 'ras' && line.kind !== 'ras_reversed') return line;
  const ref = line.number ? `${pick(lang, certificate)} ${line.number}` : pick(lang, certificatePending);
  return { ...line, label: `${pick(lang, rasWords[line.kind])} (${ref})` };
}
/** The company's cost basis is 'ttc' (me.company, any member). */
export async function costBasisTtc(tx: BatchTx): Promise<boolean> {
  return (await read<OpOutput<typeof meCompany>>(tx, 'me.company', {})).costBasis === 'ttc';
}
/** "2026-10" -> "octobre 2026" / "أكتوبر 2026", as on the screen. */
function monthName(key: string, lang: Lang): string {
  return moroccoFormat(lang === 'ar' ? 'ar-MA' : 'fr-MA', { month: 'long', year: 'numeric' })(new Date(`${key}-15T12:00:00Z`));
}
const day = (iso: string) => localDate(iso);
/** The assistant's report (contract/src/ops/sentence-reports.ts): the same read and the same rows as its card. */
export async function sentenceReport(tx: BatchTx, params: ExportRow, lang: Lang, today: string): Promise<Report> {
  const parsed = ReportSpec.safeParse(params);
  if (!parsed.success) throw new ApiError(400, 'invalid_input');
  const spec = parsed.data;
  const { op, input } = reportRead(spec);
  const f = reportFigures(spec, await read(tx, op.name, input));
  const dated = reportHasPeriod(spec.subject);
  const group = REPORT_GROUP_WORDS[spec.by];
  const none = pick(lang, ['Non précisé', 'غير محدد']);
  const words = { from: ['Du', 'من'], to: ['au', 'إلى'], since: ['Depuis le', 'منذ'], until: ["Jusqu'au", 'إلى غاية'], always: ['Depuis le début', 'منذ البداية'], on: ['Au', 'في'] } as const;
  const w = (k: keyof typeof words) => pick(lang, words[k]);
  const period = !dated ? `${w('on')} ${day(today)}`
    : spec.from && spec.to ? `${w('from')} ${day(spec.from)} ${w('to')} ${day(spec.to)}`
    : spec.from ? `${w('since')} ${day(spec.from)}` : spec.to ? `${w('until')} ${day(spec.to)}` : w('always');
  return {
    title: reportTitle(spec, lang),
    period: spec.name ? `${period} · ${spec.name}` : period,
    columns: [
      c('label', group.fr, group.ar),
      ...(dated ? [c('count', 'Nombre', 'العدد', 'int')] : []),
      dated ? c('first', 'Total HT', 'المجموع دون الضريبة', 'money') : c('first', 'Dont en retard', 'منها المتأخر', 'money'),
      dated ? c('total', 'Total TTC', 'المجموع مع الضريبة', 'money') : c('total', 'Total dû', 'إجمالي المستحق', 'money'),
    ],
    rows: f.rows.map((r) => ({ ...r, label: r.key === null ? none : spec.by === 'month' ? monthName(r.key, lang) : r.label })),
    footerRows: [{ label: lang === 'ar' ? 'المجموع' : 'Total', ...f.sum }],
    notes: f.truncated ? [pick(lang, ['Liste coupée aux 2 000 premières lignes ; le total compte tout.', 'اللائحة محدودة في 2000 سطر؛ المجموع يشمل كل شيء.'])] : [],
  };
}
export async function reportData(
  tx: BatchTx,
  name: ReportName,
  params: ExportRow,
  lang: Lang,
  today: string,
): Promise<Report> {
  const title = pick(lang, titles[name]);
  const totals = lang === 'ar' ? 'المجموع' : 'Total';
  if (name === 'tax_report') {
    const v = await read<OpOutput<typeof vatSummary>>(tx, reportOps[name], params);
    // Accrual and settled VAT describe different bases. Each side has its own subtotal.
    const rows = vatRows(v, lang, await costBasisTtc(tx));
    const footerRows = vatFooterRows(rows, lang);
    const notes = openingVatNotes(v.openingSettled, lang, params.year == null);
    return {
      title,
      // { year, month } -> 2026-11; an inclusive { from, to } (0601) -> 2026-11-05 – 2026-11-10
      period:
        params.year != null
          ? [params.year, String(params.month).padStart(2, '0')].join('-')
          : String(params.from) + ' – ' + String(params.to),
      columns: vatColumns,
      rows,
      footerRows,
      notes,
    };
  }
  if (name === 'customer_statement') {
    const v = await read<OpOutput<typeof customersStatement>>(tx, reportOps[name], params);
    const columns = [
      c('date', 'Date', 'التاريخ', 'date'),
      choice('kind', 'Pièce', 'الوثيقة', 'statement', (r) => r.label || r.kind),
      c('number', 'Numéro', 'الرقم', 'code'),
      choice('method', 'Mode', 'الطريقة', 'method'),
      c('instrumentNumber', 'Instrument', 'رقم السند', 'code'),
      c('dueDate', 'Échéance', 'تاريخ الاستحقاق', 'date'),
      c('debitCentimes', 'Débit', 'مدين', 'money'),
      c('creditCentimes', 'Crédit', 'دائن', 'money'),
      c('balanceCentimes', 'Solde', 'الرصيد', 'money'),
    ];
    return {
      title: title + ' — ' + v.customerName,
      period: v.from + ' – ' + v.to,
      columns,
      rows: [
        { date: v.from, label: pick(lang, ['Solde initial', 'الرصيد الافتتاحي']), balanceCentimes: v.openingCentimes },
        ...v.lines.map((line) => statementRow(line, lang)),
      ],
      footerRows: [
        {
          date: v.to,
          label: pick(lang, ['Solde final', 'الرصيد الختامي']),
          balanceCentimes: v.closingCentimes,
          debitCentimes: total(v.lines, 'debitCentimes'),
          creditCentimes: total(v.lines, 'creditCentimes'),
        },
      ],
    };
  }
  const rows = await read<ExportRow[]>(tx, reportOps[name], params);
  const partner =
    name === 'aged_customers' ? c('partnerName', 'Client', 'الزبون') : c('partnerName', 'Fournisseur', 'المورد');
  return {
    title,
    period: String(params.asOf ?? today),
    columns: [partner, ...aging],
    rows,
    footerRows: [{ partnerName: totals, ...Object.fromEntries(aging.map((col) => [col.id, total(rows, col.id)])) }],
  };
}
