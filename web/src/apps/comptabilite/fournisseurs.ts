// Comptabilité › Fournisseurs: Factures fournisseurs (C-20) / Remboursements (C-23) on bills.list, the vendor
// bill form (C-21) on bills.get, and Fournisseurs (C-18) on suppliers.list / suppliers.get.
// Ali 2026-11-18: a bill may be typed by hand WITHOUT a file ("Créer manuellement", bills.propose, fileId null):
// it shows "Sans pièce" until a file is attached (once: bills.attach_file), and it can only be confirmed after
// the Checker approved its exact content (bills.request_check; bills.confirm answers check_required before).
// The owner may approve his own bill: then the screen says "auto-approuvé · sans pièce scannée". Amounts are
// as printed on the supplier's bill (typed, never recomputed); open amounts are the server's and null without
// supplier_payments.view (nothing drawn). Confirmer needs the PIN (bills.confirm, one event id per page and
// bill). Supplier payments: "Enregistrer un paiement" (supplier_payments.record + allocation, PIN).
import { JournalFilters } from './JournalFilters';
import { OPERATIONS, PurchaseFiscalDialog, type Operation } from './fiscal-operation';
import { asChange, changeMissing, changeNeeded, changeOptions, type CertificateChange, type CertificateDates } from './certificate-change';
import {
  billsConfirm,
  billsGet,
  billsList,
  billsPropose,
  billsReject,
  billsRequestCheck,
  billsUpdate,
  suppliersCreate,
  suppliersGet,
  suppliersList,
  suppliersUpdate,
  type OpOutput,
} from '@erp/contract';
import { createElement, lazy, Suspense } from 'react';
import { useSearchParams } from 'react-router';
import { expectedOf, found, saveDraft } from '../../api/draft-revision';
import { ApiFailure } from '../../api/errors';
import type { ApiClient } from '../../api/client';
import { useOp } from '../../api/query';
import { i18n } from '../../i18n';
import { defineKanban } from '../../views/kanban/types';
import { moneyInput, parseMoney, parseStockQty, qtyInput } from '../../views/form/parse';
import type { FieldDef, FormAction, FormDef, Many2OneSource, Option, SmartButton } from '../../views/form/types';
import { BILL_PATH, listWith, NEEDS, paymentsButton, PURCHASE_ORDER_LIST_PATH, SUPPLIER_PAYMENT_PATH } from '../ventes/links';
import { defineList, type BadgeTone, type ColumnDef } from '../../views/list/types';
import { formatDateValue } from '../../views/list/widgets';
import type { Status } from '../../mosaid/Shape';
import type { LabelKey } from '../registry';
import { changedFields, createInput, duplicatePartner, partnerGear, touchesLegal, type CustomerDraft } from '../ventes/clients.form';
import { useVatOptions } from '../ventes/devis.form';
import { SupplierBillRetiredNotice, withVatNotice } from '../ventes/vat2026';
import { BillDuplicateNotice, DuplicateBillDetail, useDuplicateRefHint } from './bill-duplicate';
import { BillWithheldExcess } from './bill-withheld-excess';
import { BillSources } from './bill-sources';
import { BillCheckWaitingDetail } from './bill-check-wait';
import { AttachFileDialog, ConfirmBillDialog, SupplierCreditReasonDialog, SupplierReturnLinksDialog } from './bills.dialogs';
import { dueCell, PAYMENT_PILL } from './clients';
import { SupplierCertificateNotice } from './supplier-certificate';
import { billNumber, BillPaymentDialog, BillReleaseDialog, MoneyEvent, refusalOf } from './money';
import { showStubs } from '../../views/replica';

const b = (s: string) => `compta:bills.${s}` as LabelKey;
/** The list asks for totals.openingCentimes (opt-in: a tab on an older bundle keeps the old totals shape). */
const OPENING_INPUT = { withOpening: true } as const;
const withOpening = () => OPENING_INPUT;
type Badge = { tone: BadgeTone; s: Status; labelKey: LabelKey };
type BillRow = OpOutput<typeof billsList>['rows'][number];
export type Bill = NonNullable<OpOutput<typeof billsGet>>;

/** C-20 Statut: proposed / needs_check = Brouillon (to validate), confirmed = Comptabilisé, rejected / cancelled. */
export const BILL_STATUS: Record<string, Badge> = {
  proposed: { tone: 'info', s: 'draft', labelKey: b('status.proposed') },
  needs_check: { tone: 'warning', s: 'info', labelKey: b('status.needs_check') },
  confirmed: { tone: 'success', s: 'ok', labelKey: b('status.confirmed') },
  rejected: { tone: 'danger', s: 'danger', labelKey: b('status.rejected') },
  cancelled: { tone: 'neutral', s: 'danger', labelKey: b('status.cancelled') },
};

const SANS_PIECE: Badge = { tone: 'warning', s: 'info', labelKey: b('sansPiece') };
const late = (r: { overdueDays: number | null }) => r.overdueDays !== null && r.overdueDays > 0;
const lateTitle = (r: BillRow) => late(r) && r.kind !== 'opening' && r.number !== null;
const draftRow = (r: BillRow) => r.status === 'proposed' || r.status === 'needs_check';

/** The supplier's reference, unless it already stands as the bill's number (said once). */
const otherRef = (r: BillRow) => {
  const ref = r.supplierRef ?? r.openingRef ?? null;
  return ref?.trim() === billNumber(r) ? null : ref;
};

/** The Statut pill; a supplier's avoir is masculine, its invoice feminine. */
function billStatus(status: string, kind: 'invoices' | 'credit_notes' | 'invoice' | 'credit_note'): Badge | null {
  const badge = BILL_STATUS[status] ?? null;
  return badge && kind.startsWith('credit') && (status === 'confirmed' || status === 'rejected' || status === 'cancelled') ? { ...badge, labelKey: b(`creditStatus.${status}`) } : badge;
}

