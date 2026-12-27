// Customer invoice — record (catalogue C-11, comptabilite.md) as V5 needs it: opened from an order
// ("Créer une facture", smart button "Factures 1") or from the Factures clients list. Backed by invoices.get.
// N2 (REVIEW STOP: money): a DRAFT invoice is edited here with sales.manage (invoices.update, factures.draft.ts):
// invoice and due dates, and the lines (item, description, quantity, unit, price, VAT rate). Only what changed is
// sent; the customer stays (invoices.update has none); a line made from an order keeps its item and order line; a
// line made from a delivery note stays read-only (the server refuses new lines there: document_linked). A line
// being edited shows no HT until saved; HT / VAT / TTC are always the database's. A posted (or cancelled) invoice
// and every credit note stay read-only. Buttons (draft): Confirmer = invoices.post (sales.post, PIN asked by the
// API client on pin_required), its two known refusals answered by their own plain-French dialogs —
// not_live (the company has not switched invoicing on) and check_required (first invoice of a customer:
// "Demander la vérification" = invoices.request_check) —; Aperçu = the server's PDF (draft mark, no
// number); Annuler = invoices.cancel_draft (sales.manage, asks first). The issued credit can be sent or
// printed. A collection after a credit applies to the corrected invoice only. Avoir (sales.manage)
// opens the C-11 Avoir dialog: one draft credit note of the whole invoice (credit_notes.create with the
// invoices.get line ids). A credit note (C-13, "Note de crédit client", no Avoir) is confirmed by
// credit_notes.post (sales.post, PIN; its event id made once per page and credit note). Payment figures
// (openCentimes, paymentState, overdueDays) are null without payments.view: then nothing is drawn, never 0.
// 1568 (REVIEW STOP: money): a facture d'acompte is titled so and names its order; its lines are the database's (read
// only, no line added). A final invoice's deduction lines (deductsInvoiceId) are never typed nor sent: they are shown
// read-only under the lines (factures.deposit.tsx), the totals then read Total TTC, each deposit deducted, Net à payer
// (the stored header TTC); the database writes them again on every save (update_invoice_draft).
import { CustomerAddress } from './customer-address';
import { BillWithheldExcess } from '../comptabilite/bill-withheld-excess';
import { SaleFiscalDialog } from '../comptabilite/fiscal-operation';
import { shareRecord } from '../../views/form/share-record';
import { DuplicateInvoice } from './factures.new';
import { createElement, Fragment } from 'react';
import { creditNotesPost, customersGet, invoicesCancelDraft, invoicesGet, invoicesPost, invoicesRequestCheck, invoicesUpdate, type OpOutput } from '@erp/contract';
import { itemPickSource } from '../items-pick';
import { expectedOf, found, saveDraft } from '../../api/draft-revision';
import { useOp } from '../../api/query';
import { i18n } from '../../i18n';
import { formatNumber2 } from '../../i18n/format';
import { grants } from '../permissions';
import { usePermissions } from '../../shell/context';
import { moneyInput, parseMoney, parseQty, qtyInput } from '../../views/form/parse';
import type { FormAction, FormDef, Many2OneSource, Option, SmartButton } from '../../views/form/types';
import { INVOICE_PATH, NEEDS, ORDER_PATH, PAYMENT_PATH, paymentsButton, recordPath } from './links';
import { formatDateValue } from '../../views/list/widgets';
import type { LabelKey } from '../registry';
import { useCustomerBlock, useItemName, usePriceBasisLabel, useSalesVatLineOptions, useSalesVatOptions, useUnitOptions } from './devis.form';
import { salesVatNotice, withVatNotice } from './vat2026';
import { MissingMentionsDetail } from './mentions';
import { DeliverAndPostDialog, UndeliveredDetail } from './factures.deliver';
import { MissingChecksDetail } from './checks';
import { CreditNoteDialog, creditNotePath } from './factures.avoir';
import { NotLiveDetail, PostConfirmDetail, NotLiveWhy } from './factures.post-confirm';
import { ublAction } from './factures.ubl';
import { HistoricInvoiceExemptionDialog, InvoiceExemptionDialog, LegacyVatReviewNotice } from './factures.exemption';
import { datesInvalid, descriptionAfterItemChange, editableInvoice, editedTotals, linesInput, priceDotAmbiguous, textChanged, typedLinesOf, updateInput, type TypedLine } from './factures.draft';
import { InvoiceReleaseDialog, todayIso } from '../comptabilite/money';
import { InvoiceNextStep, InvoicePaymentWithNext, markDone } from './next-step';
import { CreditSendDialog, InvoiceSendDialog } from './sales-mail-dialog';
import { CreditPaymentDialog } from './credit-payment';
import { InvoiceDueStrip } from './factures.due';
import { InvoiceEntries, InvoiceInformation } from './InvoiceSources';
import { InvoiceScan } from './InvoiceScan';
import { PAYMENT_PILL } from './invoice-columns';
import { showStubs } from '../../views/replica';
import { InvoiceLatePayerNotice } from './wholesale/CreditAlert';
import { InvoiceDraftNeeds } from './customer-needs';
import { lineAmountOf, netOf, percentText } from './wholesale/pricing';
import { DeductionLines, depositOfText, grossOf } from './factures.deposit';

export type Invoice = NonNullable<OpOutput<typeof invoicesGet>>;

/**
 * 1569 (owner): a credit note concerning a deposit (on a deposit invoice: invoices.get corrects.isDeposit, or giving
 * deposits back: deductions) ends on Net à rembourser, as its PDF.
 */
export const refundsDeposit = (r: Pick<Invoice, 'kind' | 'deductions' | 'corrects'>): boolean => r.kind === 'credit_note' && (r.corrects?.isDeposit === true || (r.deductions ?? []).length > 0);

export interface InvoiceLine {
  key: string;
  item: Option | null;
  description: string;
  /** As typed ("2,5"); a saved line starts from the database's quantity. */
  qty: string;
  unitId: string | null;
  /** As typed ("4500,00"); a saved line starts from the database's unit price. */
  price: string;
  vatRateBp: string | null;
  /** The database's HT of the saved line; null once the line is edited (shown again after the save). */
  ht: number | null;
  /** invoices.get: the order line / delivery note line this line comes from (kept; never typed). */
  salesOrderLineId: string | null;
  deliveryNoteLineId: string | null;
  /** GA-09 (0717): the saved line's list price and Rem.% (from its order line), shown read-only while the price is still their net. */
  listPriceCentimes?: number | null;
  discountBp?: number | null;
  /** The item was changed and the description typed for the old one was kept: the cell says to check it. */
  descriptionKept?: boolean;
  /** 1568: a line of a facture d'acompte (written by the database from the order; read-only). */
  deposit?: boolean;
}

