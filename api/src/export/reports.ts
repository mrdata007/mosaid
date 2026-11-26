import type { OpOutput, customersStatement, vatSummary } from '@erp/contract';
import type { BatchTx } from '../executor.js';
import { column as c, type Column, type ExportRow, type Lang } from './columns.js';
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
export function vatRows(data: OpOutput<typeof vatSummary>, lang: Lang): ExportRow[] {
  return [
    ...data.lines.map((r) => ({ ...r, label: pick(lang, linesLabel) })),
    ...data.settled.map((r) => ({ ...r, label: pick(lang, settledLabel) })),
  ];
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
    const rows = vatRows(v, lang);
    const footerRows = [];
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
        ...v.lines,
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
