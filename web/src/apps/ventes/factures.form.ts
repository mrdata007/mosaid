// Customer invoice — record (catalogue C-11, comptabilite.md) as V5 needs it: opened from an order
// ("Créer une facture", smart button "Factures 1") or from the Factures clients list. Backed by invoices.get.
// Read-only: draft lines become editable when the API has invoices.update (A3b part 1); until then the draft
// is shown as the database made it. Buttons (draft): Confirmer = invoices.post (sales.post, PIN asked by the
// API client on pin_required), its two known refusals answered by their own plain-French dialogs —
// not_live (the company has not switched invoicing on) and check_required (first invoice of a customer:
// "Demander la vérification" = invoices.request_check) —; Aperçu = the server's PDF (draft mark, no
// number); Annuler = invoices.cancel_draft (sales.manage, asks first). Posted: Envoyer & Imprimer and
// Enregistrer un paiement are stubs (no e-mail; payments are the Comptabilité step); Avoir (sales.manage)
// opens the C-11 Avoir dialog: one draft credit note of the whole invoice (credit_notes.create with the
// invoices.get line ids). A credit note (C-13, "Note de crédit client", no Avoir) is confirmed by
// credit_notes.post (sales.post, PIN; its event id made once per page and credit note). Payment figures
// (openCentimes, paymentState, overdueDays) are null without payments.view: then nothing is drawn, never 0.
import { creditNotesPost, invoicesCancelDraft, invoicesGet, invoicesPost, invoicesRequestCheck, type OpOutput } from '@erp/contract';
import { useOp } from '../../api/query';
import { i18n } from '../../i18n';
import { formatNumber2 } from '../../i18n/format';
import type { FormAction, FormDef, Option, SmartButton } from '../../views/form/types';
import { NEEDS, ORDER_PATH, PAYMENT_PATH, paymentsButton, recordPath } from './links';
import { formatDateValue } from '../../views/list/widgets';
import type { LabelKey } from '../registry';
import { useCustomerBlock, useItemName, useUnitOptions, useVatOptions } from './devis.form';
import { CreditNoteDialog } from './factures.avoir';
import { InvoicePaymentDialog, InvoiceReleaseDialog } from '../comptabilite/money';

export type Invoice = NonNullable<OpOutput<typeof invoicesGet>>;

export interface InvoiceLine {
  key: string;
  item: Option | null;
  description: string;
  qty: string;
  unitId: string | null;
  price: string;
  vatRateBp: string;
  ht: number;
}

export interface InvoiceDraft {
  customer: Option | null;
  lines: InvoiceLine[];
}

const k = (s: string) => `ventes:factureForm.${s}` as LabelKey;

function toDraft(rec: Invoice | null): InvoiceDraft {
  if (!rec) return { customer: null, lines: [] };
  return {
    customer: { value: rec.customerId, label: rec.customerName },
    lines: rec.lines.map((l) => ({
      key: `${rec.id}-${l.position}`,
      item: l.itemId ? { value: l.itemId, label: '' } : null,
      description: l.description,
      qty: formatNumber2(Number(l.qty)),
      unitId: l.unitId,
      price: formatNumber2(l.unitPriceCentimes / 100),
      vatRateBp: String(l.vatRateBp),
      ht: l.htCentimes,
    })),
  };
}

const a = (id: string, extra: Partial<FormAction<Invoice>> = {}): FormAction<Invoice> => ({ id, labelKey: k(`actions.${id}`), ...extra });

const MANAGE = ['sales.manage'] as const;

/** Demander la vérification: the first invoice of a customer waits for the Checker (text.check). */
export const requestCheckAction: FormAction<Invoice> = a('requestCheck', {
  needs: MANAGE,
  doneKey: k('checkRequested'),
  run: (c, r) => c.callOp(invoicesRequestCheck, { invoiceId: r.id }),
});

