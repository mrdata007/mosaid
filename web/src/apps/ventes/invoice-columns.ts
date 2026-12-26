// The pills and columns of an invoice, one definition for Ventes and Comptabilité (UI audit round 2, H7).
import type { invoicesList, OpOutput } from '@erp/contract';
import { i18n } from '../../i18n';
import type { Status } from '../../mosaid/Shape';
import type { BadgeTone, ColumnDef } from '../../views/list/types';
import { formatDateValue } from '../../views/list/widgets';
import type { LabelKey } from '../registry';
import { DEPOSIT_TAG } from './deposit-tag';

const f = (s: string) => `compta:factures.${s}` as LabelKey;
type Badge = { tone: BadgeTone; s: Status; labelKey: LabelKey };

/** C-10 Statut pill: Brouillon info, Comptabilisé success, Annulé grey. */
export const INVOICE_STATUS: Record<string, Badge> = {
  draft: { tone: 'info', s: 'draft', labelKey: f('status.draft') },
  posted: { tone: 'success', s: 'ok', labelKey: f('status.posted') },
  opening: { tone: 'neutral', s: 'info', labelKey: f('status.opening') },
  cancelled: { tone: 'neutral', s: 'danger', labelKey: f('status.cancelled') },
};

/** The Statut pill of a row: on an avoir (masculine) the words agree with it. */
function statusBadge(r: { kind?: string; status: string }, list: 'invoices' | 'credit_notes'): Badge | null {
  const badge = INVOICE_STATUS[r.kind === 'opening' ? 'opening' : r.status] ?? null;
  // a group header (group-label.ts) asks with the status alone: the list says what it holds
  return badge && (r.kind ?? (list === 'credit_notes' ? 'credit_note' : 'invoice')) === 'credit_note' && (r.status === 'posted' || r.status === 'cancelled') ? { ...badge, labelKey: f(`creditStatus.${r.status}`) } : badge;
}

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

/** Customer invoices, or the credit notes (no remaining balance of their own). */
export function invoiceColumns(kind: 'invoices' | 'credit_notes'): ColumnDef<InvoiceRow>[] {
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
    { id: 'invoiceDate', labelKey: 'compta:journal.date', widget: 'date', value: (r) => r.invoiceDate, sort: 'date', optional: 'show', sayUnder: true, width: 128, info: draftRow },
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
    { id: 'status', labelKey: f('columns.status'), widget: 'badge', value: (r) => (r.kind === 'opening' ? 'opening' : r.status), badge: (r) => statusBadge(r, kind), sort: 'status', optional: 'show', phoneWidth: 104, width: 150 },
  ];
  // Credit notes are applied to the original invoice. The API only supplies
  // a remaining balance for invoices and opening entries.
  return kind === 'credit_notes' ? columns.filter((c) => c.id !== 'open') : columns;
}
