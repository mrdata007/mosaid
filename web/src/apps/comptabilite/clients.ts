// Comptabilité › Clients: Factures clients (C-10), Notes de crédit (C-13), Paiements (C-15) and, for the
// Fournisseurs menu, Paiements fournisseurs (C-24). Invoices are the same records as Ventes (invoices.list /
// invoices.get; the form is Ventes' FACTURE_FORM, with "Enregistrer un paiement" and "Annuler le lettrage").
// Payment figures (open amount, Paiement pill, "il y a N jours") are the server's (app.document_open) and null
// without payments.view: nothing is drawn then, never a 0. Payments: payments.list / get (+ supplier twins),
// status moves (deposited / cleared / bounced / cancelled) and allocation of the free amount, each with the PIN
// and one event id per dialog (money.tsx).
import { JournalFilters } from './JournalFilters';
import { invoicesList, paymentsGet, paymentsList, supplierPaymentsGet, supplierPaymentsList, type OpOutput } from '@erp/contract';
import { useOp } from '../../api/query';
import { i18n } from '../../i18n';
import { formatMoney } from '../../i18n/format';
import type { FormAction, FormDef, SmartButton } from '../../views/form/types';
import { BILL_PATH, CUSTOMER_PATH, listWith, NEEDS, recordPath, SUPPLIER_PATH } from '../ventes/links';
import { DEPOSIT_TAG } from '../ventes/deposit-tag';
import { codeGroups } from '../../views/list/group-label';
import { defineList, type BadgeTone, type ColumnDef } from '../../views/list/types';
import { formatDateValue } from '../../views/list/widgets';
import type { Status } from '../../mosaid/Shape';
import type { LabelKey } from '../registry';
import { NewCustomerPaymentDialog, NewSupplierPaymentDialog } from './payment.new';
import { EndorseDialog, ProtestDialog, ReturnEndorsementDialog, SettleBouncedDialog } from './follow-up';
import { CustomerAllocateDialog, freeOf, statusDialogFor, statusMoves, SupplierAllocateDialog, type Direction } from './money';

const f = (s: string) => `compta:factures.${s}` as LabelKey;
const p = (s: string) => `compta:paiements.${s}` as LabelKey;
type Badge = { tone: BadgeTone; s: Status; labelKey: LabelKey };
/** Comptabilité › Factures clients (a payment's invoices; sales.view). */
const FACTURES_PATH = '/a/comptabilite/factures';
/** The list asks for totals.openingCentimes (opt-in: a tab on an older bundle keeps the old totals shape). */
const OPENING_INPUT = { withOpening: true } as const;
const withOpening = () => OPENING_INPUT;
const PAYMENT_PATH = '/a/comptabilite/paiements';
const SUPPLIER_PAYMENT_PATH = '/a/comptabilite/paiements-fournisseurs';

/** C-10 Statut pill: Brouillon info, Comptabilisé success, Annulé grey. */
export const INVOICE_STATUS: Record<string, Badge> = {
  draft: { tone: 'info', s: 'draft', labelKey: f('status.draft') },
  posted: { tone: 'success', s: 'ok', labelKey: f('status.posted') },
  opening: { tone: 'neutral', s: 'info', labelKey: f('status.opening') },
  cancelled: { tone: 'neutral', s: 'danger', labelKey: f('status.cancelled') },
};

/** C-10 Paiement pill: Non payées danger; Partiellement réglé / En paiement warning; Payé success. */
export const PAYMENT_PILL: Record<string, Badge> = {
  not_paid: { tone: 'danger', s: 'danger', labelKey: f('paymentState.not_paid') },
  partial: { tone: 'warning', s: 'info', labelKey: f('paymentState.partial') },
  in_payment: { tone: 'warning', s: 'info', labelKey: f('paymentState.in_payment') },
  paid: { tone: 'success', s: 'ok', labelKey: f('paymentState.paid') },
  // FIN-04: settled by credit notes only, nothing paid
  credited: { tone: 'neutral', s: 'ok', labelKey: f('paymentState.credited') },
};

type InvoiceRow = OpOutput<typeof invoicesList>['rows'][number];

