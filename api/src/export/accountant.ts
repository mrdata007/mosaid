import type { BatchTx } from '../executor.js';
import { REGISTRY } from '../registry/index.js';
import { column as c, localDate, type Column, type ExportRow, type Lang, type Sheet } from './columns.js';
import { lists } from './lists/index.js';
import { choice } from './lists/labels.js';
import type { Stamp } from './pdf.js';
import { counted, pages, read, unavailable } from './read.js';
import { costBasisTtc, openingVatNotes, pick, reportData, titles, vatFooterRows, vatRows } from './reports.js';
import type { customerRefundsList, OpOutput, vatRecoverableExpenses, vatSummary } from '@erp/contract';

export const accountantRights = ['vat.view', 'payments.view', 'supplier_payments.view'] as const;

/**
 * The booked documents of the period, one sheet each (lead ruling 2026-11-26, review of PR #54): only what the
 * books hold, so every sheet reconciles with the tax report sheet (app.vat_summary counts posted customer
 * invoices / credit notes and confirmed supplier invoices / credit notes, by document date). An expense has two
 * VAT figures, each named (1600): the one written on the receipt, and the recoverable one, which the tax report counts:
 * - customer invoices and credit notes: posted (drafts and cancelled left out); openings go to their own sheet;
 * - supplier bills and supplier credit notes: confirmed (proposed, needs_check, rejected, cancelled left out);
 * - payments: recorded, deposited or cleared (bounced and cancelled left out);
 * - customer refunds (1601): one row per movement of money, as the cash and bank journals (see `refunds`).
 * `keep` takes the kind the list's filter cannot isolate: invoices.list 'invoices' also matches openings.
 */
const members: readonly {
  op: string;
  fr: string;
  ar: string;
  date: string;
  filters: readonly string[];
  keep?: (r: ExportRow) => boolean;
}[] = [
  { op: 'invoices.list', fr: 'Factures clients', ar: 'فواتير الزبناء', date: 'invoiceDate', filters: ['posted', 'invoices'], keep: (r) => r.kind === 'invoice' },
  { op: 'invoices.list', fr: 'Avoirs clients', ar: 'إشعارات دائنة للزبناء', date: 'invoiceDate', filters: ['posted', 'credit_notes'] },
  { op: 'payments.list', fr: 'Paiements clients', ar: 'أداءات الزبناء', date: 'paidOn', filters: ['recorded', 'deposited', 'cleared', 'endorsed'] },
  { op: 'bills.list', fr: 'Factures fournisseurs', ar: 'فواتير الموردين', date: 'invoiceDate', filters: ['confirmed', 'invoices'], keep: (r) => r.kind === 'invoice' },
  { op: 'bills.list', fr: 'Avoirs fournisseurs', ar: 'إشعارات دائنة من الموردين', date: 'invoiceDate', filters: ['confirmed', 'credit_notes'] },
  { op: 'supplier_payments.list', fr: 'Paiements fournisseurs', ar: 'أداءات الموردين', date: 'paidOn', filters: ['recorded', 'deposited', 'cleared', 'endorsed'] },
];

/**
 * The rows of one list dated in [from, to], newest first. The list is read with its 'date' sort, descending:
 * for these four ops that sort key is the row's date (or, for a row without one, its creation day), so the first
 * dated row before `from` ends the read: older history is never paged.
 */
async function* inPeriod(tx: BatchTx, op: string, filters: readonly string[], date: string, from: string, to: string) {
  for await (const r of pages(tx, op, { filters: [...filters], sort: { field: 'date', dir: 'desc' } }, false)) {
    const day = r[date] == null ? null : String(r[date]);
    if (day !== null && day < from) return;
    if (day !== null && day <= to) yield r;
  }
}

/**
 * Confirmed expenses dated in the period (expenses.list from / to, offset pages; proposed, rejected, cancelled left out),
 * each with its recoverable VAT: what the server says (vat.recoverable_expenses), 0 when it does not list the expense.
 */
async function* expenses(tx: BatchTx, from: string, to: string) {
  const recoverable = await read<OpOutput<typeof vatRecoverableExpenses>>(tx, 'vat.recoverable_expenses', { from, to });
  const vatOf = new Map(recoverable.map((r) => [r.expenseId, r.vatCentimes]));
  for (let offset = 0; ; offset += 200) {
    const rows = await read<ExportRow[]>(tx, 'expenses.list', { status: 'confirmed', from, to, offset, limit: 200 });
    for (const r of rows) yield { ...r, recoverableVatCentimes: vatOf.get(String(r.id)) ?? 0 };
    if (rows.length < 200) return;
  }
}