/** 1568: the deposits a final invoice deducts (invoices.get deductions; read-only, never sent). */
export type InvoiceDeduction = NonNullable<Invoice['deductions']>[number];

export interface InvoiceDraft {
  pricesIncludeVat?: boolean;
  customer: Option | null;
  invoiceDate: string | null;
  dueDate: string | null;
  lines: InvoiceLine[];
  /** 1568: a facture d'acompte (its lines are the database's). */
  deposit?: boolean;
  /** 1568: what this invoice deducts (shown under the lines, never edited). */
  deductions?: InvoiceDeduction[];
  /** 1568: a credit note: its deduction lines give deposits back (Acomptes rétablis). */
  credit?: boolean;
}

const k = (s: string) => `ventes:factureForm.${s}` as LabelKey;

let seq = 0;
const newKey = () => `new-${++seq}`;

/** How a saved line is put in the fields: the exact database figures, typed back without rounding. */
const TYPED = { qty: qtyInput, price: moneyInput };

function toDraft(rec: Invoice | null): InvoiceDraft {
  if (!rec) return { customer: null, invoiceDate: null, dueDate: null, lines: [] };
  const deposit = rec.isDeposit === true;
  return {
    pricesIncludeVat: rec.pricesIncludeVat,
    customer: { value: rec.customerId, label: rec.customerName },
    invoiceDate: rec.invoiceDate,
    dueDate: rec.dueDate,
    deposit,
    deductions: rec.deductions ?? [],
    ...(rec.kind === 'credit_note' ? { credit: true } : {}),
    // 1568: deduction lines are the database's (shown apart, read-only); they are never typed nor sent back
    lines: rec.lines.filter((l) => !l.deductsInvoiceId).map((l) => ({
      key: `${rec.id}-${l.position}`,
      item: l.itemId ? { value: l.itemId, label: '' } : null,
      description: l.description,
      qty: qtyInput(l.qty),
      unitId: l.unitId,
      price: moneyInput(l.unitPriceCentimes),
      vatRateBp: String(l.vatRateBp),
      ht: l.htCentimes,
      salesOrderLineId: l.salesOrderLineId,
      deliveryNoteLineId: l.deliveryNoteLineId,
      listPriceCentimes: l.listPriceCentimes ?? null,
      discountBp: l.discountBp ?? null,
      ...(deposit ? { deposit: true } : {}),
    })),
  };
}

const typedOf = (l: InvoiceLine): TypedLine => ({ itemId: l.item?.value ?? null, description: l.description, qty: l.qty, unitId: l.unitId, price: l.price, vatRateBp: l.vatRateBp, salesOrderLineId: l.salesOrderLineId });
/** GA-09: the line carries a list price and a Rem.% (an invoice line made from a discounted order line). */
// The server keeps the order line's discount while the typed price is still its net (0717): retyping the same price
// keeps Prix catalogue / Rem.% shown; another price hides them (a plain price).
const discounted = (l: InvoiceLine) =>
  !!l.discountBp && l.listPriceCentimes !== null && l.listPriceCentimes !== undefined && parseMoney(l.price) === netOf(l.listPriceCentimes, l.discountBp);
/**
 * Live test 2026-12-14 (« 3 × 30,00 ≠ 89,99 »): a discounted line's HT is the database's one rule, qty × price before
 * discount − Rem.%, rounded once (lineAmountOf); the net Prix shown is itself rounded to the centime, so qty × Prix may
 * be a centime off. Then the HT cell says the real sum, in figures a person can redo. Display only: nothing is computed
 * for saving here, the HT shown stays the database's.
 */
export function discountSum(l: InvoiceLine): string | null {
  if (!discounted(l) || l.ht === null) return null;
  const qty = parseQty(l.qty);
  const net = parseMoney(l.price);
  if (qty === null || net === null || lineAmountOf(qty, net) === l.ht) return null;
  return i18n.t('factureForm.line.discountSum', {
    ns: 'ventes',
    qty: formatNumber2(qty).replace(/,00$/, ''),
    list: formatNumber2(l.listPriceCentimes! / 100),
    rate: percentText(l.discountBp!).replace(/,00$/, ''),
    ht: formatNumber2(l.ht / 100),
    net: formatNumber2(net / 100),
  });
}
/** Prix avant remise and Rem.% are drawn only when a line has a discount; Produit and Unité are empty on every deposit line. */
const DISCOUNT_COLUMNS = ['listPrice', 'discount'] as const;
const DEPOSIT_EMPTY_COLUMNS = ['product', 'unit'] as const;
const useHiddenInvoiceColumns = (lines: InvoiceLine[]): readonly string[] => {
  const hidden: string[] = [];
  if (!lines.some(discounted)) hidden.push(...DISCOUNT_COLUMNS);
  if (lines.length > 0 && lines.every((l) => l.deposit === true && l.item === null && l.unitId === null)) hidden.push(...DEPOSIT_EMPTY_COLUMNS);
  return hidden;
};
/** An edited line: its saved HT no longer applies (the database gives the new one when saved). */
const edited = (l: InvoiceLine, patch: Partial<InvoiceLine>): InvoiceLine => ({ ...l, ...patch, ht: null });
/** The item of a line made from an order or a delivery note is the server's (another item: invalid_event). */
const linkedLine = (l: InvoiceLine) => l.salesOrderLineId !== null || l.deliveryNoteLineId !== null;

/** Item names seen on this page (the pick list, the saved lines): the old item's name when another item is picked. */
const itemNames = new Map<string, string>();

/** GA-04: the catalogue's active items, asked from the server as typed (items.pick: code or name, accents ignored). */
const items: Many2OneSource = itemPickSource({ onHits: (hits) => hits.forEach((i) => itemNames.set(i.id, i.name)) });

/** A read-only cell shows the figure as before (grouped, 2 decimals); an editable one the text as typed. */
const shownQty = (l: InvoiceLine) => {
  const n = parseQty(l.qty);
  return n === null ? l.qty : formatNumber2(n);
};
const shownPrice = (l: InvoiceLine) => {
  const c = parseMoney(l.price);
  return c === null ? l.price : formatNumber2(c / 100);
};

const NO_ID = '00000000-0000-4000-8000-000000000000';

