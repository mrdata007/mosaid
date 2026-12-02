// Gate 1 data proof — read-only comparison CLI for putting Mosaid's figures side-by-side with
// Odoo's export at one cut-off date (docs/launch/mon-atelier-go-live-gate.md, Gate 1).
//
// Usage:
//   npm run import-compare -- --company <uuid> --cutoff YYYY-MM-DD \
//     [--codes CODE1,CODE2,...] [--codes-file <path>] [--user <uuid>] [--format table|markdown|json|tsv]
//
// Strictly READ-ONLY:
//   - Opens a single `BEGIN TRANSACTION READ ONLY` transaction with `SET LOCAL default_transaction_read_only = on`.
//   - Verifies `SHOW transaction_read_only` is `'on'`.
//   - Switches to `SET LOCAL ROLE app_user` with the company's active owner context so PostgreSQL RLS
//     and the production SQL money functions (`app.receivables_aging`, `app.payables_aging`,
//     `app.document_open`) run identically to the app.
//   - Always ends with `ROLLBACK` (never commits, never mutates any row).
import { readFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import type { Db } from '../../../db/src/db.js';
import { openAdminDb, requireEnv } from './pg-db.js';

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

export const COMPARE_FORMATS = ['table', 'markdown', 'json', 'tsv'] as const;
export type CompareOutputFormat = (typeof COMPARE_FORMATS)[number];

export interface ImportCompareArgs {
  companyId: string;
  cutoffDate: string;
  productCodes: readonly string[];
  userId: string | null;
  format: CompareOutputFormat;
}

export interface PartnerCounts {
  active: number;
  inactive: number;
  total: number;
}

export interface AgingTotals {
  openInvoicesCentimes: number;
  unallocatedCentimes: number;
  creditCentimes: number;
  pendingInstrumentsCentimes: number;
  netCentimes: number;
  openCount: number;
}

export interface OpenCustomerInvoiceRow {
  id: string;
  number: string;
  kind: string;
  customerName: string;
  invoiceDate: string;
  dueDate: string | null;
  totalCentimes: number;
  openCentimes: number;
  paymentState: string;
}

export interface OpenSupplierBillRow {
  id: string;
  number: string;
  supplierRef: string | null;
  kind: string;
  supplierName: string;
  invoiceDate: string;
  dueDate: string | null;
  totalCentimes: number;
  openCentimes: number;
  paymentState: string;
}

export interface StockCompareRow {
  requestedCode: string;
  found: boolean;
  itemId: string | null;
  code: string | null;
  name: string | null;
  unitCode: string | null;
  /** Total quantity across all locations as of cut-off date (base unit, 3 decimals). */
  qtyBase: string | null;
  /** Usable quantity excluding damaged locations as of cut-off date (base unit, 3 decimals). */
  usableQtyBase: string | null;
}

export interface InvoiceSequenceWarning {
  code: 'below_opening_reference';
  maxOpeningRef: string;
  maxOpeningNumber: number;
  nextNumber: number;
  suggestedNextNumber: number;
}

export interface InvoiceSequenceInfo {
  year: number;
  lastNumber: number;
  nextNumber: number;
  format: string;
  nextDisplayNumber: string;
  warning: InvoiceSequenceWarning | null;
}

export interface ImportCompareReport {
  readOnly: true;
  companyId: string;
  companyName: string;
  cutoffDate: string;
  customers: PartnerCounts;
  suppliers: PartnerCounts;
  ar: AgingTotals;
  ap: AgingTotals;
  customerOpenInvoices: readonly OpenCustomerInvoiceRow[];
  supplierOpenBills: readonly OpenSupplierBillRow[];
  stock: readonly StockCompareRow[];
  invoiceSequence: InvoiceSequenceInfo;
}

export const IMPORT_COMPARE_USAGE =
  'usage: import-compare --company <uuid> --cutoff YYYY-MM-DD ' +
  '[--codes CODE1,CODE2,...] [--codes-file <path>] [--user <uuid>] [--format table|markdown|json|tsv]';

export function isIsoDate(value: string): boolean {
  if (!DATE_RE.test(value) || value.startsWith('0000')) return false;
  const parsed = new Date(`${value}T00:00:00.000Z`);
  return Number.isFinite(parsed.getTime()) && parsed.toISOString().slice(0, 10) === value;
}

/** Splits comma / semicolon / newline-separated product codes, ignoring blank entries and `#` comment lines. */
export function parseCodesList(raw: string): string[] {
  const out: string[] = [];
  for (const line of raw.split(/\r?\n/)) {
    const trimmedLine = line.trim();
    if (!trimmedLine || trimmedLine.startsWith('#')) continue;
    for (const part of trimmedLine.split(/[,;]/)) {
      const code = part.trim();
      if (code) out.push(code);
    }
  }
  return out;
}

function dedupeOrdered(items: readonly string[]): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const item of items) {
    if (!seen.has(item)) {
      seen.add(item);
      out.push(item);
    }
  }
  return out;
}

