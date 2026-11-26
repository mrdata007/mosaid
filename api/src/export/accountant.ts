import type { BatchTx } from '../executor.js';
import { REGISTRY } from '../registry/index.js';
import { column as c, type Column, type ExportRow, type Lang, type Sheet } from './columns.js';
import { lists } from './lists/index.js';
import { choice } from './lists/labels.js';
import type { Stamp } from './pdf.js';
import { counted, pages, read, unavailable } from './read.js';
import { pick, reportData, titles, vatRows } from './reports.js';
import type { OpOutput, vatSummary } from '@erp/contract';

export const accountantRights = ['vat.view', 'payments.view', 'supplier_payments.view'] as const;
const members = [
  ['invoices.list', 'Factures clients', 'فواتير الزبناء', 'invoiceDate', 'invoices'],
  ['invoices.list', 'Avoirs clients', 'إشعارات دائنة للزبناء', 'invoiceDate', 'credit_notes'],
  ['payments.list', 'Paiements clients', 'أداءات الزبناء', 'paidOn'],
  ['bills.list', 'Factures fournisseurs', 'فواتير الموردين', 'invoiceDate'],
  ['supplier_payments.list', 'Paiements fournisseurs', 'أداءات الموردين', 'paidOn'],
] as const;

async function* expenses(tx: BatchTx, from: string, to: string) {
  const entry = REGISTRY.get('expenses.list')!;
  // A period-aware version can page past the original 200-row contract. With the
  // original version refuse an ambiguous tail rather than issue incomplete books.
  if (entry.op.input.safeParse({ from, to, offset: 0, limit: 200 }).success) {
    for (let offset = 0; ; offset += 200) {
      const rows = await read<ExportRow[]>(tx, 'expenses.list', { from, to, offset, limit: 200 });
      yield* rows;
      if (rows.length < 200) return;
    }
  }
  const rows = await read<ExportRow[]>(tx, 'expenses.list', { limit: 200 });
  if (rows.length === 200 && (!rows.at(-1)?.expenseDate || String(rows.at(-1)!.expenseDate) >= from)) unavailable();
  yield* rows.filter((r) => r.expenseDate && String(r.expenseDate) >= from && String(r.expenseDate) <= to);
}

async function* periodVat(tx: BatchTx, from: string, to: string, lang: Lang) {
  const cursor = new Date(from + 'T00:00:00Z');
  cursor.setUTCDate(1);
  while (cursor.toISOString().slice(0, 10) <= to) {
    const start = cursor.toISOString().slice(0, 10);
    const year = cursor.getUTCFullYear(),
      month = cursor.getUTCMonth() + 1;
    cursor.setUTCMonth(cursor.getUTCMonth() + 1);
    const end = new Date(cursor.getTime() - 86_400_000).toISOString().slice(0, 10);
    const partial = from > start || to < end;
    const params = partial ? { from: from > start ? from : start, to: to < end ? to : end } : { year, month };
    if (!REGISTRY.get('vat.summary')!.op.input.safeParse(params).success) unavailable();
    const v = await read<OpOutput<typeof vatSummary>>(tx, 'vat.summary', params);
    for (const r of vatRows(v, lang)) yield { ...r, period: start.slice(0, 7) };
  }
}

export async function accountantSheets(
  tx: BatchTx,
  from: string,
  to: string,
  lang: Lang,
  stamp: Stamp,
  rights: Set<string>,
  count: { rows: number },
): Promise<Sheet[]> {
  const sheets: Sheet[] = [],
    counts = new Map<string, number>();
  function add(name: string, columns: Column[], rows: Iterable<ExportRow> | AsyncIterable<ExportRow>) {
    const tracked = async function* () {
      let n = 0;
      for await (const r of counted(rows, count)) {
        n++;
        yield r;
      }
      counts.set(name, n);
    };
    sheets.push({
      name,
      columns: columns.filter((col) => col.needs?.every((right) => rights.has(right)) ?? true),
      rows: tracked(),
    });
  }
  for (const [op, fr, ar, date, filter] of members) {
    async function* periodRows() {
      for await (const r of pages(tx, op, { filters: filter ? [filter] : [] }, false)) {
        if (r[date] != null && String(r[date]) >= from && String(r[date]) <= to) yield r;
      }
    }
    add(pick(lang, [fr, ar]), lists.get(op)!, periodRows());
  }
  add(
    pick(lang, ['Dépenses', 'المصاريف']),
    [
      c('expenseDate', 'Date', 'التاريخ', 'date'),
      c('number', 'Numéro', 'الرقم', 'code'),
      c('categoryName', 'Catégorie', 'الفئة'),
      c('supplierName', 'Fournisseur', 'المورد'),
      c('totalCentimes', 'Total TTC', 'المجموع مع الضريبة', 'money'),
      c('vatCentimes', 'TVA', 'الضريبة', 'money'),
      choice('status', 'Statut', 'الحالة', 'bill'),
    ],
    expenses(tx, from, to),
  );
  add(
    pick(lang, titles.tax_report),
    [
      c('period', 'Mois', 'الشهر', 'code'),
      c('label', 'Rubrique', 'البند'),
      choice('side', 'Sens', 'الاتجاه', 'side'),
      choice('source', 'Source', 'المصدر', 'vatSource'),
      c('rate', 'Taux (%)', 'النسبة (%)', 'qty', (r) => (r.vatRateBp == null ? null : Number(r.vatRateBp) / 100)),
      c('baseHtCentimes', 'Base HT', 'الأساس دون الضريبة', 'money'),
      c('vatCentimes', 'TVA', 'الضريبة', 'money'),
    ],
    periodVat(tx, from, to, lang),
  );
  for (const report of ['aged_customers', 'aged_suppliers'] as const) {
    const data = await reportData(tx, report, { asOf: to }, lang, stamp.today);
    add(data.title, data.columns, data.rows);
  }
  for (const [op, fr, ar] of [
    ['customers.list', 'Clients', 'الزبناء'],
    ['suppliers.list', 'Fournisseurs', 'الموردون'],
  ] as const) {
    async function* partners() {
      for await (const r of pages(tx, op, {}, false)) {
        if (op === 'customers.list') yield r;
        else {
          const card = await read<ExportRow | null>(tx, 'suppliers.get', { supplierId: r.id });
          if (!card) unavailable();
          yield card;
        }
      }
    }
    add(
      pick(lang, [fr, ar]),
      [
        c('name', 'Nom', 'الاسم'),
        c('ice', 'ICE', 'المعرف الموحد للمقاولة', 'code'),
        c('taxId', 'IF', 'المعرف الضريبي', 'code'),
      ],
      partners(),
    );
  }
  function* readme() {
    yield { key: pick(lang, ['Entreprise', 'المقاولة']), value: stamp.company };
    yield { key: pick(lang, ['Période', 'الفترة']), value: from + ' – ' + to };
    yield { key: pick(lang, ['Généré par', 'أنشأه']), value: stamp.who };
    yield { key: pick(lang, ['Généré le', 'تاريخ الإنشاء']), value: stamp.when.toISOString() };
    for (const [key, n] of counts) yield { key, n };
  }
  sheets.push({
    name: pick(lang, ['Lisez-moi', 'اقرأني']),
    columns: [c('key', 'Rubrique', 'البند'), c('value', 'Valeur', 'القيمة'), c('n', 'Lignes', 'عدد السطور', 'int')],
    rows: readme(),
  });
  return sheets;
}