function billsListDef(kind: 'invoices' | 'credit_notes') {
  const columns: ColumnDef<BillRow>[] = [
    { id: 'number', labelKey: b('columns.number'), widget: 'text', value: (r) => billNumber(r), strong: true, width: 139, danger: lateTitle, info: draftRow },
    { id: 'supplier', labelKey: b('columns.supplier'), widget: 'text', value: (r) => r.supplierName, sort: 'supplier', grow: true, info: draftRow },
    { id: 'invoiceDate', labelKey: 'compta:journal.date', widget: 'date', value: (r) => r.invoiceDate, sort: 'date', optional: 'show', width: 125, info: draftRow, phoneLabel: true },
    { id: 'dueDate', labelKey: 'compta:journal.dueDate', widget: 'text', value: dueCell, sort: 'due', priority: 2, optional: 'show', width: 120, danger: late, info: draftRow },
    { id: 'reference', labelKey: b('columns.reference'), widget: 'text', priority: 1, value: otherRef, optional: 'show', width: 84, info: draftRow },
    // Mosaid: "Sans pièce" until the scan is attached (Ali 2026-11-18)
    { id: 'file', labelKey: b('columns.file'), widget: 'badge', priority: 1, value: (r) => (r.withoutFile ? 'sans' : null), badge: (r) => (r.withoutFile ? SANS_PIECE : null), optional: 'show', singleLineBadge: !showStubs(), width: 100 },
    { id: 'vat', labelKey: b('columns.vat'), widget: 'money', value: (r) => r.kind === 'opening' ? null : r.vatCentimes, optional: 'hide', width: 111, info: draftRow },
    { id: 'total', labelKey: b('columns.total'), widget: 'money', value: (r) => r.totalCentimes, sort: 'total', groupSum: 'ttcCentimes', emphasis: true, optional: 'show', width: 111, info: draftRow },
    { id: 'open', labelKey: b('columns.open'), widget: 'money', value: (r) => r.openCentimes, groupSum: 'openCentimes', optional: 'hide', width: 111, needs: ['supplier_payments.view'] },
    { id: 'payment', singleLineBadge: true, labelKey: b('columns.payment'), widget: 'badge', value: (r) => r.paymentState, badge: (r) => (r.paymentState === null ? null : (PAYMENT_PILL[r.paymentState] ?? null)), optional: 'show', width: 158, needs: ['supplier_payments.view'] },
    { id: 'status', labelKey: b('columns.status'), widget: 'badge', value: (r) => r.status, badge: (r) => billStatus(r.status, kind), sort: 'status', optional: 'show', width: 126 },
  ];
  return defineList({
    banner: JournalFilters,
    op: billsList,
    key: `compta.bills.${kind}.list`,
    // the summary bar shows the opening balances apart (totals.openingCentimes, sent only when asked)
    useInput: withOpening,
    phoneCards: true,
    totalsOnly: 'confirmed',
    rowId: (r) => r.id,
    columns,
    search: {
      filters: [
        { id: 'proposed', labelKey: b('filters.proposed'), group: 1 },
        { id: 'needs_check', labelKey: b('filters.needs_check'), group: 1 },
        { id: 'confirmed', labelKey: b(kind === 'credit_notes' ? 'creditFilters.confirmed' : 'filters.confirmed'), group: 1 },
        { id: 'rejected', labelKey: b(kind === 'credit_notes' ? 'creditFilters.rejected' : 'filters.rejected'), group: 1 },
        { id: 'without_file', labelKey: b('filters.without_file'), group: 2 },
        { id: 'unpaid', labelKey: kind === 'credit_notes' ? 'compta:factures.creditFilters.unpaid' : 'compta:factures.filters.unpaid', group: 3 },
        { id: 'paid', labelKey: kind === 'credit_notes' ? 'compta:factures.creditFilters.paid' : 'compta:factures.filters.paid', group: 3 },
        { id: 'overdue', labelKey: kind === 'credit_notes' ? 'compta:factures.creditFilters.overdue' : 'compta:factures.filters.overdue', group: 3 },
      ],
      groupBys: [
        { id: 'supplier', labelKey: b('columns.supplier') },
        { id: 'status', labelKey: b('columns.status') },
      ],
      searchFields: [
        { id: 'supplier', labelKey: b('columns.supplier') },
        { id: 'reference', labelKey: b('columns.reference') },
      ],
      defaultFilters: [],
      implicitFilters: [{ id: kind, unless: [] }],
      maxGroupBys: 1,
    },
    sortFields: ['date', 'due', 'total', 'supplier', 'status'],
    defaultSort: { field: 'date', dir: 'desc' },
    pageSize: 80,
    selectionActions: [],
    actionMenu: [],
    // "Nouveau" = Créer manuellement (bills.propose, purchases.draft); "Charger" (scan reading) is the inbox step
    createStub: kind === 'credit_notes',
    createNeeds: ['purchases.draft'],
    ...(kind === 'credit_notes'
      ? { emptyHelp: { titleKey: 'compta:listEmpty.supplierCreditsTitle' as const, bodyKeys: ['compta:listEmpty.supplierCreditsHelp' as const] } }
      : {}),
    // opening unpaid bills (Excel import, plan T4)
    ...(kind === 'invoices' ? { importTarget: 'supplier_open_items' as const } : {}),
  });
}

export const FACTURES_FOURNISSEURS_LIST = billsListDef('invoices');
export const REMBOURSEMENTS_LIST = billsListDef('credit_notes');

// ---- the bill form (C-21) ------------------------------------------------------------------------------

export interface BillLine {
  key: string;
  description: string;
  qty: string;
  /** Hors taxes (HT) as typed by the user; stored as TTC (HT + VAT) in bills.propose / bills.update. */
  total: string;
  vatRateBp: string | null;
  vat: string;
  /** True when the user manually typed/overrode the line VAT amount (rounding adjustment). */
  vatManual?: boolean;
  /** Original inclusive amount, kept until a monetary field is edited. */
  historicalTtc?: number;
  /** The TTC a rate was split from (a stored TTC line): every rate change re-splits it, until the HT or the VAT is edited. */
  inclusiveTtc?: number;
  /** B1: the item of a line read from bills.get (a bill made from a purchase order / receipt); absent on a typed line. */
  itemId?: string | null;
  poServiceLineId?: string;
  projectId?: string;
  /** B1: every line of a bill that has item lines is read-only (a mixed bill is refused as a whole on save). */
  locked?: boolean;
}

export interface BillDraft {
  inboxItemId?: string;
  /** Made when a new bill opens: with the content it keys the bills.propose event id (money: one bill per content). */
  seed: string;
  supplier: Option | null;
  supplierRef: string;
  invoiceDate: string | null;
  dueDate: string | null;
  total: string;
  vat: string;
  /**
   * UI sweep B (F010): true = the printed total / VAT boxes were not typed by the user, so they follow the lines
   * (a rate change moves them). The user typing a figure sets it to false; clearing the box sets it back to true.
   * Absent = typed (a caller that builds a draft by hand keeps its figures as before).
   */
  totalAuto?: boolean;
  vatAuto?: boolean;
  lines: BillLine[];
  /** The nature of the bill (1614); '' = not chosen: the server takes the one of this supplier's last bill. */
  operation?: Operation | '';
  /** Chosen by the person in this form: kept when the supplier changes. */
  operationChosen?: boolean;
}

let lineSeq = 0;
const money = (c: number | null) => (c === null ? '' : moneyInput(c));

/** Compute line VAT in centimes from HT centimes and basis-point rate (e.g. 2000 = 20 %). */
export function computeLineVat(htCentimes: number, rateBp: number): number {
  return Math.round((htCentimes * rateBp) / 10_000);
}

type LineAmounts = Pick<BillLine, 'total' | 'vat' | 'vatRateBp' | 'historicalTtc'>;

function invalidQuantity(line: BillLine): boolean {
  return line.qty.trim() !== '' && (parseStockQty(line.qty) ?? 0) <= 0;
}

function invalidVat(l: Pick<BillLine, 'vat'>): boolean {
  return l.vat.trim() !== '' && (parseMoney(l.vat) ?? -1) < 0;
}

function lineAmounts(l: LineAmounts) {
  if (invalidVat(l)) return { ht: null, vat: null, ttc: null };
  if (l.historicalTtc !== undefined) return { ht: null, vat: null, ttc: l.historicalTtc };
  const ht = parseMoney(l.total);
  const vat = l.vat.trim() ? parseMoney(l.vat) : (ht !== null && l.vatRateBp ? computeLineVat(ht, Number(l.vatRateBp)) : null);
  return { ht, vat, ttc: ht === null ? null : ht + (vat ?? 0) };
}

export function lineTtcCentimes(l: LineAmounts): number | null {
  return lineAmounts(l).ttc;
}

export function billLinesSummary(lines: readonly BillLine[]) {
  const amounts = lines.map(lineAmounts).filter((l) => l.ttc !== null);
  if (!amounts.length) return null;
  return {
    htCentimes: amounts.every((l) => l.ht !== null) ? amounts.reduce((sum, l) => sum + l.ht!, 0) : null,
    vatCentimes: amounts.reduce((sum, l) => sum + (l.vat ?? 0), 0),
    hasVat: amounts.some((l) => l.vat !== null) && !lines.some((l) => l.historicalTtc !== undefined),
    ttcCentimes: amounts.reduce((sum, l) => sum + l.ttc!, 0),
  };
}