/**
 * Money given back to customers: the refund on its day, and what came back on the day it was cancelled, as a negative
 * amount. So the sheet adds up to the entries of the period, also when a refund is cancelled in a later month.
 */
async function* refunds(tx: BatchTx, from: string, to: string) {
  const inside = (day: string | null) => day !== null && day >= from && day <= to;
  for (let offset = 0; ; offset += 200) {
    const rows = await read<OpOutput<typeof customerRefundsList>>(tx, 'customer_refunds.list', { from, to, offset, limit: 200 });
    for (const r of rows) {
      const row = { ...r, account: r.cashRegisterName ?? r.bankAccountLabel };
      if (inside(r.refundedOn)) yield { ...row, date: r.refundedOn, movement: 'refund', amount: r.amountCentimes };
      if (inside(r.cancelledOn)) yield { ...row, date: r.cancelledOn, movement: 'refund_cancelled', amount: -r.amountCentimes };
    }
    if (rows.length < 200) return;
  }
}

/** Opening customer invoices and opening supplier bills (kind 'opening'), whatever their date: the starting balances. */
async function* openings(tx: BatchTx) {
  for await (const r of pages(tx, 'invoices.list', { filters: ['posted', 'invoices'], sort: { field: 'date', dir: 'asc' } }, false)) {
    if (r.kind !== 'opening') continue;
    yield { side: 'customer', partner: r.customerName, reference: r.openingRef, date: r.invoiceDate, due: r.dueDate, total: r.ttcCentimes, open: r.openCentimes, id: r.id };
  }
  for await (const r of pages(tx, 'bills.list', { filters: ['confirmed'], sort: { field: 'date', dir: 'asc' } }, false)) {
    if (r.kind !== 'opening') continue;
    yield { side: 'supplier', partner: r.supplierName, reference: r.supplierRef, date: r.invoiceDate, due: r.dueDate, total: r.totalCentimes, open: r.openCentimes, id: r.id };
  }
}

async function collectOpenings(tx: BatchTx, lang: Lang): Promise<{ rows: ExportRow[]; footerRows: ExportRow[] }> {
  const rows: ExportRow[] = [];
  for await (const r of openings(tx)) rows.push(r);
  const totals = lang === 'ar' ? 'المجموع' : 'Total';
  const sum = (group: ExportRow[], key: string) =>
    group.reduce((n, row) => n + BigInt(String(row[key] ?? 0)), 0n).toString();
  const footerRows: ExportRow[] = [];
  for (const side of ['customer', 'supplier'] as const) {
    const group = rows.filter((r) => r.side === side);
    if (!group.length) continue;
    footerRows.push({
      side,
      partner: totals,
      total: sum(group, 'total'),
      open: sum(group, 'open'),
    });
  }
  return { rows, footerRows };
}