/** Parses CLI flags; throws Error('invalid_input') on any unknown/duplicate/malformed flag. */
export function parseImportCompareArgs(
  argv: readonly string[],
  readFile: (path: string) => string = (p) => readFileSync(p, 'utf8'),
): ImportCompareArgs {
  const singleFlags = new Set(['--company', '--cutoff', '--codes-file', '--user', '--format']);
  const repeatableFlags = new Set(['--codes']);
  const values = new Map<string, string>();
  const codeChunks: string[] = [];

  for (let i = 0; i < argv.length; i++) {
    const flag = argv[i] as string;
    const isSingle = singleFlags.has(flag);
    const isRepeat = repeatableFlags.has(flag);
    if (!isSingle && !isRepeat) throw new Error('invalid_input');
    if (isSingle && values.has(flag)) throw new Error('invalid_input');
    const val = argv[i + 1];
    if (val === undefined || val.startsWith('--')) throw new Error('invalid_input');
    i++;
    if (isRepeat) codeChunks.push(val);
    else values.set(flag, val);
  }

  const companyId = values.get('--company');
  const cutoffDate = values.get('--cutoff');
  const userId = values.get('--user') ?? null;
  const formatRaw = values.get('--format') ?? 'table';
  const codesFile = values.get('--codes-file') ?? null;

  if (!companyId || !UUID_RE.test(companyId)) throw new Error('invalid_input');
  if (!cutoffDate || !isIsoDate(cutoffDate)) throw new Error('invalid_input');
  if (userId !== null && !UUID_RE.test(userId)) throw new Error('invalid_input');
  if (!COMPARE_FORMATS.includes(formatRaw as CompareOutputFormat)) throw new Error('invalid_input');

  const rawCodes: string[] = [];
  for (const chunk of codeChunks) rawCodes.push(...parseCodesList(chunk));
  if (codesFile !== null) {
    rawCodes.push(...parseCodesList(readFile(codesFile)));
  }

  return {
    companyId,
    cutoffDate,
    productCodes: dedupeOrdered(rawCodes),
    userId,
    format: formatRaw as CompareOutputFormat,
  };
}

function toInt(v: unknown): number {
  const n = typeof v === 'number' ? v : Number(v ?? 0);
  if (!Number.isSafeInteger(n)) throw new Error(`unsafe_integer: ${String(v)}`);
  return n;
}

/** Formats integer centimes as French-grouped MAD text, e.g. `12 500,00 MAD`. */
export function formatMad(centimes: number): string {
  const neg = centimes < 0;
  const abs = Math.abs(centimes);
  const whole = Math.floor(abs / 100)
    .toString()
    .replace(/\B(?=(\d{3})+(?!\d))/g, ' ');
  const frac = String(abs % 100).padStart(2, '0');
  return `${neg ? '-' : ''}${whole},${frac} MAD`;
}

/** Formats a numeric(14,3) string cleanly, trimming unnecessary trailing decimals (`10.000` -> `10`, `12.500` -> `12.5`). */
export function formatQty(qtyBase: string | null): string {
  if (qtyBase === null) return '-';
  if (!/^-?\d+(?:\.\d+)?$/.test(qtyBase)) return qtyBase;
  if (!qtyBase.includes('.')) return qtyBase;
  return qtyBase.replace(/\.?0+$/, '');
}

/** Pure mirror of SQL `app._display_number` for formatting the previewed next invoice number. */
export function formatInvoiceDisplayNumber(format: string, kind: 'invoice' | 'credit_note', year: number, num: number): string {
  const prefix = kind === 'credit_note' ? 'AV' : 'FA';
  const numStr = String(num);
  return format
    .replaceAll('{kind_prefix}', prefix)
    .replaceAll('{year}', String(year))
    .replace(/\{number:(0+)\}/g, (_m, zeros: string) => numStr.padStart(zeros.length, '0'))
    .replaceAll('{number}', numStr);
}