/** The printed-total box as shown: the lines' TTC while it is not typed, else what the user typed (integer centimes only). */
export function billPrintedTotal(d: Pick<BillDraft, 'total' | 'totalAuto' | 'lines'>): string {
  if (!d.totalAuto) return d.total;
  const sum = billLinesSummary(d.lines);
  return sum ? money(sum.ttcCentimes) : '';
}

/** The printed-VAT box as shown: the lines' VAT while it is not typed (and the lines carry VAT), else what was typed. */
export function billPrintedVat(d: Pick<BillDraft, 'vat' | 'vatAuto' | 'lines'>): string {
  if (!d.vatAuto) return d.vat;
  const sum = billLinesSummary(d.lines);
  return sum && sum.hasVat ? money(sum.vatCentimes) : '';
}

export function billDraft(rec: Bill | null, seed: () => string = () => crypto.randomUUID()): BillDraft {
  const d = billDraftBase(rec, seed);
  // A figure already stored keeps guarding (it is treated as typed, as before). Only a total / VAT never saved follows the lines.
  return { ...d, totalAuto: rec?.totalCentimes == null, vatAuto: rec?.vatCentimes == null };
}

function billDraftBase(rec: Bill | null, seed: () => string): BillDraft {
  return {
    seed: rec ? rec.id : seed(),
    supplier: rec?.supplierId ? { value: rec.supplierId, label: rec.supplierName ?? '' } : null,
    supplierRef: rec?.supplierRef ?? '',
    invoiceDate: rec?.invoiceDate ?? null,
    dueDate: rec?.dueDate ?? null,
    total: money(rec?.totalCentimes ?? null),
    vat: money(rec?.vatCentimes ?? null),
    operation: rec?.fiscalOperation ?? '',
    lines: (rec?.lines ?? []).map((l) => {
      // Server stores TTC in lineTotalCentimes; display HT (= TTC - VAT) in the "Hors taxes" column.
      const historicalTtc = l.vatCentimes === null ? l.lineTotalCentimes : null;
      const ht = l.lineTotalCentimes === null || l.vatCentimes === null ? null : l.lineTotalCentimes - l.vatCentimes;
      return {
        key: `${rec!.id}-${l.position}`,
        description: l.description ?? '',
        ...(l.projectId ? { projectId: l.projectId } : {}),
        ...(l.poServiceLineId ? { poServiceLineId: l.poServiceLineId } : {}),
        qty: l.qty === null ? '' : qtyInput(l.qty),
        total: money(ht),
        ...(historicalTtc !== null ? { historicalTtc } : {}),
        vatRateBp: l.vatRateBp === null ? null : String(l.vatRateBp),
        vat: money(l.vatCentimes),
        itemId: l.itemId,
        locked: rec!.lines.some((x) => x.itemId !== null),
      };
    }),
  };
}

const opt = <T>(v: T | null | undefined) => (v === null || v === undefined ? {} : v);

/**
 * The lines as bills.propose / bills.update take them: the form's "Hors taxes" input holds HT,
 * while the DB/API expects TTC in `lineTotalCentimes` (= HT + VAT).
 */
export function billLinesInput(lines: BillLine[]) {
  return lines
    .filter((l) => l.description.trim() || l.total.trim() || l.historicalTtc !== undefined)
    .map((l) => {
      const qty = parseStockQty(l.qty);
      const { vat, ttc } = lineAmounts(l);
      return {
        ...(l.description.trim() ? { description: l.description.trim() } : {}),
        ...(l.projectId ? { projectId: l.projectId } : {}),
        ...(l.poServiceLineId ? { poServiceLineId: l.poServiceLineId } : {}),
        ...(qty !== null && qty > 0 ? { qty } : {}),
        ...(ttc !== null ? { lineTotalCentimes: ttc } : {}),
        ...(vat !== null ? { vatCentimes: vat } : {}),
        ...opt(l.vatRateBp ? { vatRateBp: Number(l.vatRateBp) } : null),
      };
    });
}

export function billHeaderInput(d: BillDraft) {
  const sum = billLinesSummary(d.lines);
  const typedTotal = d.totalAuto ? null : parseMoney(d.total);
  const typedVat = d.vatAuto ? null : parseMoney(d.vat);
  return {
    supplierId: d.supplier!.value,
    supplierRef: d.supplierRef.trim() || null,
    invoiceDate: d.invoiceDate,
    dueDate: d.dueDate,
    totalCentimes: typedTotal !== null ? typedTotal : (sum?.ttcCentimes ?? null),
    vatCentimes: typedVat !== null ? typedVat : sum?.hasVat ? sum.vatCentimes : null,
    correctsId: null,
  };
}

/**
 * One bills.propose event id per new bill (its seed), money rule of money.tsx: made once, kept after any
 * failure whose outcome is unknown (network, bad_answer, unknown code, invalid_event: the same id is sent
 * again, so a retry never makes a second bill; edited content then answers invalid_event: reload and check),
 * renewed only after a refusal certain to have written nothing.
 */
const proposeEvents = new Map<string, MoneyEvent>();
export function proposeEvent(seed: string): MoneyEvent {
  let e = proposeEvents.get(seed);
  if (!e) proposeEvents.set(seed, (e = new MoneyEvent()));
  return e;
}

/** One bills.confirm event id per bill while the page lives (the same id again = the same confirmation). */
const confirmEvents = new Map<string, string>();
const confirmEvent = (id: string) => {
  let e = confirmEvents.get(id);
  if (!e) confirmEvents.set(id, (e = crypto.randomUUID()));
  return e;
};

/**
 * B1: a bill's lines carry what the form cannot show or send back: the item, its unit and the receipt line it
 * matches (bills.get gives the item only; never the unit nor the receipt line). Rewriting them from the form
 * would drop that match, and confirming would then receive the goods a second time or fail. So:
 * - lines as they were read (the same bills.update content) -> `lines: null` (contract: null keeps them);
 * - a bill with an item line whose lines were changed -> refused here, nothing sent (BillLinesLockedError);
 * - a bill of typed lines only (no item) -> the typed lines, as before.
 */
export class BillLinesLockedError extends Error {
  constructor() {
    super('bill lines with an item cannot be rewritten from the form');
    this.name = 'BillLinesLockedError';
  }
}

/** The bill holds a line with an item (made from a purchase order or a receipt). */
export const billHasItemLines = (rec: Bill) => rec.lines.some((l) => l.itemId !== null);

/** C5: true when confirming this bill creates stock movements (at least one item line has no matched receipt). */
export const billBringsStock = (rec: Bill) => rec.lines.some((l) => l.itemId !== null && (l.receiptLineId ?? null) === null);

/** C5: distinct PO / receipt numbers (BCF-... / BRF-...) that already received this bill's item lines. */
export const billReceivedSources = (rec: Bill): string[] => [
  ...new Set(rec.lines.filter((l) => l.itemId !== null && l.receiptLineId).map((l) => l.receiptSourceNumber).filter((s): s is string => Boolean(s))),
];

/** The lines are what bills.get gave (compared as bills.update would receive them). */
export function billLinesUnchanged(lines: BillLine[], rec: Bill): boolean {
  return JSON.stringify(billLinesInput(lines)) === JSON.stringify(billLinesInput(billDraft(rec).lines));
}