/** "il y a N jours" (red) while something is owed past the due date; else the due date; nothing without a date. */
export function dueCell(r: { dueDate: string | null; overdueDays: number | null }): string | null {
  if (r.overdueDays !== null && r.overdueDays > 0) return i18n.t('factures.overdueDays', { ns: 'compta', count: r.overdueDays });
  return r.dueDate ? formatDateValue(r.dueDate) : null;
}
const late = (r: { overdueDays: number | null }) => r.overdueDays !== null && r.overdueDays > 0;

/**
 * G6 Avoirs: the server's payment state (app.document_open) only covers invoices and openings, so a credit note always
 * came back null and the Paiement column was empty. A posted credit note is applied the moment it is posted (it is
 * subtracted from the invoice it corrects, app._document_open_rows "credits"): the pill says so. Draft / cancelled: none.
 */
export const paymentValue = (r: { kind: string; status: string; paymentState: string | null }): string | null => (r.kind === 'credit_note' ? (r.status === 'posted' ? 'applied' : null) : r.paymentState);
const APPLIED_PILL: Badge = { tone: 'success', s: 'ok', labelKey: f('paymentState.applied') };
export const paymentBadge = (r: { kind: string; status: string; paymentState: string | null }): Badge | null =>
  r.kind === 'credit_note' ? (r.status === 'posted' ? APPLIED_PILL : null) : r.paymentState === null ? null : (PAYMENT_PILL[r.paymentState] ?? null);