/**
 * Executes the Gate 1 comparison snapshot strictly inside a READ-ONLY transaction that is ALWAYS rolled back.
 * Never mutates the database.
 */
export async function runImportCompare(db: Db, args: ImportCompareArgs): Promise<ImportCompareReport> {
  await db.exec('BEGIN TRANSACTION READ ONLY');
  try {
    await db.exec('SET LOCAL default_transaction_read_only = on');
    const roCheck = await db.query<{ transaction_read_only: string }>('SHOW transaction_read_only');
    if (roCheck[0]?.transaction_read_only !== 'on') {
      throw new Error('read_only_required');
    }

    const companies = await db.query<{ id: string; name: string; invoice_number_format: string }>(
      `SELECT id::text AS id, name, invoice_number_format FROM public.companies WHERE id = $1`,
      [args.companyId],
    );
    const company = companies[0];
    if (!company) throw new Error('not_found');

    let actorUserId: string;
    if (args.userId) {
      const member = await db.query<{ id: string; is_owner: boolean }>(
        `SELECT m.user_id::text AS id, r.is_owner
           FROM public.memberships m
           JOIN public.company_roles r ON r.company_id = m.company_id AND r.id = m.role_id
          WHERE m.company_id = $1 AND m.user_id = $2 AND m.active AND r.active`,
        [args.companyId, args.userId],
      );
      if (!member[0]) throw new Error('not_member');
      if (!member[0].is_owner) throw new Error('forbidden_role');
      actorUserId = member[0].id;
    } else {
      const owners = await db.query<{ id: string }>(
        `SELECT m.user_id::text AS id
           FROM public.memberships m
           JOIN public.company_roles r ON r.company_id = m.company_id AND r.id = m.role_id
          WHERE m.company_id = $1 AND m.active AND r.active AND r.is_owner
          ORDER BY m.created_at, m.user_id
          LIMIT 1`,
        [args.companyId],
      );
      if (!owners[0]) throw new Error('no_active_owner');
      actorUserId = owners[0].id;
    }

    await db.exec('SET LOCAL ROLE app_user');
    await db.query(
      `SELECT set_config('app.user_id', $1, true), set_config('app.company_id', $2, true), set_config('app.device_id', '', true)`,
      [actorUserId, args.companyId],
    );

    const custRows = await db.query<{ active: number; inactive: number; total: number }>(
      `SELECT count(*) FILTER (WHERE active)::int AS active,
              count(*) FILTER (WHERE NOT active)::int AS inactive,
              count(*)::int AS total
         FROM public.customers
        WHERE company_id = app.current_company_id()`,
    );
    const suppRows = await db.query<{ active: number; inactive: number; total: number }>(
      `SELECT count(*) FILTER (WHERE active)::int AS active,
              count(*) FILTER (WHERE NOT active)::int AS inactive,
              count(*)::int AS total
         FROM public.suppliers
        WHERE company_id = app.current_company_id()`,
    );
    const arAgingRows = await db.query<{ open: string; unalloc: string; credit: string; pending: string }>(
      `SELECT coalesce(sum(total_open_centimes), 0)::bigint::text AS open,
              coalesce(sum(unallocated_centimes), 0)::bigint::text AS unalloc,
              coalesce(sum(customer_credit_centimes), 0)::bigint::text AS credit,
              coalesce(sum(pending_instruments_centimes), 0)::bigint::text AS pending
         FROM app.receivables_aging($1::date)`,
      [args.cutoffDate],
    );
    const apAgingRows = await db.query<{ open: string; unalloc: string; credit: string; pending: string }>(
      `SELECT coalesce(sum(total_open_centimes), 0)::bigint::text AS open,
              coalesce(sum(unallocated_centimes), 0)::bigint::text AS unalloc,
              coalesce(sum(supplier_credit_centimes), 0)::bigint::text AS credit,
              coalesce(sum(pending_instruments_centimes), 0)::bigint::text AS pending
         FROM app.payables_aging($1::date)`,
      [args.cutoffDate],
    );
    const openCustRows = await db.query<{
      id: string;
      number: string;
      kind: string;
      customer_name: string;
      invoice_date: string;
      due_date: string | null;
      total_centimes: string;
      open_centimes: string;
      payment_state: string;
    }>(
      `SELECT i.id::text AS id,
              coalesce(i.display_number, i.opening_ref, '(lump opening)') AS number,
              i.kind::text AS kind,
              c.name AS customer_name,
              to_char(i.invoice_date, 'YYYY-MM-DD') AS invoice_date,
              to_char(i.due_date, 'YYYY-MM-DD') AS due_date,
              o.total_centimes::bigint::text AS total_centimes,
              o.open_centimes::bigint::text AS open_centimes,
              o.state AS payment_state
         FROM app.document_open('in', NULL, $1::date) o
         JOIN public.invoices i ON i.company_id = app.current_company_id() AND i.id = o.document_id
         JOIN public.customers c ON c.company_id = i.company_id AND c.id = i.customer_id
        WHERE o.open_centimes > 0
        ORDER BY i.invoice_date ASC, coalesce(i.display_number, i.opening_ref, '') ASC, i.id ASC`,
      [args.cutoffDate],
    );
    const openSuppRows = await db.query<{
      id: string;
      number: string;
      supplier_ref: string | null;
      kind: string;
      supplier_name: string;
      invoice_date: string;
      due_date: string | null;
      total_centimes: string;
      open_centimes: string;
      payment_state: string;
    }>(
      `SELECT s.id::text AS id,
              coalesce(
                s.opening_ref,
                s.supplier_ref,
                CASE WHEN s.number IS NOT NULL THEN format('FF-%s-%s', s.year, lpad(s.number::text, 4, '0')) ELSE '(lump opening)' END
              ) AS number,
              s.supplier_ref,
              s.kind::text AS kind,
              sup.name AS supplier_name,
              to_char(s.invoice_date, 'YYYY-MM-DD') AS invoice_date,
              to_char(s.due_date, 'YYYY-MM-DD') AS due_date,
              o.total_centimes::bigint::text AS total_centimes,
              o.open_centimes::bigint::text AS open_centimes,
              o.state AS payment_state
         FROM app.document_open('out', NULL, $1::date) o
         JOIN public.supplier_invoices s ON s.company_id = app.current_company_id() AND s.id = o.document_id
         JOIN public.suppliers sup ON sup.company_id = s.company_id AND sup.id = s.supplier_id
        WHERE o.open_centimes > 0
        ORDER BY s.invoice_date ASC, coalesce(s.opening_ref, s.supplier_ref, '') ASC, s.id ASC`,
      [args.cutoffDate],
    );
    const stockRows =
      args.productCodes.length === 0
        ? []
        : await db.query<{
            requested_code: string;
            item_id: string | null;
            item_code: string | null;
            item_name: string | null;
            unit_code: string | null;
            qty_base: string | null;
            usable_qty_base: string | null;
          }>(
            `WITH req AS (
               SELECT u.code AS requested_code, u.ord
                 FROM unnest($2::text[]) WITH ORDINALITY AS u(code, ord)
             ),
             matched AS (
               SELECT r.ord, r.requested_code, i.id AS item_id, i.code AS item_code, i.name AS item_name, u.code AS unit_code
                 FROM req r
                 LEFT JOIN public.items i ON i.company_id = app.current_company_id() AND i.code = r.requested_code
                 LEFT JOIN public.units u ON u.company_id = i.company_id AND u.id = i.base_unit_id
             )
             SELECT m.requested_code,
                    m.item_id::text AS item_id,
                    m.item_code,
                    m.item_name,
                    m.unit_code,
                    CASE WHEN m.item_id IS NULL THEN NULL
                         ELSE coalesce((
                           SELECT sum(sm.qty_base)
                             FROM public.stock_movements sm
                            WHERE sm.company_id = app.current_company_id()
                              AND sm.item_id = m.item_id
                              AND (sm.occurred_at AT TIME ZONE 'Africa/Casablanca')::date <= $1::date
                         ), 0)::numeric(14,3)::text
                    END AS qty_base,
                    CASE WHEN m.item_id IS NULL THEN NULL
                         ELSE coalesce((
                           SELECT sum(sm.qty_base)
                             FROM public.stock_movements sm
                             JOIN public.locations loc ON loc.company_id = sm.company_id AND loc.id = sm.location_id
                            WHERE sm.company_id = app.current_company_id()
                              AND sm.item_id = m.item_id
                              AND loc.kind <> 'damaged'
                              AND (sm.occurred_at AT TIME ZONE 'Africa/Casablanca')::date <= $1::date
                         ), 0)::numeric(14,3)::text
                    END AS usable_qty_base
               FROM matched m
              ORDER BY m.ord ASC`,
            [args.cutoffDate, args.productCodes],
          );
    const counterRows = await db.query<{ last_number: number }>(
      `SELECT dc.last_number
         FROM public.document_counters dc
        WHERE dc.company_id = app.current_company_id()
          AND dc.doc_type = 'sales_invoice'
          AND dc.year = extract(year FROM $1::date)::int`,
      [args.cutoffDate],
    );
    const maxOpeningRows = await db.query<{ seq_num: number; opening_ref: string }>(
      `SELECT x.seq_num, x.opening_ref
         FROM (
           SELECT substring(i.opening_ref FROM '([0-9]+)$')::integer AS seq_num,
                  i.opening_ref
             FROM public.invoices i
            WHERE i.company_id = app.current_company_id()
              AND i.kind = 'opening'
              AND i.status = 'posted'
              AND i.opening_ref IS NOT NULL
              AND extract(year FROM i.invoice_date)::integer = extract(year FROM $1::date)::integer
              AND i.opening_ref ~ '[0-9]+$'
              AND length(substring(i.opening_ref FROM '([0-9]+)$')) <= 9
              AND substring(i.opening_ref FROM '([0-9]+)$')::integer >= 1
         ) x
        ORDER BY x.seq_num DESC, x.opening_ref DESC
        LIMIT 1`,
      [args.cutoffDate],
    );

    const customers: PartnerCounts = {
      active: toInt(custRows[0]?.active),
      inactive: toInt(custRows[0]?.inactive),
      total: toInt(custRows[0]?.total),
    };
    const suppliers: PartnerCounts = {
      active: toInt(suppRows[0]?.active),
      inactive: toInt(suppRows[0]?.inactive),
      total: toInt(suppRows[0]?.total),
    };

    const arOpen = toInt(arAgingRows[0]?.open);
    const arUnalloc = toInt(arAgingRows[0]?.unalloc);
    const arCredit = toInt(arAgingRows[0]?.credit);
    const arPending = toInt(arAgingRows[0]?.pending);

    const apOpen = toInt(apAgingRows[0]?.open);
    const apUnalloc = toInt(apAgingRows[0]?.unalloc);
    const apCredit = toInt(apAgingRows[0]?.credit);
    const apPending = toInt(apAgingRows[0]?.pending);

    const customerOpenInvoices: OpenCustomerInvoiceRow[] = openCustRows.map((r) => ({
      id: r.id,
      number: r.number,
      kind: r.kind,
      customerName: r.customer_name,
      invoiceDate: r.invoice_date,
      dueDate: r.due_date,
      totalCentimes: toInt(r.total_centimes),
      openCentimes: toInt(r.open_centimes),
      paymentState: r.payment_state,
    }));

    const supplierOpenBills: OpenSupplierBillRow[] = openSuppRows.map((r) => ({
      id: r.id,
      number: r.number,
      supplierRef: r.supplier_ref,
      kind: r.kind,
      supplierName: r.supplier_name,
      invoiceDate: r.invoice_date,
      dueDate: r.due_date,
      totalCentimes: toInt(r.total_centimes),
      openCentimes: toInt(r.open_centimes),
      paymentState: r.payment_state,
    }));

    const stock: StockCompareRow[] = stockRows.map((r) => ({
      requestedCode: r.requested_code,
      found: r.item_id !== null,
      itemId: r.item_id,
      code: r.item_code,
      name: r.item_name,
      unitCode: r.unit_code,
      qtyBase: r.qty_base,
      usableQtyBase: r.usable_qty_base,
    }));

    const cutoffYear = Number(args.cutoffDate.slice(0, 4));
    const lastNumber = toInt(counterRows[0]?.last_number ?? 0);
    const nextNumber = lastNumber + 1;
    const maxOpening = maxOpeningRows[0];
    const maxOpeningNum = maxOpening ? toInt(maxOpening.seq_num) : null;
    const sequenceWarning: InvoiceSequenceWarning | null =
      maxOpening && maxOpeningNum !== null && nextNumber <= maxOpeningNum
        ? {
            code: 'below_opening_reference',
            maxOpeningRef: maxOpening.opening_ref,
            maxOpeningNumber: maxOpeningNum,
            nextNumber,
            suggestedNextNumber: maxOpeningNum + 1,
          }
        : null;

    return {
      readOnly: true,
      companyId: company.id,
      companyName: company.name,
      cutoffDate: args.cutoffDate,
      customers,
      suppliers,
      ar: {
        openInvoicesCentimes: arOpen,
        unallocatedCentimes: arUnalloc,
        creditCentimes: arCredit,
        pendingInstrumentsCentimes: arPending,
        netCentimes: arOpen - arUnalloc - arCredit,
        openCount: customerOpenInvoices.length,
      },
      ap: {
        openInvoicesCentimes: apOpen,
        unallocatedCentimes: apUnalloc,
        creditCentimes: apCredit,
        pendingInstrumentsCentimes: apPending,
        netCentimes: apOpen - apUnalloc - apCredit,
        openCount: supplierOpenBills.length,
      },
      customerOpenInvoices,
      supplierOpenBills,
      stock,
      invoiceSequence: {
        year: cutoffYear,
        lastNumber,
        nextNumber,
        format: company.invoice_number_format,
        nextDisplayNumber: formatInvoiceDisplayNumber(company.invoice_number_format, 'invoice', cutoffYear, nextNumber),
        warning: sequenceWarning,
      },
    };
  } finally {
    await db.exec('ROLLBACK');
  }
}