/** bills.update `lines`: null = unchanged (kept by the server with their item and receipt match). */
export function billUpdateLines(lines: BillLine[], rec: Bill): ReturnType<typeof billLinesInput> | null {
  if (billLinesUnchanged(lines, rec)) return null;
  if (billHasItemLines(rec)) throw new BillLinesLockedError();
  return billLinesInput(lines);
}

export async function saveBill(client: ApiClient, d: BillDraft, rec: Bill | null, kind: 'invoice' | 'credit_note' = 'invoice'): Promise<string> {
  if (d.lines.some(invalidQuantity)) throw new ApiFailure(400, 'invalid_quantity');
  if (invalidVat(d) || d.lines.some(invalidVat)) throw new ApiFailure(400, 'invalid_amount');
  const header = billHeaderInput(d);
  if (!rec) {
    const lines = billLinesInput(d.lines);
    const event = proposeEvent(d.seed);
    try {
      const source = { ...(d.inboxItemId ? { inboxItemId: d.inboxItemId } : {}), ...(d.operation && kind === 'invoice' ? { fiscalOperation: d.operation } : {}) };
      const id = (await client.callOp(billsPropose, { clientEventId: event.current, fileId: null, kind, header, lines, ...source })).id;
      if (proposeEvents.get(d.seed) === event) proposeEvents.delete(d.seed);
      return id;
    } catch (e) {
      event.afterFailure(refusalOf(e));
      throw e;
    }
  }
  const { correctsId: _c, ...h } = header;
  await saveDraft(rec, async () => found(await client.callOp(billsGet, { billId: rec.id, withRevision: true })),
    (base) => ({
      billId: rec.id, header: h, lines: billUpdateLines(d.lines, base),
      // with another supplier the server proposes his: what is on the screen is sent again
      ...(d.operation && (d.operation !== base.fiscalOperation || h.supplierId !== base.supplierId) ? { fiscalOperation: d.operation } : {}),
    }), (input) => client.callOp(billsUpdate, input));
  return rec.id;
}

/**
 * The line above the sheet about the file and the Checker (Ali 2026-11-18). Texts with names are already
 * translated. null = nothing to say (a bill with its file, or confirmed).
 */
const needsFileReview = (r: Bill) => r.withoutFile || (r.madeWithoutFile && !r.fromPurchaseOrder);

/** BTP-011 / EPI-010: the database's check reason (invalid_date, totals_mismatch, ...) in words; never the raw code. */
export function checkReasonText(code: string): string {
  const key = `bills.checkReason.${code}`;
  return i18n.exists(key, { ns: 'compta' }) ? i18n.t(key as 'bills.checkReason.other', { ns: 'compta' }) : i18n.t('bills.checkReason.other', { ns: 'compta' });
}

export function billBanner(r: Bill): { tone: 'info' | 'success' | 'warning' | 'danger'; labelKey: LabelKey; text?: string } | null {
  const c = r.fileCheck;
  const t = (key: string, v: Record<string, string> = {}) => i18n.t(`bills.banner.${key}` as 'bills.banner.sansPiece', { ns: 'compta', ...v });
  if (!r.withoutFile && needsFileReview(r) && c?.matchesCurrent) {
    if (c.status === 'approved') return { tone: c.selfApproved ? 'warning' : 'success', labelKey: b('banner.attachedApproved'), text: t('attachedApproved', { name: c.decidedByName ?? '' }) };
    if (c.status === 'waiting') return { tone: 'info', labelKey: b('banner.attachedWaiting') };
  }
  if (r.withoutFile && c?.status === 'approved' && c.matchesCurrent) {
    // Ali: the owner's own approval stays visible
    if (c.selfApproved) return { tone: 'warning', labelKey: b('banner.selfApproved'), text: t('selfApproved', { name: c.decidedByName ?? '' }) };
    return { tone: 'success', labelKey: b('banner.approved'), text: t('approved', { name: c.decidedByName ?? '' }) };
  }
  if (r.status !== 'proposed' && r.status !== 'needs_check') return r.withoutFile ? { tone: 'warning', labelKey: b('banner.sansPieceDone') } : null;
  // F009: no invoice date is already said under the date field (invoiceDateHint) and by the refusal of the request: no third line here
  if (r.status === 'needs_check' && r.checkReason === 'invalid_date' && !r.invoiceDate) return null;
  if (r.status === 'needs_check' && r.checkReason) return { tone: 'warning', labelKey: b('banner.needsCheck'), text: t('needsCheck', { reason: checkReasonText(r.checkReason) }) };
  if (!needsFileReview(r)) return null;
  if (c && !c.matchesCurrent) return { tone: 'warning', labelKey: b('banner.changed') };
  if (c?.status === 'waiting') return { tone: 'info', labelKey: b('banner.waiting'), text: t('waiting', { name: c.requestedByName ?? '' }) };
  if (c?.status === 'rejected') return { tone: 'danger', labelKey: b('banner.rejected') };
  return { tone: 'warning', labelKey: r.withoutFile ? b('banner.sansPiece') : b('banner.manualReview') };
}

const a = (id: string, extra: Partial<FormAction<Bill>> = {}): FormAction<Bill> => ({ id, labelKey: b(`actions.${id}`), ...extra });
const MANAGE = ['purchases.manage'] as const;

// G10: no invoice date (or a future one) is refused here with the posting rule (0935 invalid_date), said in words
export const requestCheckAction = a('requestCheck', {
  needs: MANAGE,
  doneKey: b('checkRequested'),
  reloadOnDecided: true,
  errorKeys: { invalid_date: b('errors.invoiceDate') },
  run: (c, r) => c.callOp(billsRequestCheck, { billId: r.id }),
});

/** G10: the line under "Date de facturation" of an open bill without one (verification and confirmation need it). */
export function invoiceDateHint(d: Pick<BillDraft, 'invoiceDate'>, r: Pick<Bill, 'status'> | null): string | null {
  if (r === null || (r.status !== 'proposed' && r.status !== 'needs_check') || d.invoiceDate) return null;
  return i18n.t('bills.fields.invoiceDateNeeded', { ns: 'compta' });
}

const rejectAction = a('reject', {
  needs: MANAGE,
  // C32: rejects the bill (not "close this window"): red, never the default answer
  destructive: true,
  reloadOnDecided: true,
  confirm: { titleKey: b('rejectConfirm.title'), bodyKey: b('rejectConfirm.body'), confirmKey: b('rejectConfirm.confirm'), backKey: 'views:dialog.close' },
  run: (c, r) => c.callOp(billsReject, { billId: r.id }),
});

/** Confirmer (bills.confirm, purchases.post, PIN): stock in at the default location when the bill brings items. */
export const confirmBillAction = a('confirm', {
  primary: true,
  needs: ['purchases.post'],
  doneKey: b('confirmed'),
  reloadOnDecided: true,
  errorDialogs: {
    check_required: { titleKey: b('checkRequired.title'), bodyKey: b('checkRequired.body'), detail: BillCheckWaitingDetail, follow: requestCheckAction },
    // FW2 (MOS-UX-007): the number is already posted for this supplier (409): which bill, open it, or cancel this draft
    duplicate_document: { titleKey: b('duplicate.title'), bodyKey: b('duplicate.body'), detail: DuplicateBillDetail, follow: rejectAction },
  },
  errorKeys: {
    duplicate_document: b('duplicate.body'),
    invalid_transition: b('errors.invalid_transition'),
    invalid_event: b('errors.invalid_event'),
    empty_document: b('errors.empty_document'),
    invalid_date: b('errors.invoiceDate'),
    supplier_return_link_required: b('returnLinks.required'),
    supplier_return_link_invalid: b('returnLinks.invalid'),
    supplier_return_posting_unavailable: b('returnLinks.unavailable'),
    supplier_discount_original_required: 'compta:money.refusal.supplier_discount_original_required' as LabelKey,
    supplier_discount_account_unavailable: 'compta:money.refusal.supplier_discount_account_unavailable' as LabelKey,
    supplier_discount_stock_return: 'compta:money.refusal.supplier_discount_stock_return' as LabelKey,
  },
  run: async (c, r) => {
    const clientEventId = confirmEvent(r.id);
    const result = await c.callOp(billsConfirm, { clientEventId, billId: r.id, receiveLocationId: null, ...expectedOf(r) });
    if (confirmEvents.get(r.id) === clientEventId) confirmEvents.delete(r.id);
    return result;
  },
});