function invoicesListDef(kind: 'invoices' | 'credit_notes') {
  const draftRow = (r: InvoiceRow) => r.status === 'draft';
  const columns: ColumnDef<InvoiceRow>[] = [
    {
      id: 'number',
      labelKey: f('columns.number'),
      widget: 'text',
      value: (r) =>
        r.displayNumber ??
        r.openingRef ??
        (r.kind === 'opening' ? i18n.t('factures.opening', { ns: 'compta' }) : r.status === 'draft' ? i18n.t('factures.status.draft', { ns: 'compta' }) : '/'),
      sort: 'number',
      strong: true,
      width: 120,
      danger: late,
      info: draftRow,
    },
    { id: 'customer', labelKey: f('columns.customer'), widget: 'text', value: (r) => r.customerName, sort: 'customer', grow: true, info: draftRow },
    // 1568: the Facture d'acompte tag (invoices.list isDeposit), from the optional columns menu
    { id: 'type', labelKey: f('columns.type'), widget: 'badge', value: (r) => (r.isDeposit ? 'deposit' : null), badge: (r) => (r.isDeposit ? DEPOSIT_TAG : null), optional: 'hide', width: 150 },
    { id: 'invoiceDate', labelKey: 'compta:journal.date', widget: 'date', value: (r) => r.invoiceDate, sort: 'date', optional: 'show', width: 128, info: draftRow },
    { id: 'dueDate', labelKey: 'compta:journal.dueDate', widget: 'text', value: dueCell, sort: 'due', priority: 2, optional: 'show', width: 116, danger: late, info: draftRow },
    { id: 'activity', labelKey: f('columns.activity'), widget: 'text', value: () => null, optional: 'show', width: 63, stub: true },
    // BTP-007: an opening (imported balance) has one amount, VAT not split: no HT cell, out of the HT sum, in the Total sum
    { id: 'ht', labelKey: f('columns.ht'), widget: 'money', value: (r) => (r.kind === 'opening' ? null : r.htCentimes), priority: 4, optional: 'show', groupSum: 'htCentimes', width: 106, info: draftRow },
    { id: 'vat', labelKey: f('columns.vat'), widget: 'money', value: (r) => r.kind === 'opening' ? null : r.vatCentimes, optional: 'hide', width: 122, info: draftRow },
    { id: 'total', labelKey: f('columns.total'), widget: 'money', value: (r) => r.ttcCentimes, sort: 'total', groupSum: 'ttcCentimes', emphasis: true, optional: 'show', width: 116, info: draftRow },
    // D1: "Montant dû" shown by default on Factures clients (and forced on whenever unpaid / overdue filter is on)
    // so the footer due sum matches Accueil "Créances clients"; null without payments.view -> hidden.
    {
      id: 'open',
      labelKey: f('columns.open'),
      widget: 'money',
      value: (r) => r.openCentimes,
      groupSum: 'openCentimes',
      optional: kind === 'invoices' ? 'show' : 'hide',
      ...(kind === 'invoices' ? { showWhenFilter: ['unpaid', 'overdue'] as const } : {}),
      width: 122,
      needs: ['payments.view'],
    },
    { id: 'payment', singleLineBadge: true, labelKey: f('columns.payment'), widget: 'badge', value: paymentValue, badge: paymentBadge, optional: 'show', width: 158, needs: ['payments.view'] },
    // BTP-007: Paiement / Statut wide enough for "Partiellement réglée" / "Solde d'ouverture" with their shape (no clipped
    // pill); the dates and amounts give the room back, so the row is as wide as before
    { id: 'status', labelKey: f('columns.status'), widget: 'badge', value: (r) => (r.kind === 'opening' ? 'opening' : r.status), badge: (r) => (r.kind === 'opening' ? INVOICE_STATUS.opening : INVOICE_STATUS[r.status]) ?? null, sort: 'status', optional: 'show', phoneWidth: 104, width: 150 },
  ];
  return defineList({
    banner: JournalFilters,
    op: invoicesList,
    key: `compta.${kind}.list`,
    // the summary bar shows the opening balances apart (totals.openingCentimes, sent only when asked)
    useInput: withOpening,
    phoneCards: true,
    phoneOrder: ['customer', 'total', 'dueDate', 'payment', 'number', 'status', 'open'],
    phoneCompact: true,
    totalsOnly: 'posted',
    rowId: (r) => r.id,
    recordPreview: (r) => ({
      id: r.id, name: r.customerName, status: r.kind === 'opening' ? 'opening' : r.status,
      number: r.displayNumber ?? r.openingRef ?? (r.kind === 'opening' ? i18n.t('factures.opening', { ns: 'compta' }) : null),
      badge: paymentBadge(r),
    }),
    // Credit notes are applied to the original invoice. The API only supplies
    // a remaining balance for invoices and opening entries.
    columns: kind === 'credit_notes' ? columns.filter(c => c.id !== 'open') : columns,
    search: {
      // C-10: Mes factures — Brouillon · Comptabilisé · Annulé — À vérifier — Impayé · Payé · Retard
      filters: [
        { id: 'mine', labelKey: f('filters.mine'), group: 1 },
        { id: 'draft', labelKey: f('filters.draft'), group: 2 },
        { id: 'posted', labelKey: f('filters.posted'), group: 2 },
        { id: 'cancelled', labelKey: f('filters.cancelled'), group: 2 },
        { id: 'unpaid', labelKey: f('filters.unpaid'), group: 4 },
        { id: 'paid', labelKey: f('filters.paid'), group: 4 },
        { id: 'overdue', labelKey: f('filters.overdue'), group: 4 },
      ],
      groupBys: [
        { id: 'customer', labelKey: f('groupBy.customer') },
        { id: 'status', labelKey: f('groupBy.status') },
      ],
      searchFields: [
        { id: 'customer', labelKey: f('search.customer') },
        { id: 'number', labelKey: f('search.number') },
      ],
      defaultFilters: [],
      implicitFilters: [{ id: kind, unless: [] }],
      maxGroupBys: 1,
    },
    sortFields: ['date', 'due', 'number', 'customer', 'total', 'status'],
    defaultSort: { field: 'date', dir: 'desc' },
    pageSize: 80,
    // C-10 selection bar: Enregistrer un paiement · Imprimer · Actions (no batch op: replica build only)
    selectionActions: [
      { id: 'pay', labelKey: f('selection.pay'), stub: true },
      { id: 'print', labelKey: f('selection.print'), stub: true },
    ],
    actionMenu: [],
    // invoices are made from an order or delivery notes (Ventes V5); "Nouveau" / "Charger": no free-form create op
    createStub: true,
    // opening unpaid invoices (Excel import, plan T4)
    ...(kind === 'invoices' ? { importTarget: 'customer_open_items' as const } : {}),
  });
}