// ---- Output formatters (pure) --------------------------------------------------------------------

type Align = 'left' | 'right';

function renderAsciiTable(headers: readonly string[], rows: readonly (readonly string[])[], aligns: readonly Align[]): string {
  const widths = headers.map((h, i) => Math.max(h.length, ...rows.map((r) => (r[i] ?? '').length)));
  const pad = (val: string, idx: number) => (aligns[idx] === 'right' ? val.padStart(widths[idx]!) : val.padEnd(widths[idx]!));
  const sep = `+${widths.map((w) => '-'.repeat(w + 2)).join('+')}+`;
  const fmtRow = (cols: readonly string[]) => `| ${cols.map((c, i) => pad(c ?? '', i)).join(' | ')} |`;
  return [sep, fmtRow(headers), sep, ...rows.map(fmtRow), sep].join('\n');
}

function escapeMd(cell: string): string {
  return cell.replace(/\|/g, '\\|').replace(/\r?\n/g, ' ');
}

function renderMarkdownTable(headers: readonly string[], rows: readonly (readonly string[])[], aligns: readonly Align[]): string {
  const head = `| ${headers.map(escapeMd).join(' | ')} |`;
  const rule = `| ${aligns.map((a) => (a === 'right' ? '---:' : '---')).join(' | ')} |`;
  const body = rows.map((r) => `| ${r.map((c) => escapeMd(c ?? '')).join(' | ')} |`);
  return [head, rule, ...body].join('\n');
}