const creditReasonAction = a('creditReason', { needs: ['purchases.post'], labelKey: b('returnLinks.reasonTitle'), dialog: SupplierCreditReasonDialog });
const linkReturnAction = a('linkReturn', { needs: MANAGE, dialog: SupplierReturnLinksDialog });
// L3 (lead decision d): pick the posted supplier return each returned line belongs to (no double stock exit).
// The dialog is the Inventaire lane's, loaded on first use (its own chunk loads its catalogue).
const LazyCreditReturnLinks = lazy(() => import('../inventaire/credit-links.dialog').then((m) => ({ default: m.CreditReturnLinksDialog })));
const CreditReturnLinksDialog = (props: { rec: Bill; onClose: () => void }) => createElement(Suspense, { fallback: null }, createElement(LazyCreditReturnLinks, props));
export const linkSupplierReturnAction: FormAction<Bill> = { id: 'linkSupplierReturn', labelKey: b('actions.linkSupplierReturn'), needs: MANAGE, dialog: CreditReturnLinksDialog };
const attachAction = a('attach', { needs: MANAGE, dialog: AttachFileDialog });
const payAction = a('pay', { primary: true, needs: ['supplier_payments.record'], dialog: BillPaymentDialog });
const releaseAction: FormAction<Bill> = { id: 'release', labelKey: b('actions.release'), needs: ['supplier_payments.record'], dialog: BillReleaseDialog };

/**
 * N7: a bill that brings items asks where the stock goes (the dialog); one without items confirms at once, as before.
 * The PIN is asked either way.
 */
const ConfirmBillWithCheck = (p: { rec: Bill; onClose: () => void; onFollow?: (next: FormAction<Bill>) => void }) => createElement(ConfirmBillDialog, { ...p, requestCheck: requestCheckAction });
export const confirmBillWithStoreAction = a('confirm', { primary: true, needs: ['purchases.post'], dialog: ConfirmBillWithCheck });

/** The buttons of a bill by its state (C-21: Confirmer · Annuler on a draft). */
export function billActions(r: Bill | null): FormAction<Bill>[] {
  if (!r) return [];
  const open = r.status === 'proposed' || r.status === 'needs_check';
  if (open) {
    // A manual bill entered without a file needs approval of its current content, including a later attachment.
    // FW2 (MOS-UX-016): a number already posted is never fixed by the Checker: no request that would be wasted
    const duplicate = r.checkReason === 'duplicate_document';
    const ask = !duplicate && needsFileReview(r) && (r.fileCheck === null || !r.fileCheck.matchesCurrent || r.fileCheck.status === 'rejected');
    const confirm = r.lines.some((l) => l.itemId) ? confirmBillWithStoreAction : confirmBillAction;
    return [
      // C34: while the check is still to be asked, asking is the big button; Confirmer (refused until then) stays beside it
      ...(ask ? [{ ...requestCheckAction, primary: true }] : []),
      ...(r.status === 'proposed' ? [ask ? { ...confirm, primary: false } : confirm] : []),
      ...(r.kind === 'credit_note' ? [creditReasonAction] : []),
      ...(r.kind === 'credit_note' && r.correctsId ? [linkReturnAction] : []),
      ...(r.kind === 'credit_note' ? [linkSupplierReturnAction] : []),
      ...(r.photoPath === null ? [attachAction] : []),
      rejectAction,
    ];
  }
  if (r.status === 'confirmed') {
    const owed = r.kind !== 'credit_note' && r.openCentimes !== null && r.openCentimes > 0;
    return [...(owed ? [payAction] : []), ...(r.photoPath === null ? [attachAction] : [])];
  }
  return [];
}

const NO_ID = '00000000-0000-4000-8000-000000000000';

export const suppliers: Many2OneSource = {
  useOptions(text) {
    const t = text.trim();
    const q = useOp(suppliersList, { filters: ['active'], groupBy: null, search: t ? { field: 'all', text: t } : null, sort: { field: 'name', dir: 'asc' }, offset: 0, limit: 8, groupKey: null });
    return { options: (q.data?.rows ?? []).map((s) => ({ value: s.id, label: s.name })), loading: q.isPending };
  },
};

function editLine(line: BillLine, patch: Partial<BillLine>): BillLine {
  if (line.historicalTtc !== undefined && !Object.hasOwn(patch, 'total')) {
    const vat = parseMoney(patch.vat ?? '');
    if (vat === null) return { ...line, ...patch };
    return { ...line, ...patch, total: money(line.historicalTtc - vat), historicalTtc: undefined };
  }
  return { ...line, ...patch, ...(Object.hasOwn(patch, 'total') ? { historicalTtc: undefined } : {}) };
}
const field = (id: keyof Omit<BillDraft, 'seed' | 'lines' | 'supplier' | 'operation' | 'operationChosen'>, labelKey: LabelKey, widget: FieldDef<BillDraft, Bill>['widget']): FieldDef<BillDraft, Bill> => ({
  id,
  labelKey,
  widget,
  get: (d) => d[id],
  set: (d, v) => ({ ...d, [id]: v === null || v === undefined ? (widget === 'date' ? null : '') : v }),
});