/** Confirmer: numbers and posts the draft (PIN). */
export const postAction: FormAction<Invoice> = a('post', {
  primary: true,
  needs: ['sales.post'],
  doneKey: k('posted'),
  // posted by someone else meanwhile: show it as it now is
  reloadOnDecided: true,
  errorDialogs: {
    not_live: { titleKey: k('notLive.title'), bodyKey: k('notLive.body') },
    check_required: { titleKey: k('checkRequired.title'), bodyKey: k('checkRequired.body'), follow: requestCheckAction },
  },
  errorKeys: {
    missing_mentions: k('errors.missing_mentions'),
    delivery_required: k('errors.delivery_required'),
    insufficient_stock: k('errors.insufficient_stock'),
    backdated: k('errors.backdated'),
    invalid_date: k('errors.invalid_date'),
    over_invoiced: k('errors.over_invoiced'),
  },
  run: (c, r) => c.callOp(invoicesPost, { invoiceId: r.id, deliverLocationId: null }),
});

/** One event id per credit note while the page lives (credit_notes.post replays: the same id -> nothing posted twice). */
const creditPostEvents = new Map<string, string>();
const creditPostEvent = (id: string) => {
  let e = creditPostEvents.get(id);
  if (!e) creditPostEvents.set(id, (e = crypto.randomUUID()));
  return e;
};

/** Confirmer on a draft credit note: credit_notes.post (PIN). */
export const creditPostAction: FormAction<Invoice> = a('post', {
  primary: true,
  needs: ['sales.post'],
  doneKey: k('creditPosted'),
  reloadOnDecided: true,
  errorDialogs: {
    not_live: { titleKey: k('notLive.title'), bodyKey: k('notLive.body') },
  },
  errorKeys: {
    check_required: k('errors.check_required'),
    missing_mentions: k('errors.missing_mentions'),
    over_credit: k('errors.over_credit'),
    invalid_date: k('errors.invalid_date'),
    batch_required: k('errors.credit_batch_required'),
    invalid_event: k('errors.credit_invalid_event'),
  },
  run: (c, r) => c.callOp(creditNotesPost, { clientEventId: creditPostEvent(r.id), creditNoteId: r.id }),
});

/**
 * W3 "Enregistrer un paiement" (posted invoice with something owed, payments.record): payments.record with its
 * allocation to this invoice, PIN, one event id per dialog. Without payments.view the open amount is null and
 * the button is not drawn (nothing owed or not visible: no button, as Odoo hides it "En paiement").
 */
export const paymentAction: FormAction<Invoice> = a('payment', { primary: true, needs: ['payments.record'], dialog: InvoicePaymentDialog });

/** W3 "Annuler le lettrage" (C-11 payment popover; here in the gear): payments.release_allocation, PIN. */
export const releaseAction: FormAction<Invoice> = { id: 'release', labelKey: k('gear.release'), needs: ['payments.record'], dialog: InvoiceReleaseDialog };

/** Avoir (posted invoice): the C-11 dialog, then one draft credit note of the whole invoice. */
export const creditNoteAction: FormAction<Invoice> = a('creditNote', { needs: MANAGE, dialog: CreditNoteDialog });

/** Annuler (draft only): invoices.cancel_draft; its quantities are to invoice again on the order. */
export const cancelDraftAction: FormAction<Invoice> = a('cancel', {
  needs: MANAGE,
  confirm: { titleKey: k('cancelConfirm.title'), bodyKey: k('cancelConfirm.body'), confirmKey: k('cancelConfirm.confirm'), backKey: k('back'), values: (r) => ({ customer: r.customerName }) },
  reloadOnDecided: true,
  run: (c, r) => c.callOp(invoicesCancelDraft, { invoiceId: r.id }),
});

const preview = a('preview', { pdf: 'invoice' });

/** Ribbon of a posted invoice from the server's payment state (none when not paid or not visible). */
function ribbonOf(r: Invoice): { labelKey: LabelKey; tone: 'success' } | null {
  if (r.status !== 'posted' || r.paymentState === null || r.paymentState === 'not_paid') return null;
  return { labelKey: k(`ribbon.${r.paymentState}`), tone: 'success' };
}