function escapeTsv(cell: string): string {
  return cell.replace(/[\t\r\n]/g, ' ');
}

function partnerDetail(p: PartnerCounts): string {
  return p.inactive > 0 ? `active: ${p.active}, inactive: ${p.inactive}, total: ${p.total}` : 'all active';
}

function buildSummaryRows(r: ImportCompareReport): [string, string, string][] {
  const rows: [string, string, string][] = [
    ['Customers (active)', String(r.customers.active), partnerDetail(r.customers)],
    ['Suppliers (active)', String(r.suppliers.active), partnerDetail(r.suppliers)],
    ['Total owed by customers (AR open invoices)', formatMad(r.ar.openInvoicesCentimes), `${r.ar.openCount} open invoice(s)`],
    ['Total owed to suppliers (AP open bills)', formatMad(r.ap.openInvoicesCentimes), `${r.ap.openCount} open bill(s)`],
  ];
  if (r.ar.unallocatedCentimes !== 0 || r.ar.creditCentimes !== 0 || r.ar.pendingInstrumentsCentimes !== 0) {
    rows.push([
      'AR net (open - unallocated - credits)',
      formatMad(r.ar.netCentimes),
      `unallocated: ${formatMad(r.ar.unallocatedCentimes)}, credits: ${formatMad(r.ar.creditCentimes)}, pending: ${formatMad(r.ar.pendingInstrumentsCentimes)}`,
    ]);
  }
  if (r.ap.unallocatedCentimes !== 0 || r.ap.creditCentimes !== 0 || r.ap.pendingInstrumentsCentimes !== 0) {
    rows.push([
      'AP net (open - unallocated - credits)',
      formatMad(r.ap.netCentimes),
      `unallocated: ${formatMad(r.ap.unallocatedCentimes)}, credits: ${formatMad(r.ap.creditCentimes)}, pending: ${formatMad(r.ap.pendingInstrumentsCentimes)}`,
    ]);
  }
  const seqNote = r.invoiceSequence.warning
    ? `last_number: ${r.invoiceSequence.lastNumber} | WARNING: <= imported opening ref ${r.invoiceSequence.warning.maxOpeningRef} (${r.invoiceSequence.warning.maxOpeningNumber}), set >= ${r.invoiceSequence.warning.suggestedNextNumber}`
    : `last_number: ${r.invoiceSequence.lastNumber}`;
  rows.push([`Next sales invoice number (${r.invoiceSequence.year})`, r.invoiceSequence.nextDisplayNumber, seqNote]);
  return rows;
}