async function collectPeriodVat(
  tx: BatchTx,
  from: string,
  to: string,
  lang: Lang,
): Promise<{ rows: ExportRow[]; footerRows: ExportRow[] }> {
  const ttc = await costBasisTtc(tx);
  const rows: ExportRow[] = [];
  const noteRows: ExportRow[] = [];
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
    const period = start.slice(0, 7);
    for (const r of vatRows(v, lang, ttc)) rows.push({ ...r, period });
    for (const note of openingVatNotes(v.openingSettled, lang, partial)) noteRows.push({ period, label: note });
  }
  return { rows, footerRows: [...vatFooterRows(rows, lang), ...noteRows] };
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
  function add(
    name: string,
    columns: Column[],
    rows: Iterable<ExportRow> | AsyncIterable<ExportRow>,
    opts?: { subtotals?: boolean; footerRows?: readonly ExportRow[] },
  ) {
    const tracked = async function* () {
      let n = 0;
      for await (const r of counted(rows, count)) {
        n++;
        yield r;
      }
      counts.set(name, n);
      if (opts?.footerRows) yield* opts.footerRows;
    };
    sheets.push({
      name,
      columns: columns.filter((col) => col.needs?.every((right) => rights.has(right)) ?? true),
      rows: tracked(),
      ...(opts?.subtotals === false ? { subtotals: false } : {}),
    });
  }
  for (const { op, fr, ar, date, filters, keep } of members) {
    async function* periodRows() {
      for await (const r of inPeriod(tx, op, filters, date, from, to)) if (!keep || keep(r)) yield r;
    }
    add(pick(lang, [fr, ar]), lists.get(op)!, periodRows());
    if (op === 'payments.list') {
      add(
        pick(lang, ['Remboursements clients', 'المبالغ المردودة للزبناء']),
        [
          c('date', 'Date', 'التاريخ', 'date'),
          c('number', 'Numéro', 'الرقم', 'code'),
          choice('movement', 'Type', 'النوع', 'statement'),
          choice('method', 'Mode de paiement', 'طريقة الأداء', 'method'),
          c('customerName', 'Client', 'الزبون'),
          c('creditNoteNumber', 'Avoir', 'إشعار دائن', 'code'),
          c('account', 'Caisse ou banque', 'الصندوق أو البنك'),
          c('amount', 'Montant', 'المبلغ', 'money'),
          c('id', 'Identifiant', 'المعرف', 'code'),
        ],
        refunds(tx, from, to),
      );
    }
  }
  // D2: customer receivables and supplier payables must never be summed into one SUBTOTAL.
  const openingData = await collectOpenings(tx, lang);
  add(
    pick(lang, ["Soldes d'ouverture", 'الأرصدة الافتتاحية']),
    [
      choice('side', 'Type', 'النوع', 'partnerSide'),
      c('partner', 'Partenaire', 'الشريك'),
      c('reference', 'Référence', 'المرجع', 'code'),
      c('date', 'Date', 'التاريخ', 'date'),
      c('due', 'Échéance', 'تاريخ الاستحقاق', 'date'),
      c('total', 'Montant', 'المبلغ', 'money'),
      c('open', 'Montant dû', 'المبلغ المستحق', 'money'),
      c('id', 'Identifiant', 'المعرف', 'code'),
    ],
    openingData.rows,
    { subtotals: false, footerRows: openingData.footerRows },
  );
  add(
    pick(lang, ['Dépenses', 'المصاريف']),
    [
      c('expenseDate', 'Date', 'التاريخ', 'date'),
      c('number', 'Numéro', 'الرقم', 'code'),
      c('categoryName', 'Catégorie', 'الفئة'),
      c('supplierName', 'Fournisseur', 'المورد'),
      c('totalCentimes', 'Total TTC', 'المجموع مع الضريبة', 'money'),
      c('vatCentimes', 'TVA sur le reçu', 'الضريبة حسب الوصل', 'money'),
      c('recoverableVatCentimes', 'TVA récupérable', 'الضريبة القابلة للاسترجاع', 'money'),
      choice('status', 'Statut', 'الحالة', 'bill'),
    ],
    expenses(tx, from, to),
  );
  // D2 + D4: accrual and cash-basis / collected and deductible VAT must never be summed by SUBTOTAL.
  // Use the same per-side footerRows and opening-balance notes as the standalone tax export.
  const vatData = await collectPeriodVat(tx, from, to, lang);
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
    vatData.rows,
    { subtotals: false, footerRows: vatData.footerRows },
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
        c('ice', 'ICE', 'التعريف الموحد للمقاولة (ICE)', 'code'),
        c('taxId', 'IF', 'التعريف الضريبي (IF)', 'code'),
      ],
      partners(),
    );
  }
  function* readme() {
    yield { key: pick(lang, ['Entreprise', 'المقاولة']), value: stamp.company };
    yield { key: pick(lang, ['Période', 'الفترة']), value: from + ' – ' + to };
    yield { key: pick(lang, ['Généré par', 'أنشأه']), value: stamp.who };
    // Africa/Casablanca, as every date the app shows (dd/mm/yyyy hh:mm:ss)
    yield { key: pick(lang, ['Généré le', 'تاريخ الإنشاء']), value: localDate(stamp.when.toISOString(), true) };
    for (const [key, n] of counts) yield { key, n };
  }
  sheets.push({
    name: pick(lang, ['Lisez-moi', 'اقرأني']),
    columns: [c('key', 'Rubrique', 'البند'), c('value', 'Valeur', 'القيمة'), c('n', 'Lignes', 'عدد السطور', 'int')],
    rows: readme(),
  });
  return sheets;
}