function billForm(kind: 'invoice' | 'credit_note'): FormDef<Bill, BillDraft, BillLine> {
  return {
    key: `compta.bills.${kind}.form`,
    // a new bill: purchases.draft (bills.propose); an existing one: purchases.manage (bills.update)
    editNeeds: (r) => (r === null ? ['purchases.draft'] : ['purchases.manage']),
    createStub: kind === 'credit_note',
    useRecord(id) {
      const q = useOp(billsGet, { billId: id ?? NO_ID, withRevision: true }, { enabled: id !== null });
      return { data: q.data, isPending: q.isPending, error: q.error, refetch: () => void q.refetch() };
    },
    recordId: (r) => r.id,
    chatter: (r) => ({ recordType: 'supplier_invoice', recordId: r.id }),
    chatterWords: () =>
      kind === 'credit_note' ? { confirmed: b('creditStatus.confirmed'), rejected: b('creditStatus.rejected'), cancelled: b('creditStatus.cancelled') } : undefined,
    titleLabelKey: (r) => (r?.kind === 'opening' ? b('opening') : (r?.kind ?? kind) === 'credit_note' ? b('creditSubtitle') : b('subtitle')),
    title: (r) => (r ? billNumber(r) : null),
    useDefaults(r) {
      const [params] = useSearchParams();
      const inboxItemId = params.get('inboxItem');
      return !r && kind === 'invoice' && inboxItemId ? { inboxItemId } : null;
    },
    toDraft: (r) => billDraft(r),
    validate(d) {
      const e: Record<string, 'required' | 'invalidAmount' | 'invalidNumber'> = {};
      if (!d.supplier) e.supplier = 'required';
      if (d.total.trim() && parseMoney(d.total) === null) e.total = 'invalidAmount';
      if (invalidVat(d)) e.vat = 'invalidAmount';
      if (d.lines.some(invalidQuantity)) e.lines = 'invalidNumber';
      if (d.lines.some(invalidVat)) e.lines = 'invalidAmount';
      return e;
    },
    save: (client, d, rec) => saveBill(client, d, rec, kind),
    saveErrorKeys: { invalid_event: b('errors.maybeSaved'), already_decided: b('sourceChanged'), hr_gate_blocked: b('sourceChanged'), not_ready: b('sourceChanged') },
    saveErrorText: (e) => (e instanceof BillLinesLockedError ? i18n.t('bills.errors.linesLocked', { ns: 'compta' }) : null),
    savedKey: (d, rec) => rec ? null : b(d.inboxItemId ? 'sourceAttached' : 'createdSansPiece'),
    canEdit: (r) => r === null || r.status === 'proposed' || r.status === 'needs_check',
    status: (r) => (r === null || r.status === 'proposed' || r.status === 'needs_check' ? 'draft' : r.status),
    steps: [
      { id: 'draft', labelKey: b('steps.draft') },
      { id: 'confirmed', labelKey: b(kind === 'credit_note' ? 'creditStatus.confirmed' : 'steps.confirmed') },
    ],
    extraSteps: [
      { id: 'rejected', labelKey: b(kind === 'credit_note' ? 'creditStatus.rejected' : 'steps.rejected') },
      { id: 'cancelled', labelKey: b(kind === 'credit_note' ? 'creditStatus.cancelled' : 'steps.cancelled') },
    ],
    banner: billBanner,
    // VAT 2026: a bill dated from 2026 with a 7 % / 14 % line, warning only (confirmation is not refused here)
    // FW2 (MOS-UX-007 / 016): a number already posted for this supplier, with the bill and the way out
    // 1615: what was withheld in excess once a credit note is there
    notice: withVatNotice<Bill>(BillSources, withVatNotice<Bill>(BillWithheldExcess, withVatNotice<Bill>(BillDuplicateNotice, SupplierBillRetiredNotice))),
    // L6: the supplier payments that pay this bill
    smartButtons: (r) => {
      const buttons: SmartButton[] = paymentsButton(r.payments, { base: SUPPLIER_PAYMENT_PATH, partner: r.supplierName, needs: NEEDS.supplierPayments, oneKey: b('smart.payment'), manyKey: b('smart.payments') });
      if (r.inboxItemId) buttons.push({
        id: 'inbox', labelKey: b('sourceDocument'), count: null, icon: 'document', fit: true,
        to: `/a/inbox/boite?item=${encodeURIComponent(r.inboxItemId)}`, needs: ['inbox.view'],
      });
      return buttons;
    },
    actions: billActions,
    gear: (r) => [
      // a draft has the field; a confirmed bill is corrected here while nothing relies on it (the server checks)
      ...(r?.kind === 'invoice' && r.status === 'confirmed' && r.payments.every((p) => p.released) ? [a('fiscal', { labelKey: 'compta:money.fiscal.nature', needs: MANAGE, dialog: PurchaseFiscalDialog })] : []),
      ...(r?.payments.some(p => !p.released) ? [releaseAction] : []),
    ],
    left: [
      { id: 'supplier', labelKey: b('fields.supplier'), widget: 'many2one', opens: 'supplier', required: true, get: (d) => d.supplier, set: (d, v) => ({ ...d, supplier: (v as Option | null) ?? null, ...(d.operationChosen || (v as Option | null)?.value === d.supplier?.value ? {} : { operation: '' as const }) }), source: suppliers },
      // FW2 (MOS-UX-007): a number already used for this supplier is said while it is typed
      { ...field('supplierRef', b('fields.reference'), 'char'), hintAlways: true, useHint: (d, r) => useDuplicateRefHint(d, r, kind) },
      {
        id: 'file',
        labelKey: b('fields.file'),
        hidden: (r) => r?.kind === 'opening' && !r.photoPath,
        widget: 'char',
        get: (d, r) => i18n.t(r?.photoPath ? 'bills.fileAttached' : d.inboxItemId ? 'bills.sourcePending' : 'bills.sansPiece', { ns: 'compta' }),
        readOnly: () => true,
      },
      // 1614: read by the VAT withholding rule when the bill is paid
      ...(kind === 'invoice' ? [{
        id: 'operation',
        labelKey: 'compta:money.fiscal.nature',
        widget: 'selection',
        needs: MANAGE,
        hidden: (r) => r !== null && r.kind !== 'invoice',
        get: (d) => d.operation,
        set: (d, v) => {
          const operation = (OPERATIONS as readonly unknown[]).includes(v) ? (v as Operation) : '' as const;
          return { ...d, operation, operationChosen: operation !== '' };
        },
        useOptions: () => OPERATIONS.map((value) => ({ value, label: i18n.t(`money.fiscal.${value}`, { ns: 'compta' }) })),
        hintAlways: true,
        useHint: (d, r) => (!d.operation && (r === null || r.status === 'proposed' || r.status === 'needs_check') ? i18n.t('money.fiscal.natureHint', { ns: 'compta' }) : null),
      } satisfies FieldDef<BillDraft, Bill>] : []),
    ],
    right: [
      { ...field('invoiceDate', b('fields.invoiceDate'), 'date'), hintAlways: true, useHint: invoiceDateHint },
      field('dueDate', b('fields.dueDate'), 'date'),
      // F010: not typed = follows the lines (a VAT-rate change moves it); typing a figure keeps it, clearing the box gives it back
      { ...field('total', b('fields.total'), 'money'), hidden: (r) => r?.kind === 'opening', get: (d) => billPrintedTotal(d), set: (d, v) => ({ ...d, total: String(v ?? ''), totalAuto: false }) },
      { ...field('vat', b('fields.vat'), 'money'), hidden: (r) => r?.kind === 'opening', get: (d) => billPrintedVat(d), set: (d, v) => ({ ...d, vat: String(v ?? ''), vatAuto: false }), hintAlways: true, useHint: (_d, r) => r ? null : i18n.t('bills.fields.printedVat', { ns: 'compta' }) },
      { id: 'open', labelKey: b('fields.open'), widget: 'money', get: (_d, r) => r?.openCentimes ?? null, readOnly: () => true, hidden: (r) => r === null || r.status !== 'confirmed' || r.openCentimes === null },
      {
        id: 'overdue',
        labelKey: b('fields.overdue'),
        widget: 'char',
        get: (_d, r) => (r?.overdueDays ? i18n.t('factures.overdueDays', { ns: 'compta', count: r.overdueDays }) : null),
        readOnly: () => true,
        hidden: (r) => r === null || r.overdueDays === null || r.overdueDays <= 0,
      },
    ],
    tabs: [
      { id: 'lines', labelKey: b('tabLines'), totalsOnlyLabel: (r) => r?.kind === 'opening' ? b('opening') : null },
      { id: 'entries', labelKey: 'ventes:factureForm.tabEntries', stub: true },
      { id: 'other', labelKey: 'ventes:factureForm.tabOther', stub: true },
    ],
    lines: {
      get: (d) => d.lines,
      // an emptied printed box (not typed any more) goes back to following the lines once a line is edited
      set: (d, lines) => ({ ...d, lines, totalAuto: d.totalAuto || d.total.trim() === '', vatAuto: d.vatAuto || d.vat.trim() === '' }),
      key: (l) => l.key,
      newLine: () => ({ key: `new-${++lineSeq}`, description: '', qty: '', total: '', vatRateBp: null, vat: '' }),
      stubLinks: [],
      // B1: a line with an item (from a purchase order / receipt) is not edited in place: its match would be lost
      lineReadOnly: (l) => Boolean(l.itemId) || l.locked === true,
      columns: [
        { id: 'description', labelKey: b('line.description'), widget: 'char', get: (l) => l.description, set: (l, v) => editLine(l, { description: String(v ?? '') }) },
        { id: 'qty', labelKey: b('line.qty'), widget: 'number', width: 93, get: (l) => l.qty, set: (l, v) => editLine(l, { qty: String(v ?? '') }) },
        {
          id: 'total',
          labelKey: b('line.total'),
          widget: 'money',
          width: 120,
          get: (l) => l.total,
          set: (l, v) => {
            const nextTotal = String(v ?? '');
            if (l.inclusiveTtc !== undefined) l = { ...l, inclusiveTtc: undefined };
            if (l.vatManual) return editLine(l, { total: nextTotal });
            const ht = parseMoney(nextTotal);
            const nextVat =
              ht !== null && l.vatRateBp !== null && l.vatRateBp !== ''
                ? money(computeLineVat(ht, Number(l.vatRateBp)))
                : nextTotal.trim() === ''
                  ? ''
                  : l.vat;
            return editLine(l, { total: nextTotal, vat: nextVat });
          },
        },
        {
          id: 'rate',
          labelKey: b('line.rate'),
          widget: 'selection',
          width: 126,
          get: (l) => l.vatRateBp,
          set: (l, v) => {
            const nextRate = (v as string | null) ?? null;
            // F010: a stored line with no VAT split is a TTC (the assistant drafts them so): choosing a rate splits that same
            // TTC (HT = round(TTC x 10000 / (10000 + rate)), VAT = TTC - HT); the line total does not move.
            const ttcBase = l.historicalTtc ?? l.inclusiveTtc;
            if (ttcBase !== undefined && nextRate !== null && nextRate !== '') {
              const htC = Math.round((ttcBase * 10_000) / (10_000 + Number(nextRate)));
              return { ...l, vatRateBp: nextRate, total: money(htC), vat: money(ttcBase - htC), vatManual: false, historicalTtc: undefined, inclusiveTtc: ttcBase };
            }
            const ht = parseMoney(l.total);
            const nextVat = nextRate !== null && nextRate !== '' && ht !== null ? money(computeLineVat(ht, Number(nextRate))) : '';
            return editLine(l, { vatRateBp: nextRate, vat: nextVat, vatManual: false });
          },
          useOptions: useVatOptions,
        },
        {
          id: 'vat',
          labelKey: b('line.vat'),
          nonnegativePrice: true,
          widget: 'money',
          width: 106,
          get: (l) => l.vat,
          set: (l, v) => {
            const nextVat = String(v ?? '');
            return editLine({ ...l, inclusiveTtc: undefined }, { vat: nextVat, vatManual: nextVat.trim() !== '' });
          },
        },
        { id: 'ttc', labelKey: b('line.ttc'), widget: 'amount', width: 112, get: (l) => lineTtcCentimes(l) },
      ],
    },
    // Live HT / TVA / TTC summary on new & open drafts (falling back to printed server totals), then payments and due
    totals(r, d) {
      const rows: { labelKey: LabelKey; centimes: number; big?: boolean; text?: string; due?: boolean }[] = [];
      const editable = r === null || r.status === 'proposed' || r.status === 'needs_check';
      const lineSum = editable && d ? billLinesSummary(d.lines) : null;
      const typedTotal = editable && d && !d.totalAuto ? parseMoney(d.total) : null;
      const typedVat = editable && d && !d.vatAuto ? parseMoney(d.vat) : null;
      const ttc = lineSum ? lineSum.ttcCentimes : typedTotal !== null ? typedTotal : (r?.totalCentimes ?? null);
      const vat = lineSum && lineSum.hasVat ? lineSum.vatCentimes : typedVat !== null ? typedVat : (r?.vatCentimes ?? null);
      const ht = lineSum ? lineSum.htCentimes : ttc !== null && vat !== null ? ttc - vat : null;
      if (r?.kind === 'opening') {
        if (r.totalCentimes !== null) rows.push({ labelKey: b('opening'), centimes: r.totalCentimes, big: true });
      } else {
        if (ht !== null) rows.push({ labelKey: b('totals.ht'), centimes: ht });
        if (vat !== null) rows.push({ labelKey: b('totals.vat'), centimes: vat });
        if (ttc !== null) rows.push({ labelKey: b('totals.total'), centimes: ttc, big: true });
      }
      if (r) {
        for (const p of r.payments.filter((x) => !x.released)) rows.push({ labelKey: b('totals.paidOn'), centimes: p.amountCentimes, text: i18n.t('bills.totals.paidOn', { ns: 'compta', date: formatDateValue(p.paidOn) }) });
        if (r.status === 'confirmed' && r.openCentimes !== null) rows.push({ labelKey: b('totals.due'), centimes: r.openCentimes, due: true });
      }
      return rows;
    },
  };
}