/** Add integer calendar days to an ISO date (YYYY-MM-DD) in UTC (no DST drift). */
export function addIsoDays(iso: string, days: number): string {
  const d = new Date(`${iso}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
}

/** D5: display-only date preview on a draft when a date is blank (resolved at posting without changing posting behaviour). */
export function draftDateHint(date: string | null): string | null {
  if (!date) return null;
  return i18n.t('factureForm.dateOnPost', { ns: 'ventes', date: formatDateValue(date) });
}

function useDraftInvoiceDateHint(d: InvoiceDraft, r: Invoice | null): string | null {
  if (!r || r.status !== 'draft' || d.invoiceDate) return null;
  return draftDateHint(todayIso());
}

function useDraftDueDateHint(d: InvoiceDraft, r: Invoice | null): string | null {
  const granted = usePermissions();
  const canReadCustomer = r !== null && r.status === 'draft' && r.kind === 'invoice' && !d.dueDate && grants(granted, ['partners.view']);
  const cust = useOp(customersGet, { customerId: r?.customerId ?? NO_ID }, { enabled: canReadCustomer });
  if (!canReadCustomer) return null;
  const terms = cust.data?.paymentTermsDays ?? null;
  if (terms === null) return null;
  return draftDateHint(addIsoDays(d.invoiceDate ?? todayIso(), terms));
}

/** Under the lines: which lines kept a description typed for their old item (said to everyone, touch and keyboard too). */
export function KeptDescriptionNote({ draft }: { draft: InvoiceDraft }) {
  const rows = draft.lines.flatMap((l, i) => (l.descriptionKept ? [i + 1] : []));
  if (rows.length === 0) return null;
  return createElement('p', { className: 'o-new-invoice__note', role: 'note' }, i18n.t('factureForm.descriptionKeptLines', { ns: 'ventes', lines: rows.join(', '), count: rows.length }));
}

/** Under the lines: the kept-description note, then the deposits deducted (1568). */
export function InvoiceLinesExtra({ draft }: { draft: InvoiceDraft }) {
  return createElement(Fragment, null, createElement(KeptDescriptionNote, { draft }), createElement(DeductionLines, { deductions: draft.deductions ?? [], restored: draft.credit === true }));
}

/** Field errors before invoices.update (nothing is sent while one is shown). */
export function validateInvoice(d: InvoiceDraft, rec: Invoice | null): Record<string, 'required' | 'invalidNumber' | 'invalidAmount' | 'invalidDate' | 'noLines'> {
  if (!rec) return {};
  const e: Record<string, 'required' | 'invalidNumber' | 'invalidAmount' | 'invalidDate' | 'noLines'> = {};
  if (datesInvalid(d.invoiceDate, d.dueDate)) e.dueDate = 'invalidDate';
  const built = linesInput(d.lines.map(typedOf));
  if ('error' in built) {
    const p = built.error;
    e.lines = p === 'noLines' ? 'noLines' : p === 'qty' || p === 'tooMany' ? 'invalidNumber' : p === 'price' || p === 'priceDot' ? 'invalidAmount' : 'required';
  }
  return e;
}

/** Enregistrer on a draft invoice: invoices.update with what changed (factures.draft.ts updateInput). */
export async function saveInvoice(client: Parameters<FormDef<Invoice, InvoiceDraft, InvoiceLine>['save']>[0], d: InvoiceDraft, rec: Invoice | null): Promise<string> {
  if (!rec || !editableInvoice(rec)) throw new Error('only a draft invoice is saved here');
  await saveDraft(rec, async () => found(await client.callOp(invoicesGet, { invoiceId: rec.id, withRevision: true })), (base) => {
    const plan = updateInput(base, { invoiceDate: d.invoiceDate, dueDate: d.dueDate, lines: d.lines.map(typedOf) }, typedLinesOf(base, TYPED));
    // validateInvoice said it first; never send a request that was not built
    if ('error' in plan) throw new Error(`invoice not valid: ${plan.error}`);
    return plan.input;
  }, (input) => client.callOp(invoicesUpdate, input));
  return rec.id;
}

/** invoices.update refusals in plain French (the rest: the generic error). */
const SAVE_ERRORS = {
  vat_rate_retired: k('saveErrors.vat_rate_retired'),
  already_decided: k('saveErrors.already_decided'),
  document_linked: k('saveErrors.document_linked'),
  over_invoiced: k('saveErrors.over_invoiced'),
  invalid_date: k('saveErrors.invalid_date'),
  invalid_quantity: k('saveErrors.invalid_quantity'),
  invalid_amount: k('saveErrors.invalid_amount'),
  invalid_rate: k('saveErrors.invalid_rate'),
  no_conversion: k('saveErrors.no_conversion'),
  price_required: k('saveErrors.price_required'),
  invalid_event: k('saveErrors.invalid_event'),
  not_found: k('saveErrors.not_found'),
  invalid_input: k('saveErrors.invalid_input'),
} as const;

const a = (id: string, extra: Partial<FormAction<Invoice>> = {}): FormAction<Invoice> => ({ id, labelKey: k(`actions.${id}`), ...extra });

const MANAGE = ['sales.manage'] as const;

/** The posting refusal opens this dialog with the saved draft lines. */
const exemptionAction: FormAction<Invoice> = {
  id: 'vatExemption',
  labelKey: 'ventes:factureExemption.open',
  dialog: InvoiceExemptionDialog,
  needs: MANAGE,
};

/** FW2 (MOS-UX-006): "Créer la livraison et confirmer", the follow-up of a delivery_required refusal (its own dialog: the store, then the PIN). */
const deliverAndPostAction: FormAction<Invoice> = { id: 'deliverPost', labelKey: 'ventes:deliverPost.follow', needs: ['sales.post'], dialog: DeliverAndPostDialog };

/** Demander la vérification: the first invoice of a customer waits for the Checker (text.check). */
export const requestCheckAction: FormAction<Invoice> = a('requestCheck', {
  needs: MANAGE,
  doneKey: k('checkRequested'),
  errorDialogs: { vat_exemption_required: { titleKey: 'ventes:factureExemption.title', bodyKey: 'ventes:factureExemption.body', follow: exemptionAction } },
  errorKeys: { vat_exemption_out_of_scope: 'ventes:factureExemption.outOfScope' },
  run: (c, r) => c.callOp(invoicesRequestCheck, { invoiceId: r.id }),
});

/** Official invoicing not active: Confirmer would only be refused (not_live), so it is disabled and says what to do. */
const notLiveBlock: FormAction<Invoice>['blocked'] = { when: (_r, ctx) => ctx.company?.invoicingLive === false, Why: NotLiveWhy };

/** The confirmation sheet with the totals of the lines on screen, saved or not. */
function InvoicePostConfirm({ rec, dirty, draft }: { rec: Invoice; dirty: boolean; draft?: unknown }) {
  const lines = dirty && draft ? (draft as InvoiceDraft).lines.map(typedOf) : null;
  return createElement(PostConfirmDetail, { rec, dirty, totals: lines && editedTotals(rec, typedLinesOf(rec, TYPED), lines) });
}

/** Confirmer: numbers and posts the draft (PIN). FW1 (MOS-UX-004): one confirmation sheet first (number, totals, consequence). */
export const postAction: FormAction<Invoice> = a('post', {
  primary: true,
  blocked: notLiveBlock,
  needs: ['sales.post'],
  doneKey: k('posted'),
  confirm: { titleKey: 'ventes:postConfirm.title', bodyKey: 'ventes:postConfirm.body', confirmKey: 'ventes:postConfirm.confirm', backKey: k('back'), values: (r) => ({ customer: r.customerName }), detail: InvoicePostConfirm },
  // posted by someone else meanwhile: show it as it now is
  reloadOnDecided: true,
  errorDialogs: {
    // FW1 (MOS-UX-018): the owner gets a link to the switch
    not_live: { titleKey: k('notLive.title'), bodyKey: k('notLive.body'), detail: NotLiveDetail },
    check_required: { titleKey: k('checkRequired.title'), bodyKey: k('checkRequired.intro'), detail: MissingChecksDetail },
    // EPI-002: which mention is missing and whose (our company, the customer, the invoice), read from the database
    missing_mentions: { titleKey: 'ventes:mentions.title', bodyKey: 'ventes:mentions.body', detail: MissingMentionsDetail },
    vat_exemption_required: {
      titleKey: 'ventes:factureExemption.title',
      bodyKey: 'ventes:factureExemption.body',
      follow: exemptionAction,
    },
    // FW2 (MOS-UX-006): which lines are not delivered, and the way forward (deliver them with this confirmation)
    delivery_required: { titleKey: 'ventes:deliverPost.refusedTitle', bodyKey: 'ventes:deliverPost.refusedBody', detail: UndeliveredDetail, follow: deliverAndPostAction },
  },
  errorKeys: {
    vat_rate_retired: k('errors.vat_rate_retired'),
    vat_exemption_out_of_scope: 'ventes:factureExemption.outOfScope',
    missing_mentions: k('errors.missing_mentions'),
    delivery_required: k('errors.delivery_required'),
    insufficient_stock: k('errors.insufficient_stock'),
    backdated: k('errors.backdated'),
    invalid_date: k('errors.invalid_date'),
    over_invoiced: k('errors.over_invoiced'),
  },
  run: async (c, r) => {
    const done = await c.callOp(invoicesPost, { invoiceId: r.id, deliverLocationId: null, ...expectedOf(r) });
    // « Fait — et ensuite ? »: the panel above the confirmed invoice (next-step.tsx)
    markDone('invoice-posted', r.id);
    return done;
  },
});

/** One event id per credit note while the page lives (credit_notes.post replays: the same id -> nothing posted twice). */
const creditPostEvents = new Map<string, string>();
const creditPostEvent = (id: string) => {
  let e = creditPostEvents.get(id);
  if (!e) creditPostEvents.set(id, (e = crypto.randomUUID()));
  return e;
};

/** Confirmer on a draft credit note: credit_notes.post (PIN). FW1 (MOS-UX-004): the same confirmation sheet first. */
export const creditPostAction: FormAction<Invoice> = a('post', {
  primary: true,
  blocked: notLiveBlock,
  needs: ['sales.post'],
  doneKey: k('creditPosted'),
  confirm: { titleKey: 'ventes:creditPostConfirm.title', bodyKey: 'ventes:creditPostConfirm.body', confirmKey: 'ventes:creditPostConfirm.confirm', backKey: k('back'), values: (r) => ({ customer: r.customerName }), detail: PostConfirmDetail },
  reloadOnDecided: true,
  errorDialogs: {
    not_live: { titleKey: k('notLive.title'), bodyKey: k('notLive.body'), detail: NotLiveDetail },
    missing_mentions: { titleKey: 'ventes:mentions.title', bodyKey: 'ventes:mentions.body', detail: MissingMentionsDetail },
  },
  errorKeys: {
    vat_rate_retired: k('errors.vat_rate_retired'),
    check_required: k('errors.check_required'),
    vat_exemption_credit_source_required: 'ventes:factureExemption.creditSourceRequired',
    missing_mentions: k('errors.missing_mentions'),
    over_credit: k('errors.over_credit'),
    invalid_date: k('errors.invalid_date'),
    batch_required: k('errors.credit_batch_required'),
    invalid_event: k('errors.credit_invalid_event'),
  },
  run: async (c, r) => {
    const clientEventId = creditPostEvent(r.id);
    const result = await c.callOp(creditNotesPost, { clientEventId, creditNoteId: r.id });
    if (creditPostEvents.get(r.id) === clientEventId) creditPostEvents.delete(r.id);
    return result;
  },
});

/**
 * W3 "Enregistrer un paiement" (posted invoice with something owed, payments.record): payments.record with its
 * allocation to this invoice, PIN, one event id per dialog. Without payments.view the open amount is null and
 * the button is not drawn (nothing owed or not visible: no button, as Odoo hides it "En paiement").
 */
export const paymentAction: FormAction<Invoice> = a('payment', { primary: true, needs: ['payments.record'], dialog: InvoicePaymentWithNext });

/** « Envoyer par e-mail » on a confirmed invoice (flow gap #2): the dialog shows what leaves; one click sends the PDF. */
const sendAction: FormAction<Invoice> = a('send', { needs: MANAGE, dialog: InvoiceSendDialog });

/** W3 "Annuler le lettrage" (C-11 payment popover; here in the gear): payments.release_allocation, PIN. */
export const releaseAction: FormAction<Invoice> = { id: 'release', labelKey: k('gear.release'), needs: ['payments.record'], dialog: InvoiceReleaseDialog };

/** Avoir (posted invoice): the C-11 dialog, then one draft credit note of the whole invoice. */
export const creditNoteAction: FormAction<Invoice> = a('creditNote', { needs: MANAGE, dialog: CreditNoteDialog });

/** Télécharger XML (UBL 2.1) on a posted invoice or credit note (not an opening balance): GET /v1/invoices/:id/ubl, saved under the invoice number (factures.ubl.tsx). */
export const ublDownloadAction: FormAction<Invoice> = ublAction(a('ubl'));

/** Annuler (draft only): invoices.cancel_draft; its quantities are to invoice again on the order. */
export const cancelDraftAction: FormAction<Invoice> = a('cancel', {
  destructive: true,
  needs: MANAGE,
  confirm: { titleKey: k('cancelConfirm.title'), bodyKey: k('cancelConfirm.body'), confirmKey: k('cancelConfirm.confirm'), backKey: k('back'), values: (r) => ({ customer: r.customerName }) },
  reloadOnDecided: true,
  run: (c, r) => c.callOp(invoicesCancelDraft, { invoiceId: r.id }),
});

const preview = a('preview', { opens: 'preview' });

const CREDIT_WORD = { posted: 'compta:factures.creditStatus.posted', cancelled: 'compta:factures.creditStatus.cancelled' } as const;

const INVOICE_STEPS = [
  { id: 'draft', labelKey: k('steps.draft') },
  { id: 'posted', labelKey: k('steps.posted') },
];
const CREDIT_STEPS = [INVOICE_STEPS[0]!, { id: 'posted', labelKey: CREDIT_WORD.posted }];
const CREDIT_CANCELLED_STEPS = [...CREDIT_STEPS, { id: 'cancelled', labelKey: CREDIT_WORD.cancelled }];

/** Payment mark of a posted invoice from the server's payment state (none when not paid or not visible). */
function ribbonOf(r: Invoice): ReturnType<NonNullable<FormDef<Invoice, InvoiceDraft, InvoiceLine>['ribbon']>> {
  if (r.status !== 'posted' || r.paymentState === null || r.paymentState === 'not_paid') return null;
  // the customer build says it with the list's own chip: same words, colour and shape
  const chip = showStubs() ? undefined : PAYMENT_PILL[r.paymentState];
  return chip ? { labelKey: chip.labelKey, tone: chip.tone as 'success' | 'warning' | 'neutral', s: chip.s }
    : { labelKey: k(`ribbon.${r.paymentState}`), tone: r.paymentState === 'partial' ? 'warning' : 'success' };
}

type TotalRow = ReturnType<NonNullable<FormDef<Invoice, InvoiceDraft, InvoiceLine>['totals']>>[number];

/** "Avoir AV-2026-0001 du 28/11/2026 -1 536,00": a credit note posted on the invoice, its own TTC taken off. */
const creditNoteRow = (x: NonNullable<Invoice['creditNotes']>[number]): TotalRow => ({
  labelKey: k('smart.creditNote'),
  centimes: -x.ttcCentimes,
  wide: true,
  ...(x.displayNumber && x.invoiceDate
    ? { keep: x.displayNumber, text: i18n.t('factureForm.totals.creditNote', { ns: 'ventes', number: x.displayNumber, date: formatDateValue(x.invoiceDate) }) }
    : {}),
});

/**
 * Totals: the server's HT / VAT / TTC; then everything that comes off that total, so the lines add up to what is owed:
 * the credit notes posted on the invoice and, with payments.view, the payments (the VAT withheld at source apart: it is
 * not received, yet no longer owed), what was given back to the customer (1601: it adds back) and "Montant dû" (never a
 * 0 of ours).
 */
export function invoiceTotals(r: Invoice | null): TotalRow[] {
  if (!r) return [];
  const rows: TotalRow[] = r.kind === 'opening' ? [
    { labelKey: k('openingSubtitle'), centimes: r.ttcCentimes, big: true },
  ] : [
    { labelKey: k('totals.ht'), centimes: r.htCentimes },
    { labelKey: k('totals.vat'), centimes: r.vatCentimes },
    { labelKey: k('totals.ttc'), centimes: r.ttcCentimes, big: true },
  ];
  // 1568: a document deducting deposits: the order's figures first (header minus the deductions, both the database's),
  // then each deposit deducted, then Net à payer (the stored header TTC)
  const deductions = r.kind === 'opening' ? [] : (r.deductions ?? []);
  if (deductions.length > 0) {
    const gross = grossOf(r, deductions);
    rows[0] = { ...rows[0]!, centimes: gross.htCentimes };
    rows[1] = { ...rows[1]!, centimes: gross.vatCentimes };
    rows[2] = { labelKey: k('totals.gross'), centimes: gross.ttcCentimes };
    rows.push(
      // the deposit's number is drawn whole (a 375 px phone cut "FA-2026-0013" at its hyphens: T5)
      ...deductions.map((x) => ({ labelKey: k('totals.deduction'), centimes: x.ttcCentimes, text: depositOfText(x), deduction: true, ...(x.displayNumber ? { keep: x.displayNumber } : {}) })),
      { labelKey: k(refundsDeposit(r) ? 'totals.netRefund' : 'totals.net'), centimes: r.ttcCentimes, big: true },
    );
  } else if (r.kind !== 'opening' && refundsDeposit(r)) {
    // a credit note on a deposit invoice: its TTC is what is refunded
    rows[2] = { ...rows[2]!, labelKey: k('totals.netRefund') };
  }
  // Group the posted line values themselves so rounding and exemptions stay the database's (deduction lines apart).
  const rates = new Map<number, { base: number; tax: number }>();
  for (const line of r.kind === 'opening' ? [] : r.lines.filter((l) => !l.deductsInvoiceId)) {
    const bucket = rates.get(line.vatRateBp) ?? { base: 0, tax: 0 };
    bucket.base += line.htCentimes;
    bucket.tax += line.vatCentimes;
    rates.set(line.vatRateBp, bucket);
  }
  if (rates.size > 1) {
    const detail = [...rates].sort(([a], [b]) => a - b).flatMap(([bp, bucket]) => {
      const rate = new Intl.NumberFormat(i18n.language === 'ar' ? 'ar-MA' : 'fr-MA', { maximumFractionDigits: 2 }).format(bp / 100);
      return [
        { labelKey: k('totals.rateBase'), centimes: bucket.base, text: i18n.t('factureForm.totals.rateBase', { ns: 'ventes', rate }) },
        { labelKey: k('totals.rateTax'), centimes: bucket.tax, text: i18n.t('factureForm.totals.rateTax', { ns: 'ventes', rate }) },
      ];
    });
    rows.splice(2, 0, ...detail);
  }
  rows.push(...(r.creditNotes ?? []).map(creditNoteRow));
  const paid = r.payments.filter((x) => !x.released);
  // several kinds of lines to take off: on a phone they read in one column, down to Montant dû
  const column = r.creditNotes?.length || paid.some((x) => x.withheldCentimes) ? { wide: true } : {};
  for (const p of paid) {
    rows.push({ labelKey: k('totals.paidOn'), centimes: p.amountCentimes, text: i18n.t('factureForm.totals.paidOn', { ns: 'ventes', date: formatDateValue(p.paidOn) }), ...column });
    if (p.withheldCentimes) rows.push({ labelKey: k('totals.withheld'), centimes: p.withheldCentimes, ...column });
  }
  for (const x of r.refunds ?? []) rows.push({ labelKey: k('totals.refundedOn'), centimes: x.amountCentimes, text: i18n.t('factureForm.totals.refundedOn', { ns: 'ventes', date: formatDateValue(x.refundedOn) }), wide: true });
  if (r.status === 'posted' && r.openCentimes !== null) rows.push({ labelKey: k('totals.due'), centimes: r.openCentimes, due: true });
  // paid, then credited: Montant dû stops at 0,00 and what was taken off beyond the total is the client's (server figure)
  if (r.status === 'posted' && (r.creditCentimes ?? 0) > 0) rows.push({ labelKey: k('totals.inFavour'), centimes: r.creditCentimes!, wide: true });
  return rows;
}

/** C-11: "Bons de commande 1" when the invoice comes from an order; the credit notes posted on it; L6: the payments that pay it (payments.view). */
export function invoiceSmartButtons(r: Invoice): SmartButton[] {
  return [
    // FIN-05.2 (CGI art. 145): a credit note leads to the invoice it corrects
    ...(r.corrects ? [{ id: 'corrects', labelKey: k('smart.corrects'), count: 1, icon: 'invoice' as const, fit: true, to: recordPath(INVOICE_PATH, r.corrects.invoiceId), needs: NEEDS.sales }] : []),
    ...(r.salesOrderId ? [{ id: 'orders', labelKey: k('smart.orders'), count: 1, icon: 'document' as const, fit: true, to: recordPath(ORDER_PATH, r.salesOrderId), needs: NEEDS.sales }] : []),
    // one per credit note, by its number (sales.view reads a credit note, as it reads this invoice)
    ...(r.creditNotes ?? []).map((x) => ({ id: `credit-note-${x.creditNoteId}`, labelKey: k('smart.creditNote'), count: 1, number: x.displayNumber, icon: 'invoice' as const, fit: true, to: creditNotePath(x.creditNoteId), needs: NEEDS.sales })),
    ...paymentsButton(r.payments, { base: PAYMENT_PATH, partner: r.customerName, needs: NEEDS.payments, oneKey: k('smart.payment'), manyKey: k('smart.payments') }),
  ];
}

export const FACTURE_FORM: FormDef<Invoice, InvoiceDraft, InvoiceLine> = {
  key: 'ventes.factures.form',
  document: {
    labelKey: k('subtitle'),
    dates: (_r, d) => [
      { labelKey: k('invoiceDate'), value: d.invoiceDate },
      { labelKey: k('dueDate'), value: d.dueDate },
    ],
    canReviewLines: (r) => r.kind === 'invoice',
    party: (r) => r.customerName,
    details: CustomerAddress,
    editNeeds: MANAGE,
  },
  refresh: 'document',
  usesCompany: true,
  // never typed from scratch in this form: an order / delivery notes (V5) or the list's "Nouveau" dialog (N2,
  // factures.new.tsx: one event id per dialog) make the draft, which then opens here
  createStub: true,
  duplicateDialog: DuplicateInvoice,
  useRecord(id) {
    const q = useOp(invoicesGet, { invoiceId: id ?? '00000000-0000-4000-8000-000000000000', withRevision: true }, { enabled: id !== null });
    return { data: q.data, isPending: q.isPending, error: q.error, refetch: () => void q.refetch() };
  },
  recordId: (r) => r.id,
  chatter: (r) => ({ recordType: 'invoice', recordId: r.id }),
  chatterWords: (r) => (r.kind === 'credit_note' ? { posted: CREDIT_WORD.posted, cancelled: CREDIT_WORD.cancelled } : undefined),
  titleLabelKey: (r) => (r?.kind === 'credit_note' ? k('creditSubtitle') : r?.kind === 'opening' ? k('openingSubtitle') : r?.isDeposit ? k('depositSubtitle') : k('subtitle')),
  // a draft has no number: "Brouillon" (C-11); an opening invoice shows its original opening_ref (or Solde d'ouverture)
  title: (r) =>
    r
      ? (r.displayNumber ?? r.openingRef ?? i18n.t(r.kind === 'opening' ? 'factureForm.openingSubtitle' : 'factureForm.draftTitle', { ns: 'ventes' }))
      : null,
  toDraft,
  validate: validateInvoice,
  save: saveInvoice,
  saveErrorKeys: SAVE_ERRORS,
  // 0031: a changed description or rate needs the Checker again (Confirmer then asks: check_required -> Demander la vérification)
  savedKey: (d, rec) => (rec && textChanged(typedLinesOf(rec, TYPED), d.lines.map(typedOf), (id) => itemNames.get(id)) ? k('savedRecheck') : null),
  // N2: a draft invoice only, with sales.manage (a posted / cancelled invoice and every credit note stay read-only)
  canEdit: editableInvoice,
  editNeeds: MANAGE,
  status: (r) => r?.status ?? 'draft',
  // an avoir is masculine: its own words for the two states that agree
  useSteps: (r) => (r?.kind !== 'credit_note' ? INVOICE_STEPS : r.status === 'cancelled' ? CREDIT_CANCELLED_STEPS : CREDIT_STEPS),
  steps: INVOICE_STEPS,
  extraSteps: [{ id: 'cancelled', labelKey: k('steps.cancelled') }],
  // the invoicing_live lock, shown on a draft before anyone presses Confirmer
  banner: (r, ctx) => (r.status === 'draft' && ctx.company && !ctx.company.invoicingLive ? { tone: 'warning', labelKey: k('notLiveBanner') } : null),
  // + VAT 2026: a draft dated from 2026 still carrying 7 % / 14 % (refused when posted)
  // + W5-3d: late-payer warning banner on draft customer invoices (warns, never blocks)
  // + the customer's address / ICE asked here when missing, before Confirmer refuses for them (customer-needs.tsx)
  notice: withVatNotice<Invoice>(
    ({ rec }) => createElement('div', null, createElement(InvoiceNextStep, { rec }), createElement(InvoiceDueStrip, { rec }), createElement(BillWithheldExcess, { rec }), createElement(InvoiceLatePayerNotice, { rec }), createElement(InvoiceDraftNeeds, { rec }), createElement(LegacyVatReviewNotice, { rec })),
    salesVatNotice((r) => ({ kind: r.kind, date: r.invoiceDate, draft: r.status === 'draft', lines: r.lines })),
  ),
  ribbon: ribbonOf,
  actions(r, ctx) {
    if (!r) return [];
    if (r.kind === 'opening') {
      const owed = r.openCentimes !== null && r.openCentimes > 0;
      return owed ? [paymentAction] : [];
    }
    // 1494: hide UBL XML export when staff disabled the company's 'ubl' module (default / unset = enabled).
    const ubl = ctx.company?.ublEnabled === false ? [] : [ublDownloadAction];
    if (r.kind === 'credit_note') {
      // C-13: as the invoice, no Avoir
      if (r.status === 'draft') return [creditPostAction, preview, cancelDraftAction];
      if (r.status === 'posted') return [
        a('sendPrint', { primary: true, needs: MANAGE, dialog: CreditSendDialog }),
        ...(r.corrects ? [a('payment', { needs: ['payments.view', 'payments.record'], dialog: CreditPaymentDialog })] : []),
        preview, ...ubl,
      ];
      return [preview];
    }
    if (r.status === 'draft') return [postAction, preview, cancelDraftAction,
      a('scan', { needs: ['sales.manage', 'drive.view', 'drive.upload'], dialog: InvoiceScan })];
    if (r.status === 'posted') {
      const owed = r.openCentimes !== null && r.openCentimes > 0;
      return [sendAction, ...(owed ? [paymentAction] : []), preview, ...ubl, creditNoteAction];
    }
    return [preview];
  },
  gear(r) {
    if (!r) return [];
    const release = r.payments.some((p) => !p.released) ? [releaseAction] : [];
    if (r.kind === 'opening') return release;
    // 1568: a facture d'acompte is made from its order only (a copy would be an ordinary invoice of its lines)
    const copy: FormAction<Invoice>[] = r.kind === 'invoice' && !r.isDeposit
      ? [{ id: 'duplicate', labelKey: k('gear.duplicate'), opens: 'duplicate', needs: MANAGE }] : [];
    const remove: FormAction<Invoice>[] = r.status === 'draft' ? [{
      ...cancelDraftAction, id: 'delete', labelKey: k('gear.delete'),
      confirm: { titleKey: 'views:actionsMenu.removeDraft', bodyKey: 'views:actionsMenu.keepDraft', confirmKey: k('cancelConfirm.confirm'), backKey: k('back') },
    }] : [];
    const exemption = editableInvoice(r) && r.lines.some((line) => line.vatRateBp === 0) ? [exemptionAction] : [];
    if (r.status === 'posted' && r.lines.some((line) => line.vatRateBp === 0 && !line.vatExemptionArticle && !line.vatOutOfScope)) {
      exemption.push({ id: 'historicVatExemption', labelKey: 'ventes:factureExemption.historic', needs: ['ledger.setup'], dialog: HistoricInvoiceExemptionDialog });
    }
    return [{ id: 'print', labelKey: k('gear.print'), pdf: 'invoice' }, ...(editableInvoice(r) ? [a('fiscal', {labelKey:'compta:money.fiscal.operation',needs:MANAGE,dialog:SaleFiscalDialog})] : []), ...exemption, ...release, ...copy, ...remove, shareRecord<Invoice>()];
  },
  smartButtons: invoiceSmartButtons,
  left: [
    { id: 'customer', labelKey: k('customer'), widget: 'many2one', opens: 'customer', get: (d) => d.customer, readOnly: () => true, hintAlways: true, useHint: (d) => useCustomerBlock(d.customer) },
    { id: 'deliveryAddress', labelKey: k('deliveryAddress'), widget: 'many2one', get: () => null, stub: true },
    { id: 'amountWords', labelKey: k('amountWords'), widget: 'char', get: () => null, stub: true },
    { id: 'orderRef', labelKey: k('orderRef'), widget: 'char', get: () => null, stub: true },
    { id: 'deliveryRef', labelKey: k('deliveryRef'), widget: 'char', get: () => null, stub: true },
  ],
  right: [
    // editable on a draft (left empty: the posting day is used); invoices.update sends it only when changed
    {
      id: 'invoiceDate',
      labelKey: k('invoiceDate'),
      widget: 'date',
      get: (d) => d.invoiceDate,
      set: (d, v) => ({ ...d, invoiceDate: (v as string | null) ?? null }),
      hintAlways: true, useHint: useDraftInvoiceDateHint,
      hintStyle: 'note',
    },
    { id: 'paymentRef', labelKey: k('paymentRef'), widget: 'char', get: () => null, stub: true },
    // FIN-05.2 (CGI art. 145): the corrected invoice's number and date, on the credit note (and its PDF)
    {
      id: 'corrects',
      labelKey: k('corrects'),
      widget: 'char',
      get: (_d, r) => (r?.corrects ? (r.corrects.invoiceDate ? i18n.t('factureForm.correctsOf', { ns: 'ventes', number: r.corrects.displayNumber ?? '', date: formatDateValue(r.corrects.invoiceDate) }) : (r.corrects.displayNumber ?? '')) : null),
      readOnly: () => true,
      hidden: (r) => r === null || !r.corrects,
    },
    // 1568: a facture d'acompte names its order (number, date) and the percentage or amount asked
    {
      id: 'depositOf',
      labelKey: k('depositOf'),
      widget: 'char',
      get: (_d, r) => (r?.depositOf ? i18n.t(r.depositOf.percentBp !== null ? 'factureForm.depositOfPercent' : 'factureForm.depositOfOrder', { ns: 'ventes', number: r.depositOf.displayNumber ?? '', date: formatDateValue(r.depositOf.orderDate), rate: r.depositOf.percentBp !== null ? percentText(r.depositOf.percentBp).replace(/,00$/, '') : '' }) : null),
      readOnly: () => true,
      hidden: (r) => r === null || !r.depositOf,
    },
    {
      id: 'dueDate',
      labelKey: k('dueDate'),
      widget: 'date',
      get: (d) => d.dueDate,
      set: (d, v) => ({ ...d, dueDate: (v as string | null) ?? null }),
      hintAlways: true, useHint: useDraftDueDateHint,
      hintStyle: 'note',
    },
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
    { id: 'lines', labelKey: k('tabLines'), totalsOnlyLabel: (r) => r?.kind === 'opening' ? k('openingSubtitle') : null },
    { id: 'entries', labelKey: k('tabEntries'), panel: InvoiceEntries, needs: ['ledger.view'], when: r => r?.status === 'posted' && r.ledgerEntries != null },
    { id: 'other', labelKey: k('tabOther'), panel: InvoiceInformation, when: r => r !== null },
  ],
  lines: {
    get: (d) => d.lines,
    set: (d, lines) => ({ ...d, lines }),
    key: (l) => l.key,
    // a new line: no rate chosen for the person (the rate is picked from vat.rates), nothing linked
    newLine: () => ({ key: newKey(), item: null, description: '', qty: '1', unitId: null, price: '', vatRateBp: null, ht: null, salesOrderLineId: null, deliveryNoteLineId: null }),
    stubLinks: [],
    addKey: k('addLine'),
    // a line made from a delivery note is the note's: shown, never edited (invoices.update refuses: document_linked)
    // 1568: and a facture d'acompte's lines are the database's (one per VAT rate of the order)
    lineReadOnly: (l) => l.deliveryNoteLineId !== null || l.deposit === true,
    // and its rows are given: no line added or removed (the server keeps the note's lines)
    fixed: (d) => d.deposit === true || d.lines.some((l) => l.deliveryNoteLineId !== null),
    // GA-09: Prix catalogue and Rem.% appear when a line has them (read-only: the server keeps the order line's);
    // 1568: empty Produit and Unité columns are hidden on deposit-only invoices so Libellé stays readable.
    useHiddenColumns: useHiddenInvoiceColumns,
    // the kept-description warning as a visible line under the table too (the cell's mark is a hover title only)
    // 1568: and a final invoice's deposits deducted, read-only (never sent: the database writes them on every save)
    extra: InvoiceLinesExtra,
    // widths as measured (C-11-invoice-draft.metrics.json lines_th_widths); no Compte / Distribution analytique (no ledger)
    columns: [
      {
        id: 'product',
        labelKey: k('line.product'),
        widget: 'many2one',
        width: 130,
        wrap: true,
        get: (l) => l.item,
        // another item: its own unit (the database takes the item's base unit when none is given)
        set: (l, v) => {
          const item = (v as Option | null) ?? null;
          if (item?.value === l.item?.value) return l;
          // the old item's name as description goes (the database writes the new name); a typed one stays, said on the cell
          const old = l.item ? (itemNames.get(l.item.value) ?? (l.item.label || null)) : null;
          const next = l.item ? descriptionAfterItemChange(l.description, old) : { description: l.description, kept: false };
          return edited(l, { item, unitId: null, description: next.description, descriptionKept: next.kept });
        },
        readOnlyFor: linkedLine,
        source: items,
        useDisplay: (l) => {
          const name = useItemName(l.item?.value ?? null);
          if (l.item && name) itemNames.set(l.item.value, name);
          return name || l.item?.label || '';
        },
      },
      {
        id: 'description',
        labelKey: k('line.description'),
        widget: 'char',
        wrap: true,
        get: (l) => l.description,
        set: (l, v) => edited(l, { description: String(v), descriptionKept: false }),
        useMark: (l) => (l.descriptionKept ? i18n.t('factureForm.descriptionKept', { ns: 'ventes' }) : null),
      },
      { id: 'qty', labelKey: k('line.qty'), widget: 'number', width: 93, get: (l) => l.qty, set: (l, v) => edited(l, { qty: String(v) }), useDisplay: shownQty },
      { id: 'unit', labelKey: k('line.unit'), widget: 'selection', width: 84, get: (l) => l.unitId, set: (l, v) => edited(l, { unitId: (v as string | null) ?? null }), useOptions: useUnitOptions },
      // GA-09 (0717): read-only, from the saved line (drawn only when a line has a discount). Live test 2026-12-14: this
      // column holds the price BEFORE the discount (typed on the quote, or the price list's), never the item's catalogue
      // price, and it comes before Rem.% and the net Prix so the line reads left to right: 33,33 − 10 % = 30,00.
      { id: 'listPrice', labelKey: k('line.listPrice'), widget: 'money', width: 93, get: (l) => (discounted(l) ? moneyInput(l.listPriceCentimes!) : '') },
      { id: 'discount', labelKey: 'ventes:wholesale.line.discount', widget: 'number', width: 80, get: (l) => (discounted(l) ? percentText(l.discountBp) : '') },
      { id: 'price', labelKey: k('line.price'), widget: 'money', width: 93, useHeaderSuffix: usePriceBasisLabel, get: (l) => l.price, set: (l, v) => edited(l, { price: String(v) }), useDisplay: shownPrice, useMark: (l) => (priceDotAmbiguous(l.price) ? i18n.t('factureForm.priceDot', { ns: 'ventes' }) : null) },
      { id: 'vat', labelKey: k('line.vat'), widget: 'selection', width: 126, get: (l) => l.vatRateBp, set: (l, v) => edited(l, { vatRateBp: (v as string | null) ?? null }), useOptions: useSalesVatOptions, useLineOptions: useSalesVatLineOptions },
      { id: 'ht', labelKey: k('line.ht'), widget: 'amount', width: 128, get: (l) => l.ht, useMark: discountSum },
    ],
  },
  preview: {
    pdf: 'invoice',
    unavailable: (r) => r.kind === 'opening' ? k('openingNoPdf') : null,
    // the preview titles the document with the words its PDF prints (i18n/GLOSSARY.md), not the screen's
    docKey: (r) => k(r.kind === 'credit_note' ? 'creditSubtitle' : r.isDeposit ? 'depositPrintTitle' : 'subtitle'),
    number: (r) => r.status === 'draft' ? null : r.displayNumber,
    mark: (r) => r.status === 'draft' ? 'draft' : r.status === 'cancelled' ? 'cancelled' : null,
    customer: (r) => r.customerName,
    partnerId: (r) => r.customerId,
    invoiceId: (r) => (r.status === 'posted' ? r.id : null),
    pricesIncludeVat: (r) => r.pricesIncludeVat,
    dates: (r) => [{ labelKey: k('invoiceDate'), date: r.invoiceDate }, { labelKey: k('dueDate'), date: r.dueDate }],
    lines: (r) => r.lines.map((l) => ({
      key: l.lineId, description: l.description, qty: l.qty, unitPriceCentimes: l.unitPriceCentimes,
      listPriceCentimes: l.listPriceCentimes ?? null, discountBp: l.discountBp ?? null, vatRateBp: l.vatRateBp, htCentimes: l.htCentimes,
    })),
    awaitsAnswer: () => false,
  },
  totals: invoiceTotals,
};