/** Totals: the server's HT / VAT / TTC; then, with payments.view, the payments and "Montant dû" (never a 0 of ours). */
export function invoiceTotals(r: Invoice | null): { labelKey: LabelKey; centimes: number; big?: boolean; text?: string; due?: boolean }[] {
  if (!r) return [];
  const rows: { labelKey: LabelKey; centimes: number; big?: boolean; text?: string; due?: boolean }[] = [
    { labelKey: k('totals.ht'), centimes: r.htCentimes },
    { labelKey: k('totals.vat'), centimes: r.vatCentimes },
    { labelKey: k('totals.ttc'), centimes: r.ttcCentimes, big: true },
  ];
  for (const p of r.payments.filter((x) => !x.released)) {
    rows.push({ labelKey: k('totals.paidOn'), centimes: p.amountCentimes, text: i18n.t('factureForm.totals.paidOn', { ns: 'ventes', date: formatDateValue(p.paidOn) }) });
  }
  if (r.status === 'posted' && r.openCentimes !== null) rows.push({ labelKey: k('totals.due'), centimes: r.openCentimes, due: true });
  return rows;
}

/** C-11: "Bons de commande 1" when the invoice comes from an order; L6: the payments that pay it (payments.view). */
export function invoiceSmartButtons(r: Invoice): SmartButton[] {
  return [
    ...(r.salesOrderId ? [{ id: 'orders', labelKey: k('smart.orders'), count: 1, icon: 'document' as const, fit: true, to: recordPath(ORDER_PATH, r.salesOrderId), needs: NEEDS.sales }] : []),
    ...paymentsButton(r.payments, { base: PAYMENT_PATH, partner: r.customerName, needs: NEEDS.payments, oneKey: k('smart.payment'), manyKey: k('smart.payments') }),
  ];
}