export const FACTURES_LIST = invoicesListDef('invoices');
export const AVOIRS_LIST = invoicesListDef('credit_notes');

// ---- payments (C-15 / C-24) -------------------------------------------------------------------------

type PaymentRow = OpOutput<typeof paymentsList>['rows'][number];
export type Payment = NonNullable<OpOutput<typeof paymentsGet>>;

/** C-15 Statut pill. */
export const PAYMENT_STATUS: Record<string, Badge> = {
  recorded: { tone: 'info', s: 'draft', labelKey: p('status.recorded') },
  deposited: { tone: 'info', s: 'info', labelKey: p('status.deposited') },
  cleared: { tone: 'success', s: 'ok', labelKey: p('status.cleared') },
  bounced: { tone: 'danger', s: 'danger', labelKey: p('status.bounced') },
  cancelled: { tone: 'neutral', s: 'danger', labelKey: p('status.cancelled') },
  // 1485: handed on to a supplier (a received paper) / the supplier payment made of it
  endorsed: { tone: 'neutral', s: 'info', labelKey: p('status.endorsed') },
};
/** Money we paid out is "Payé", never "Encaissé" (= received); every other status reads the same both ways. */
const SUPPLIER_PAYMENT_STATUS: Record<string, Badge> = {
  ...PAYMENT_STATUS,
  cleared: { tone: 'success', s: 'ok', labelKey: p('status.paidOut') },
};
const clearedKey = (direction: Direction) => (direction === 'in' ? 'cleared' : 'paidOut');

/** A payment's number as the database stores it (no printed form in payments.list: gaps C-15). */
export function paymentNumber(r: { number: number | null; year: number | null }): string {
  return r.number === null ? '/' : `${r.year ?? ''}/${String(r.number).padStart(4, '0')}`;
}

function paymentsListDef(direction: Direction) {
  const partnerKey = direction === 'in' ? p('columns.customer') : p('columns.supplier');
  const statuses = direction === 'in' ? PAYMENT_STATUS : SUPPLIER_PAYMENT_STATUS;
  return defineList({
    banner: JournalFilters,
    op: direction === 'in' ? paymentsList : supplierPaymentsList,
    key: `compta.paiements.${direction}.list`,
    groupLabel: codeGroups({ method: 'compta:money.method' }),
    phoneOrder: ['partner', 'amount', 'status', 'date', 'number', 'method', 'instrument'],
    phoneCompact: true,
    rowId: (r: PaymentRow) => r.id,
    columns: [
      { id: 'date', labelKey: p('columns.date'), widget: 'date', value: (r: PaymentRow) => r.paidOn, sort: 'date', width: 92 },
      { id: 'number', labelKey: p('columns.number'), widget: 'text', value: (r: PaymentRow) => paymentNumber(r), phoneWidth: 98, width: 130 },
      { id: 'journal', labelKey: p('columns.journal'), widget: 'text', value: () => null, width: 67, stub: true },
      { id: 'method', labelKey: p('columns.method'), widget: 'text', value: (r: PaymentRow) => i18n.t(`money.method.${r.method}`, { ns: 'compta' }), width: 141 },
      { id: 'partner', labelKey: partnerKey, widget: 'text', value: (r: PaymentRow) => r.partnerName, sort: 'partner', grow: true },
      { id: 'instrument', labelKey: p('columns.instrument'), widget: 'text', value: (r: PaymentRow) => r.instrumentNumber, optional: 'hide', width: 130 },
      { id: 'amount', labelKey: p('columns.amount'), widget: 'money', value: (r: PaymentRow) => r.amountCentimes, sort: 'amount', groupSum: 'ttcCentimes', groupSumLabelKey: p('columns.amount'), emphasis: true, phoneWidth: 96, width: 130 },
      { id: 'status', labelKey: p('columns.status'), widget: 'badge', value: (r: PaymentRow) => r.status, badge: (r: PaymentRow) => statuses[r.status] ?? null, sort: 'status', phoneWidth: 109, width: 132 },
    ],
    search: {
      filters: [
        { id: 'recorded', labelKey: p('filters.recorded'), group: 1 },
        { id: 'deposited', labelKey: p('filters.deposited'), group: 1 },
        { id: 'cleared', labelKey: p(`filters.${clearedKey(direction)}`), group: 1 },
        { id: 'bounced', labelKey: p('filters.bounced'), group: 1 },
        { id: 'cancelled', labelKey: p('filters.cancelled'), group: 1 },
        { id: 'endorsed', labelKey: p('filters.endorsed'), group: 1 },
        { id: 'cash', labelKey: 'compta:money.method.cash', group: 2 },
        { id: 'cheque', labelKey: 'compta:money.method.cheque', group: 2 },
        { id: 'transfer', labelKey: 'compta:money.method.transfer', group: 2 },
        { id: 'lcn', labelKey: 'compta:money.method.lcn', group: 2 },
      ],
      groupBys: [
        { id: 'partner', labelKey: partnerKey },
        { id: 'status', labelKey: p('columns.status') },
        { id: 'method', labelKey: p('columns.method') },
      ],
      searchFields: [
        { id: 'partner', labelKey: partnerKey },
        { id: 'number', labelKey: p('columns.number') },
      ],
      defaultFilters: [],
      maxGroupBys: 1,
    },
    sortFields: ['date', 'amount', 'partner', 'status'],
    defaultSort: { field: 'date', dir: 'desc' },
    pageSize: 80,
    selectionActions: [],
    actionMenu: [],
    // a payment is recorded from its invoice / bill ("Enregistrer un paiement") or, with "Nouveau", from the partner:
    // shared over several invoices or kept free as an advance (N4, payment.new.tsx)
    createStub: false,
    createDialog: direction === 'in' ? NewCustomerPaymentDialog : NewSupplierPaymentDialog,
    createNeeds: direction === 'in' ? ['payments.record', 'partners.view'] : ['supplier_payments.record', 'partners.view'],
    emptyHelp:
      direction === 'in'
        ? { titleKey: 'compta:listEmpty.customerPaymentsTitle', bodyKeys: ['compta:listEmpty.customerPaymentsHelp'] }
        : { titleKey: 'compta:listEmpty.supplierPaymentsTitle', bodyKeys: ['compta:listEmpty.supplierPaymentsHelp'] },
  });
}