export const BILL_FORM = billForm('invoice');
export const REFUND_FORM = billForm('credit_note');

// ---- suppliers (C-18): the partner list and form, on the suppliers ops -------------------------------

type SupplierRow = OpOutput<typeof suppliersList>['rows'][number];
export type Supplier = NonNullable<OpOutput<typeof suppliersGet>>;

export const FOURNISSEURS_LIST = defineList({
  op: suppliersList,
  key: 'compta.fournisseurs.list',
  rowId: (r: SupplierRow) => r.id,
  columns: [
    { id: 'name', labelKey: 'ventes:clients.columns.name', widget: 'text', value: (r: SupplierRow) => r.name, sort: 'name', grow: true },
    { id: 'phone', labelKey: 'ventes:clients.columns.phone', widget: 'phone', value: (r: SupplierRow) => r.phone, optional: 'show', width: 150 },
    { id: 'ice', labelKey: 'ventes:clientForm.ice', widget: 'text', value: (r: SupplierRow) => r.ice, optional: 'show', width: 160 },
    { id: 'city', labelKey: 'ventes:clients.columns.city', widget: 'text', value: (r: SupplierRow) => r.city, sort: 'city', optional: 'show', width: 150 },
  ],
  search: {
    filters: [{ id: 'archived', labelKey: 'ventes:clients.filters.archived', group: 1 }],
    implicitFilters: [{ id: 'active', unless: ['archived'] }],
    groupBys: [{ id: 'city', labelKey: 'ventes:clients.groupBy.city' }],
    // GA-06: Enter searches the first field: name, phone, ICE or city (accents ignored, the server's 'all')
    searchFields: [
      { id: 'all', labelKey: 'ventes:clients.search.all' },
      { id: 'name', labelKey: 'ventes:clients.search.name' },
      { id: 'phone', labelKey: 'ventes:clients.search.phone' },
      { id: 'city', labelKey: 'ventes:clients.search.city' },
      { id: 'ice', labelKey: 'ventes:clients.search.ice' },
    ],
    defaultFilters: [],
    maxGroupBys: 1,
  },
  sortFields: ['name', 'city'],
  defaultSort: { field: 'name', dir: 'asc' },
  pageSize: 80,
  selectionActions: [],
  actionMenu: [],
  createStub: false,
  importTarget: 'suppliers',
  emptyActions: true,
  createNeeds: ['partners.edit'],
});