function formatTableOrMarkdown(r: ImportCompareReport, md: boolean): string {
  const render = md ? renderMarkdownTable : renderAsciiTable;
  const lines: string[] = [];

  if (md) {
    lines.push(`# Import Comparison Report (READ-ONLY)`);
    lines.push('');
    lines.push(`- **Company:** ${r.companyName} (\`${r.companyId}\`)`);
    lines.push(`- **Cut-off date:** ${r.cutoffDate} (Africa/Casablanca)`);
    lines.push('');
    lines.push('## Summary');
  } else {
    lines.push(`IMPORT COMPARISON REPORT (READ-ONLY)`);
    lines.push(`Company:      ${r.companyName} (${r.companyId})`);
    lines.push(`Cut-off date: ${r.cutoffDate} (Africa/Casablanca)`);
    lines.push('');
    lines.push('=== SUMMARY ===');
  }
  lines.push(render(['Metric', 'Mosaid', 'Notes'], buildSummaryRows(r), ['left', 'right', 'left']));

  lines.push('');
  lines.push(md ? `## Open Customer Invoices — AR (${r.customerOpenInvoices.length})` : `=== OPEN CUSTOMER INVOICES (AR: ${r.customerOpenInvoices.length}) ===`);
  if (r.customerOpenInvoices.length === 0) {
    lines.push(`(no open customer invoices as of ${r.cutoffDate})`);
  } else {
    const custRows = r.customerOpenInvoices.map((inv) => [
      inv.number,
      inv.customerName,
      inv.invoiceDate,
      inv.dueDate ?? '-',
      formatMad(inv.totalCentimes),
      formatMad(inv.openCentimes),
      inv.paymentState,
    ]);
    custRows.push(['TOTAL', `${r.customerOpenInvoices.length} open`, '', '', '', formatMad(r.ar.openInvoicesCentimes), '']);
    lines.push(
      render(
        ['Number', 'Customer', 'Date', 'Due Date', 'Total', 'Open Amount', 'State'],
        custRows,
        ['left', 'left', 'left', 'left', 'right', 'right', 'left'],
      ),
    );
  }

  lines.push('');
  lines.push(md ? `## Open Supplier Bills — AP (${r.supplierOpenBills.length})` : `=== OPEN SUPPLIER BILLS (AP: ${r.supplierOpenBills.length}) ===`);
  if (r.supplierOpenBills.length === 0) {
    lines.push(`(no open supplier bills as of ${r.cutoffDate})`);
  } else {
    const suppRows = r.supplierOpenBills.map((bill) => [
      bill.number,
      bill.supplierRef && bill.supplierRef !== bill.number ? bill.supplierRef : '-',
      bill.supplierName,
      bill.invoiceDate,
      bill.dueDate ?? '-',
      formatMad(bill.totalCentimes),
      formatMad(bill.openCentimes),
      bill.paymentState,
    ]);
    suppRows.push(['TOTAL', `${r.supplierOpenBills.length} open`, '', '', '', '', formatMad(r.ap.openInvoicesCentimes), '']);
    lines.push(
      render(
        ['Number', 'Supplier Ref', 'Supplier', 'Date', 'Due Date', 'Total', 'Open Amount', 'State'],
        suppRows,
        ['left', 'left', 'left', 'left', 'left', 'right', 'right', 'left'],
      ),
    );
  }

  lines.push('');
  lines.push(md ? `## Stock Quantities as of ${r.cutoffDate} (${r.stock.length})` : `=== STOCK QUANTITIES AS OF ${r.cutoffDate} (${r.stock.length}) ===`);
  if (r.stock.length === 0) {
    lines.push('(no product codes requested — pass --codes or --codes-file)');
  } else {
    const stockRows = r.stock.map((s) => [
      s.requestedCode,
      s.name ?? '-',
      s.unitCode ?? '-',
      formatQty(s.qtyBase),
      formatQty(s.usableQtyBase),
      s.found ? 'OK' : 'NOT FOUND',
    ]);
    lines.push(
      render(
        ['Code', 'Product', 'Unit', 'Total Qty', 'Usable Qty', 'Status'],
        stockRows,
        ['left', 'left', 'left', 'right', 'right', 'left'],
      ),
    );
  }

  return lines.join('\n');
}