export const PAIEMENTS_LIST = paymentsListDef('in');
export const PAIEMENTS_FOURNISSEURS_LIST = paymentsListDef('out');

export interface AllocationLine {
  key: string;
  document: string;
  amount: number;
  state: string;
}

interface PaymentDraft {
  lines: AllocationLine[];
}

const NO_ID = '00000000-0000-4000-8000-000000000000';

/**
 * C-15 "1 Facture" and L6: the customer / supplier of the payment, and the invoices / bills it pays (allocations
 * still in force): one opens it, several open the partner's invoices / bills. No link without the target's rights.
 */
export function paymentSmartButtons(direction: Direction, r: Payment): SmartButton[] {
  const inbound = direction === 'in';
  const out: SmartButton[] = [];
  if (r.partnerId)
    out.push(
      inbound
        ? { id: 'partner', labelKey: p('smart.customer'), count: null, icon: 'sales', fit: true, to: recordPath(CUSTOMER_PATH, r.partnerId), needs: NEEDS.customers }
        : { id: 'partner', labelKey: p('smart.supplier'), count: null, icon: 'sales', fit: true, to: recordPath(SUPPLIER_PATH, r.partnerId), needs: NEEDS.suppliers },
    );
  // 1485: an endorsed paper opens the supplier payment made of it, and that payment opens the paper it comes from
  const hand = r.followUp?.endorsement;
  if (hand) out.push({ id: 'endorsement', labelKey: p('smart.supplierPayment'), count: null, icon: 'sales', fit: true, to: recordPath(SUPPLIER_PAYMENT_PATH, hand.supplierPaymentId), needs: NEEDS.supplierPayments });
  const from = r.followUp?.endorsedFrom;
  if (from) out.push({ id: 'endorsedFrom', labelKey: p('smart.receivedPaper'), count: null, icon: 'sales', fit: true, to: recordPath(PAYMENT_PATH, from.paymentId), needs: NEEDS.payments });
  const settledBy = r.followUp?.settlement;
  if (settledBy?.effective) out.push({ id: 'settledBy', labelKey: p('smart.settledBy'), count: null, icon: 'sales', fit: true, to: recordPath(PAYMENT_PATH, settledBy.settledByPaymentId), needs: NEEDS.payments });
  const docs = [...new Set(r.allocations.filter((a) => !a.released).map((a) => a.documentId))];
  if (docs.length > 0) {
    const base = inbound ? FACTURES_PATH : BILL_PATH;
    const to = docs.length === 1 ? recordPath(base, docs[0]!) : r.partnerName ? listWith(base, inbound ? 'customer' : 'supplier', r.partnerName) : base;
    const one = docs.length === 1;
    out.push({ id: 'documents', labelKey: p(inbound ? (one ? 'smart.document' : 'smart.documents') : one ? 'smart.bill' : 'smart.bills'), count: docs.length, icon: 'invoice', to, needs: inbound ? NEEDS.sales : NEEDS.purchases });
  }
  return out;
}