export const FACTURE_FORM: FormDef<Invoice, InvoiceDraft, InvoiceLine> = {
  key: 'ventes.factures.form',
  usesCompany: true,
  // invoices are made from an order or delivery notes (V5), never typed from scratch here
  createStub: true,
  useRecord(id) {
    const q = useOp(invoicesGet, { invoiceId: id ?? '00000000-0000-4000-8000-000000000000' }, { enabled: id !== null });
    return { data: q.data, isPending: q.isPending, error: q.error, refetch: () => void q.refetch() };
  },
  recordId: (r) => r.id,
  chatter: (r) => ({ recordType: 'invoice', recordId: r.id }),
  titleLabelKey: (r) => (r?.kind === 'credit_note' ? k('creditSubtitle') : k('subtitle')),
  // a draft has no number: "Brouillon" (C-11)
  title: (r) => (r ? (r.displayNumber ?? i18n.t('factureForm.draftTitle', { ns: 'ventes' })) : null),
  toDraft,
  validate: () => ({}),
  save: () => Promise.reject(new Error('invoices are read-only until invoices.update')),
  canEdit: () => false,
  status: (r) => r?.status ?? 'draft',
  steps: [
    { id: 'draft', labelKey: k('steps.draft') },
    { id: 'posted', labelKey: k('steps.posted') },
  ],
  extraSteps: [{ id: 'cancelled', labelKey: k('steps.cancelled') }],
  // the invoicing_live lock, shown on a draft before anyone presses Confirmer
  banner: (r, ctx) => (r.status === 'draft' && ctx.company && !ctx.company.invoicingLive ? { tone: 'warning', labelKey: k('notLiveBanner') } : null),
  ribbon: ribbonOf,
  actions(r) {
    if (!r) return [];
    if (r.kind === 'credit_note') {
      // C-13: as the invoice, no Avoir
      if (r.status === 'draft') return [creditPostAction, preview, cancelDraftAction];
      if (r.status === 'posted') return [a('sendPrint', { primary: true, stub: true }), a('payment', { primary: true, stub: true }), preview];
      return [preview];
    }
    if (r.status === 'draft') return [postAction, preview, cancelDraftAction, a('scan', { primary: true, stub: true })];
    if (r.status === 'posted') {
      const owed = r.openCentimes !== null && r.openCentimes > 0;
      return [a('sendPrint', { primary: true, stub: true }), ...(owed ? [paymentAction] : []), preview, creditNoteAction];
    }
    return [preview];
  },
  gear(r) {
    if (!r) return [];
    const stub = (id: string): FormAction<Invoice> => ({ id, labelKey: k(`gear.${id}`), stub: true });
    const release = r.payments.some((p) => !p.released) ? [releaseAction] : [];
    return [{ id: 'print', labelKey: k('gear.print'), pdf: 'invoice' }, ...release, stub('duplicate'), stub('delete'), stub('share')];
  },
  smartButtons: invoiceSmartButtons,
  left: [
    { id: 'customer', labelKey: k('customer'), widget: 'many2one', opens: 'customer', get: (d) => d.customer, readOnly: () => true, useHint: (d) => useCustomerBlock(d.customer) },
    { id: 'deliveryAddress', labelKey: k('deliveryAddress'), widget: 'many2one', get: () => null, stub: true },
    { id: 'amountWords', labelKey: k('amountWords'), widget: 'char', get: () => null, stub: true },
    { id: 'orderRef', labelKey: k('orderRef'), widget: 'char', get: () => null, stub: true },
    { id: 'deliveryRef', labelKey: k('deliveryRef'), widget: 'char', get: () => null, stub: true },
  ],
  right: [
    { id: 'invoiceDate', labelKey: k('invoiceDate'), widget: 'date', get: (_d, r) => r?.invoiceDate ?? null, readOnly: () => true },
    { id: 'paymentRef', labelKey: k('paymentRef'), widget: 'char', get: () => null, stub: true },
    { id: 'dueDate', labelKey: k('dueDate'), widget: 'date', get: (_d, r) => r?.dueDate ?? null, readOnly: () => true },
    { id: 'journal', labelKey: k('journal'), widget: 'many2one', get: () => null, stub: true },
    // null without payments.view (or on a draft): not drawn
    { id: 'amountDue', labelKey: k('amountDue'), widget: 'money', get: (_d, r) => r?.openCentimes ?? null, readOnly: () => true, hidden: (r) => r === null || r.status !== 'posted' || r.openCentimes === null },
    {
      id: 'overdue',
      labelKey: k('overdue'),
      widget: 'char',
      get: (_d, r) => (r?.overdueDays == null ? null : i18n.t('factureForm.overdueDays', { ns: 'ventes', count: r.overdueDays })),
      readOnly: () => true,
      // null (nothing owed, or no payments.view) or not past due yet: not drawn
      hidden: (r) => r === null || r.overdueDays === null || r.overdueDays <= 0,
    },
  ],
  tabs: [
    { id: 'lines', labelKey: k('tabLines') },
    { id: 'entries', labelKey: k('tabEntries'), stub: true },
    { id: 'other', labelKey: k('tabOther'), stub: true },
  ],
  lines: {
    get: (d) => d.lines,
    set: (d, lines) => ({ ...d, lines }),
    key: (l) => l.key,
    newLine: () => ({ key: 'none', item: null, description: '', qty: '', unitId: null, price: '', vatRateBp: '', ht: 0 }),
    stubLinks: [],
    // widths as measured (C-11-invoice-draft.metrics.json lines_th_widths); no Compte / Distribution analytique (no ledger)
    columns: [
      { id: 'product', labelKey: k('line.product'), widget: 'many2one', width: 236, get: (l) => l.item, useDisplay: (l) => useItemName(l.item?.value ?? null) || l.item?.label || '' },
      { id: 'description', labelKey: k('line.description'), widget: 'char', get: (l) => l.description },
      { id: 'qty', labelKey: k('line.qty'), widget: 'number', width: 93, get: (l) => l.qty },
      { id: 'unit', labelKey: k('line.unit'), widget: 'selection', width: 53, get: (l) => l.unitId, useOptions: useUnitOptions },
      { id: 'price', labelKey: k('line.price'), widget: 'money', width: 93, get: (l) => l.price },
      { id: 'vat', labelKey: k('line.vat'), widget: 'selection', width: 126, get: (l) => l.vatRateBp, useOptions: useVatOptions },
      { id: 'ht', labelKey: k('line.ht'), widget: 'amount', width: 106, get: (l) => l.ht },
    ],
  },
  totals: invoiceTotals,
};