export const FOURNISSEURS_KANBAN = defineKanban({
  list: FOURNISSEURS_LIST,
  title: (r: SupplierRow) => r.name,
  subtitle: (r: SupplierRow) => (r.city ? i18n.t('clients.kanbanSub', { ns: 'ventes', city: r.city }) : ''),
  picture: () => 'company',
  initials: true,
  // GA-11: grouped by city, the cities come folded (as the customers)
  foldedGroups: true,
});

type SupplierDraft = CustomerDraft & {
  taxCertificateDate: string | null;
  taxCertificateChange: CertificateChange | null;
  originalCertificateDate: string | null;
};

const certificateDates = (d: SupplierDraft, rec: Supplier | null): CertificateDates => ({
  saved: rec ? rec.taxCertificateDate : d.originalCertificateDate, typed: d.taxCertificateDate, wasRecorded: rec?.taxCertificateWasRecorded === true,
});

/** « Attestation valable jusqu'au … »: the last valid day (the server's date is the first expired one), for the saved date only. */
function certificateValidText(d: SupplierDraft, rec: Supplier | null): string | null {
  if (!rec?.taxCertificateExpiresOn || rec.taxCertificateStatus !== 'valid' || d.taxCertificateDate !== rec.taxCertificateDate) return null;
  const last = new Date(`${rec.taxCertificateExpiresOn}T00:00:00Z`);
  last.setUTCDate(last.getUTCDate() - 1);
  return i18n.t('supplierCertificate.validUntil', { ns: 'compta', date: formatDateValue(last.toISOString().slice(0, 10)) });
}

function supplierDraft(rec: Supplier | null): SupplierDraft {
  return {
    kind: rec && !rec.isCompany ? 'individual' : 'company',
    taxCertificateDate: rec?.taxCertificateDate ?? null,
    originalCertificateDate: rec?.taxCertificateDate ?? null,
    taxCertificateChange: null,
    name: rec?.name ?? '',
    legalName: rec?.legalName ?? '',
    ice: rec?.ice ?? '',
    taxId: rec?.taxId ?? '',
    tradeRegister: rec?.tradeRegister ?? '',
    tradeRegisterCity: rec?.tradeRegisterCity ?? '',
    professionalTax: rec?.professionalTax ?? '',
    address: rec?.address ?? '',
    city: rec?.city ?? '',
    phone: rec?.phone ?? '',
    paymentTermsDays: rec?.paymentTermsDays === null || rec?.paymentTermsDays === undefined ? '' : String(rec.paymentTermsDays),
  };
}

/** The customer form's fields and Checker rules, on the supplier ops (suppliers.get / create / update). */
export async function saveSupplier(client: ApiClient, d: SupplierDraft, rec: Supplier | null): Promise<string> {
  if (!rec) {
    const input = createInput(d);
    if (d.taxCertificateDate !== null) input.legal.taxCertificateDate = d.taxCertificateDate;
    return (await client.callOp(suppliersCreate, input)).id;
  }
  const fields = changedFields(d, rec as never);
  if (d.taxCertificateDate !== rec.taxCertificateDate) {
    fields.taxCertificateDate = d.taxCertificateDate;
    if (d.taxCertificateChange) fields.taxCertificateChange = d.taxCertificateChange;
  }
  if (Object.keys(fields).length > 0) await client.callOp(suppliersUpdate, { supplierId: rec.id, fields });
  return rec.id;
}

/**
 * "Achats N" / "Factures N" from the server (null without purchases.view: not drawn). L7: Achats opens the
 * purchase orders of every state (Achats › Demandes de prix) on purchase_orders.list's supplier search;
 * Factures the supplier's bills (bills.list supplier search).
 */
export function supplierSmartButtons(r: Supplier): SmartButton[] {
  return [
    ...(r.purchaseOrderCount !== null ? [{ id: 'purchases', labelKey: b('smart.purchases'), count: r.purchaseOrderCount, icon: 'sales' as const, to: listWith(PURCHASE_ORDER_LIST_PATH, 'supplier', r.name), needs: NEEDS.purchases }] : []),
    ...(r.billCount !== null ? [{ id: 'bills', labelKey: b('smart.bills'), count: r.billCount, icon: 'invoice' as const, to: listWith(BILL_PATH, 'supplier', r.name), needs: NEEDS.purchases }] : []),
  ];
}

export function supplierFormDef(base: FormDef<never, CustomerDraft>): FormDef<Supplier, SupplierDraft> {
  const shared = base as unknown as FormDef<Supplier, SupplierDraft>;
  return {
    ...shared,
    key: 'compta.fournisseurs.form',
    tabs: [],
    useRecord(id) {
      const q = useOp(suppliersGet, { supplierId: id ?? NO_ID, withFiscal: true }, { enabled: id !== null });
      return { data: q.data, isPending: q.isPending, error: q.error, refetch: () => void q.refetch() };
    },
    banner: (r) => (r.checkStatus === 'waiting' ? { tone: 'warning', labelKey: 'ventes:clientForm.check.waiting' } : r.checkStatus === 'rejected' ? { tone: 'danger', labelKey: 'ventes:clientForm.check.rejected' } : null),
    // The customer notice (credit holds, sales terms, email preferences) needs a customer ID: replaced.
    notice: SupplierCertificateNotice,
    right: [
      ...shared.right,
      {
        id: 'taxCertificateDate',
        labelKey: 'compta:supplierCertificate.date',
        widget: 'date',
        get: (d) => d.taxCertificateDate,
        set: (d, value) => ({ ...d, taxCertificateDate: typeof value === 'string' ? value : null, taxCertificateChange: null }),
        hintAlways: true,
        useHint: (d, r) => certificateValidText(d, r),
      },
      {
        id: 'taxCertificateChange',
        labelKey: 'compta:supplierCertificate.change',
        widget: 'selection',
        get: (d) => d.taxCertificateChange,
        set: (d, value) => ({ ...d, taxCertificateChange: asChange(value) }),
        useHidden: (d, r) => !changeNeeded(certificateDates(d, r)),
        useOptions: (d) => changeOptions({ saved: d.originalCertificateDate, typed: d.taxCertificateDate, wasRecorded: false }, (value) => i18n.t(`supplierCertificate.${value}`, { ns: 'compta' })),
      },
    ],
    validate(d, rec) {
      const errors = shared.validate(d, rec);
      if (changeMissing(certificateDates(d, rec), d.taxCertificateChange)) errors.taxCertificateChange = 'required';
      return errors;
    },
    smartButtons: supplierSmartButtons,
    chatter: (r) => ({ recordType: 'supplier', recordId: r.id }),
    toDraft: supplierDraft,
    duplicate: duplicatePartner,
    save: saveSupplier,
    saveErrorKeys: {
      ...shared.saveErrorKeys,
      duplicate_partner: 'compta:supplierForm.errors.duplicate_partner',
      invalid_event: 'compta:supplierForm.errors.invalid_event',
      arf_change_reason_required: 'compta:supplierCertificate.reasonRequired',
    },
    savedKey: (d, rec) => (!rec ? 'compta:supplierForm.createdToChecker' : touchesLegal(changedFields(d, rec as never)) ? 'compta:supplierForm.savedToChecker' : null),
    gear(r) {
      if (!r) return [];
      return partnerGear(r, (c, x) => c.callOp(suppliersUpdate, { supplierId: x.id, fields: { active: !r.active } }));
    },
  };
}