/**
 * 1485: the follow-up buttons of a RECEIVED cheque / LCN, where « Marquer comme rejeté » is (money out has none):
 *   Endosser         a 'recorded' cheque / LCN (a deposited, cleared, bounced or cancelled one is never offered);
 *   Endossement retourné  an endorsed paper: the endorsee sent it back unpaid (it becomes bounced);
 *   Protêt           a bounced LCN with no protest yet and not paid since;
 *   Solder l'impayé  a bounced cheque / LCN not paid since.
 * Shown from the record in hand; the database refuses the same moves again (409) if it changed meanwhile.
 */
export function followUpActions(direction: Direction, r: Payment): FormAction<Payment>[] {
  if (direction !== 'in' || (r.method !== 'cheque' && r.method !== 'lcn')) return [];
  const paid = r.followUp?.settlement?.effective === true;
  const out: FormAction<Payment>[] = [];
  if (r.status === 'recorded') out.push({ id: 'endorse', labelKey: p('actions.endorse'), needs: ['payments.record', 'supplier_payments.record'], dialog: EndorseDialog });
  if (r.status === 'endorsed') out.push({ id: 'returnEndorsement', labelKey: p('actions.returnEndorsement'), needs: ['payments.record', 'supplier_payments.record'], destructive: true, dialog: ReturnEndorsementDialog });
  if (r.status === 'bounced' && r.method === 'lcn' && !r.followUp?.protest && !paid) out.push({ id: 'protest', labelKey: p('actions.protest'), needs: ['payments.record'], dialog: ProtestDialog });
  if (r.status === 'bounced' && !paid) out.push({ id: 'settle', labelKey: p('actions.settleBounced'), needs: ['payments.record'], dialog: SettleBouncedDialog });
  return out;
}

/** 1485: what followed this payment, in one plain line each (read-only fields of the form). */
export function followUpText(kind: 'endorsement' | 'endorsedFrom' | 'protest' | 'settlement' | 'settles', r: Payment | null | undefined): string | null {
  const u = r?.followUp;
  if (!u) return null;
  const d = (iso: string) => formatDateValue(iso);
  if (kind === 'endorsement' && u.endorsement) {
    const back = u.endorsement.returnedOn ? ` · ${i18n.t('paiements.endorsementReturned', { ns: 'compta', date: d(u.endorsement.returnedOn) })}` : '';
    return `${u.endorsement.supplierName} · ${d(u.endorsement.endorsedOn)} · ${paymentNumber({ number: u.endorsement.supplierPaymentNumber, year: u.endorsement.supplierPaymentYear })}${back}`;
  }
  if (kind === 'endorsedFrom' && u.endorsedFrom) {
    return `${u.endorsedFrom.customerName ?? ''} · ${d(u.endorsedFrom.endorsedOn)} · ${paymentNumber({ number: u.endorsedFrom.paymentNumber, year: u.endorsedFrom.paymentYear })}`;
  }
  if (kind === 'protest' && u.protest) {
    return `${d(u.protest.protestOn)} · ${i18n.t('paiements.protestCost', { ns: 'compta', amount: formatMoney(u.protest.costCentimes) })}`;
  }
  if (kind === 'settlement' && u.settlement) {
    const n = paymentNumber({ number: u.settlement.settledByNumber, year: u.settlement.settledByYear });
    return `${n} · ${d(u.settlement.settledOn)}${u.settlement.effective ? '' : ` · ${i18n.t('paiements.settlementVoid', { ns: 'compta' })}`}`;
  }
  if (kind === 'settles' && u.settles.length > 0) {
    return u.settles.map((s) => paymentNumber({ number: s.bouncedNumber, year: s.bouncedYear })).join(', ');
  }
  return null;
}