function formatTsv(r: ImportCompareReport): string {
  const row = (...cols: string[]) => cols.map(escapeTsv).join('\t');
  const out: string[] = [
    row('SECTION', 'FIELD_1', 'FIELD_2', 'FIELD_3', 'FIELD_4', 'FIELD_5', 'FIELD_6', 'FIELD_7'),
    row('META', r.companyId, r.companyName, r.cutoffDate, 'READ-ONLY', '', '', ''),
    row('SUMMARY', 'customers_active', String(r.customers.active), 'inactive', String(r.customers.inactive), 'total', String(r.customers.total), ''),
    row('SUMMARY', 'suppliers_active', String(r.suppliers.active), 'inactive', String(r.suppliers.inactive), 'total', String(r.suppliers.total), ''),
    row('SUMMARY', 'ar_open_centimes', String(r.ar.openInvoicesCentimes), formatMad(r.ar.openInvoicesCentimes), 'open_count', String(r.ar.openCount), 'net_centimes', String(r.ar.netCentimes)),
    row('SUMMARY', 'ap_open_centimes', String(r.ap.openInvoicesCentimes), formatMad(r.ap.openInvoicesCentimes), 'open_count', String(r.ap.openCount), 'net_centimes', String(r.ap.netCentimes)),
    row('SUMMARY', 'next_invoice_number', r.invoiceSequence.nextDisplayNumber, 'year', String(r.invoiceSequence.year), 'last_number', String(r.invoiceSequence.lastNumber), ''),
  ];
  if (r.invoiceSequence.warning) {
    const w = r.invoiceSequence.warning;
    out.push(
      row(
        'WARNING',
        'invoice_sequence',
        w.code,
        w.maxOpeningRef,
        String(w.maxOpeningNumber),
        String(w.nextNumber),
        String(w.suggestedNextNumber),
        '',
      ),
    );
  }
  for (const inv of r.customerOpenInvoices) {
    out.push(row('AR_OPEN', inv.number, inv.customerName, inv.invoiceDate, inv.dueDate ?? '', String(inv.totalCentimes), String(inv.openCentimes), inv.paymentState));
  }
  for (const bill of r.supplierOpenBills) {
    out.push(row('AP_OPEN', bill.number, bill.supplierRef ?? '', bill.supplierName, bill.invoiceDate, bill.dueDate ?? '', String(bill.openCentimes), bill.paymentState));
  }
  for (const s of r.stock) {
    out.push(row('STOCK', s.requestedCode, s.found ? 'OK' : 'NOT_FOUND', s.name ?? '', s.unitCode ?? '', s.qtyBase ?? '', s.usableQtyBase ?? '', ''));
  }
  return out.join('\n');
}

export function formatImportCompareReport(report: ImportCompareReport, format: CompareOutputFormat = 'table'): string {
  switch (format) {
    case 'json':
      return JSON.stringify(report, null, 2);
    case 'markdown':
      return formatTableOrMarkdown(report, true);
    case 'tsv':
      return formatTsv(report);
    case 'table':
      return formatTableOrMarkdown(report, false);
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  let args: ImportCompareArgs;
  try {
    args = parseImportCompareArgs(process.argv.slice(2));
  } catch {
    console.error(IMPORT_COMPARE_USAGE);
    process.exit(1);
  }
  const db = await openAdminDb(requireEnv('DATABASE_ADMIN_URL'));
  try {
    const report = await runImportCompare(db, args);
    console.log(formatImportCompareReport(report, args.format));
  } catch (err) {
    const msg = err instanceof Error ? err.message : 'import_compare_failed';
    console.error(`import-compare failed: ${msg}`);
    process.exitCode = 1;
  } finally {
    await db.close();
  }
}