function paymentForm(direction: Direction): FormDef<Payment, PaymentDraft, AllocationLine> {
  const get = direction === 'in' ? paymentsGet : supplierPaymentsGet;
  const record = direction === 'in' ? 'payments.record' : 'supplier_payments.record';
  return {
    key: `compta.paiements.${direction}.form`,
    createStub: true,
    useRecord(id) {
      const q = useOp(get, { paymentId: id ?? NO_ID }, { enabled: id !== null });
      return { data: q.data, isPending: q.isPending, error: q.error, refetch: () => void q.refetch() };
    },
    recordId: (r) => r.id,
    title: (r) => (r ? paymentNumber(r) : null),
    toDraft: (r) => ({
      lines: (r?.allocations ?? []).map((a, i) => ({
        key: `${a.documentId}-${i}`,
        document: a.displayNumber ?? i18n.t('paiements.document', { ns: 'compta' }),
        amount: a.amountCentimes,
        state: i18n.t(a.released ? 'paiements.released' : 'paiements.live', { ns: 'compta' }),
      })),
    }),
    validate: () => ({}),
    save: () => Promise.reject(new Error('payments are changed by their status buttons only')),
    canEdit: () => false,
    status: (r) => r?.status ?? 'recorded',
    steps: [
      { id: 'recorded', labelKey: p('status.recorded') },
      { id: 'deposited', labelKey: p('status.deposited') },
      { id: 'cleared', labelKey: p(`status.${clearedKey(direction)}`) },
    ],
    extraSteps: [
      { id: 'bounced', labelKey: p('status.bounced') },
      { id: 'cancelled', labelKey: p('status.cancelled') },
      { id: 'endorsed', labelKey: p('status.endorsed') },
    ],
    actions(r) {
      if (!r) return [];
      // the big button is the next step: money in goes to the bank first (Déposé, then Encaissé), our own cheque is just cashed
      // by the supplier (Payé); a rejection or a cancellation never is
      const moves: FormAction<Payment>[] = statusMoves(r.method, r.status).map((s, i) => ({ id: `status-${s}`, labelKey: p(`actions.${s === 'cleared' ? clearedKey(direction) : s}`), needs: [record], dialog: statusDialogFor(direction, s), primary: direction === 'in' ? i === 0 && (s === 'deposited' || s === 'cleared') : s === 'cleared', destructive: s === 'bounced' || s === 'cancelled' }));
      // the free part of a payment still in force may pay an open invoice / bill
      const free = freeOf(r) > 0 && r.status !== 'bounced' && r.status !== 'cancelled';
      const allocate: FormAction<Payment>[] = free ? [{ id: 'allocate', labelKey: p('actions.allocate'), needs: [record], dialog: direction === 'in' ? CustomerAllocateDialog : SupplierAllocateDialog }] : [];
      return [...allocate, ...moves, ...followUpActions(direction, r)];
    },
    smartButtons: (r) => paymentSmartButtons(direction, r),
    left: [
      { id: 'type', labelKey: p('fields.type'), widget: 'char', get: () => i18n.t(direction === 'in' ? 'paiements.receive' : 'paiements.send', { ns: 'compta' }), readOnly: () => true },
      { id: 'partner', labelKey: direction === 'in' ? p('columns.customer') : p('columns.supplier'), widget: 'char', get: (_d, r) => r?.partnerName ?? null, readOnly: () => true },
      { id: 'amount', labelKey: p('fields.amount'), widget: 'money', get: (_d, r) => r?.amountCentimes ?? null, readOnly: () => true },
      { id: 'allocated', labelKey: p('fields.allocated'), widget: 'money', get: (_d, r) => r?.allocatedCentimes ?? null, readOnly: () => true },
      // 1601: the part of it given back to the customer (customer payments only; absent when none)
      { id: 'refunded', labelKey: p('fields.refunded'), widget: 'money', get: (_d, r) => r?.refundedCentimes ?? null, readOnly: () => true, hidden: (r) => !r?.refundedCentimes },
      { id: 'date', labelKey: p('fields.date'), widget: 'date', get: (_d, r) => r?.paidOn ?? null, readOnly: () => true },
      { id: 'memo', labelKey: p('fields.memo'), widget: 'char', get: (_d, r) => r?.note ?? null, readOnly: () => true },
    ],
    right: [
      { id: 'journal', labelKey: p('columns.journal'), widget: 'many2one', get: () => null, stub: true },
      { id: 'method', labelKey: p('columns.method'), widget: 'char', get: (_d, r) => (r ? i18n.t(`money.method.${r.method}`, { ns: 'compta' }) : null), readOnly: () => true },
      { id: 'instrument', labelKey: p('fields.instrument'), widget: 'char', get: (_d, r) => r?.instrumentNumber ?? null, readOnly: () => true, hidden: (r) => !r?.instrumentNumber },
      { id: 'bank', labelKey: p('fields.bank'), widget: 'char', get: (_d, r) => r?.bankName ?? null, readOnly: () => true, hidden: (r) => !r?.bankName },
      { id: 'drawer', labelKey: p('fields.drawer'), widget: 'char', get: (_d, r) => r?.drawerName ?? null, readOnly: () => true, hidden: (r) => !r?.drawerName },
      { id: 'dueDate', labelKey: p('fields.dueDate'), widget: 'date', get: (_d, r) => r?.dueDate ?? null, readOnly: () => true, hidden: (r) => !r?.dueDate },
      { id: 'rejectReason', labelKey: p('fields.rejectReason'), widget: 'char', get: (_d, r) => r?.rejectReason ?? null, readOnly: () => true, hidden: (r) => !r?.rejectReason },
      { id: 'endorsedTo', labelKey: p('fields.endorsedTo'), widget: 'char', get: (_d, r) => followUpText('endorsement', r), readOnly: () => true, hidden: (r) => !r?.followUp?.endorsement },
      { id: 'endorsedFrom', labelKey: p('fields.endorsedFrom'), widget: 'char', get: (_d, r) => followUpText('endorsedFrom', r), readOnly: () => true, hidden: (r) => !r?.followUp?.endorsedFrom },
      { id: 'protest', labelKey: p('fields.protest'), widget: 'char', get: (_d, r) => followUpText('protest', r), readOnly: () => true, hidden: (r) => !r?.followUp?.protest },
      { id: 'settledBy', labelKey: p('fields.settledBy'), widget: 'char', get: (_d, r) => followUpText('settlement', r), readOnly: () => true, hidden: (r) => !r?.followUp?.settlement },
      { id: 'settles', labelKey: p('fields.settles'), widget: 'char', get: (_d, r) => followUpText('settles', r), readOnly: () => true, hidden: (r) => !(r?.followUp?.settles.length) },
    ],
    // Mosaid: the allocations as lines (Odoo shows them only behind the "1 Facture" smart button)
    tabs: [{ id: 'allocations', labelKey: p('tabAllocations') }],
    lines: {
      get: (d) => d.lines,
      set: (d, lines) => ({ ...d, lines }),
      key: (l) => l.key,
      newLine: () => ({ key: 'none', document: '', amount: 0, state: '' }),
      stubLinks: [],
      columns: [
        { id: 'document', labelKey: p('line.document'), widget: 'char', get: (l) => l.document },
        { id: 'state', labelKey: p('line.state'), widget: 'char', width: 160, get: (l) => l.state },
        { id: 'amount', labelKey: p('line.amount'), widget: 'amount', width: 140, get: (l) => l.amount },
      ],
    },
    chatter: (r) => ({ recordType: 'payment', recordId: r.id }),
  };
}

export const PAIEMENT_FORM = paymentForm('in');
export const PAIEMENT_FOURNISSEUR_FORM = paymentForm('out');
