// Ventes › Devis — record (catalogue V-03 "Devis" state, V-04 new quote). Backed by quotes.get / create /
// update / send / accept / refuse and the server PDF. Every amount shown is the database's; lines being
// edited show no amount until saved.
import { expectedOf, found, saveDraft } from '../../api/draft-revision';
import { CustomerAddress, useCustomerBlock } from './customer-address';
import { createElement, Fragment, useMemo, useState, type ComponentType } from 'react';
import { QuoteCreditAlert, QuoteLatePayerNotice } from './wholesale/CreditAlert';
import { QuoteInvoiceNeeds } from './customer-needs';
import { ordersGet,
  customersList,
  meCompany,
  quotesCancel,
  quotesConfirm,
  quotesCreate,
  quotesGet,
  quotesRefuse,
  quotesSend,
  quotesUpdate,
  unitsList,
  vatRates,
  type OpOutput,
} from '@erp/contract';
import { QuoteGuideHint } from './QuoteGuideHint';
import { QuoteInvoiceDialog } from './factures.dialog';
import { markDone, QuoteNextStep } from './next-step';
import { QUOTE_REFUSALS } from './quote-refusals';
import { QuoteProFormaDialog, QuoteSendDialog } from './sales-mail-dialog';
import { CopyToQuoteDialog } from './order-copy';
import { shareRecord } from '../../views/form/share-record';
import { QuoteCalcLink } from './calc-link';
import { usePermissions } from '../../shell/context';
import { itemPickSource, useItemName } from '../items-pick';
import { purchasePicker } from '../PurchaseQuickCreate';
import { salesVatNotice, vatOptionsFor, withVatNotice } from './vat2026';
import { useOp } from '../../api/query';
import type { ApiClient } from '../../api/client';
import { ApiFailure } from '../../api/errors';
import { i18n } from '../../i18n';
import { moneyInput, parseMoney, parseQty, qtyInput } from '../../views/form/parse';
import { titleNumber } from './display-number';
import type { FormAction, FormDef, Many2OneSource, Option, SmartButton } from '../../views/form/types';
import { NEEDS, ORDER_PATH, recordPath } from './links';
import { withCustomerCreate } from './customer-quick-create';
import { LinePricing } from './wholesale/LinePricing';
import { overLimit, overLimitText, packagingCellOf, scanInto, useUnderMark, lineUnitsFor } from './wholesale/lines';
import { applyProposal, fetchQuotePrices, lineMoney, liveLineAmounts, liveQuoteTotals, parsePercentBp, percentInput, pricingKey, type PricedLine } from './wholesale/pricing';
import { unitLabel } from '../../i18n/seed-label';

/** quotes.get, plus (an accepted quote) whether its order has nothing left to invoice (orders.get invoiceStatus). */
export type Quote = NonNullable<OpOutput<typeof quotesGet>> & { orderInvoiced?: boolean };

/**
 * GW2 (PricedLine): `price` is Prix unitaire as typed — the list price when the line has a Rem.% (the net
 * is made with the server's rounding when saving), else the net —, `discount` the Rem.%, and the proposal
 * the server gave for (customer, item, unit, quantity).
 */
export interface LineDraft extends PricedLine {
  key: string;
  quoteLineId?: string | null;
  item: Option | null;
  description: string;
  qty: string;
  unitId: string | null;
  price: string;
  vatRateBp: string | null;
  /** The database's amounts of the saved line; dropped as soon as the line is edited. */
  saved: { ht: number; vat?: number; ttc?: number } | null;
  /** VAT mode of the saved quote this line came from (undefined on new lines: uses company mode). */
  pricesIncludeVat?: boolean;
}

export interface QuoteDraft {
  original?: Quote;
  pricesIncludeVat?: boolean;
  customer: Option | null;
  validUntil: string | null;
  lines: LineDraft[];
  /** The project the quote is for (quotes.create projectId): set only by a prefill (C1b, a won tender's project); kept by the database. */
  project?: Option | null;
  /** A new quote only: one id for the whole form, so that pressing again after a lost answer finds the same quote. */
  clientEventId?: string;
}

/** What a won tender hands to a new quote (navigation state `{ prefill }`, Marchés next.tsx): its customer and project, if any. */
export interface QuotePrefill {
  customer: { id: string; name: string } | null;
  project: { id: string; name: string } | null;
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
function refOf(v: unknown): { id: string; name: string } | null | 'bad' {
  if (v === null || v === undefined) return null;
  const r = v as { id?: unknown; name?: unknown };
  if (typeof r.id !== 'string' || !UUID.test(r.id) || typeof r.name !== 'string' || r.name.trim() === '' || r.name.length > 200) return 'bad';
  return { id: r.id, name: r.name };
}

/** The prefill of a new quote from the navigation state, or null when it is not what a won tender writes (every field is checked). */
export function parseQuotePrefill(state: unknown): QuotePrefill | null {
  const raw = state && typeof state === 'object' ? (state as { prefill?: unknown }).prefill : null;
  if (typeof raw !== 'string' || raw.length === 0 || raw.length > 2_000) return null;
  try {
    const v = JSON.parse(raw) as { customer?: unknown; project?: unknown };
    const customer = refOf(v.customer);
    const project = refOf(v.project);
    if (customer === 'bad' || project === 'bad' || (customer === null && project === null)) return null;
    return { customer, project };
  } catch {
    return null;
  }
}

/**
 * A new quote started from a won tender: its customer and project; the lines are typed by the person. The blank
 * form's empty starter line is not carried over (lead ruling 2026-11-30: the starter line is only for a quote
 * started blank; a pre-filled quote keeps only the lines it was given).
 */
export function quoteFromPrefill(base: QuoteDraft, p: QuotePrefill): QuoteDraft {
  return {
    ...base,
    lines: base.lines.filter((l) => !isBlankLine(l)),
    customer: p.customer ? { value: p.customer.id, label: p.customer.name } : base.customer,
    project: p.project ? { value: p.project.id, label: p.project.name } : null,
  };
}

/** Writes on a quote need sales.manage; without it the buttons are not drawn. */
const MANAGE = ['sales.manage'] as const;

let seq = 0;
const newKey = () => `new-${++seq}`;

/** An empty product line (quantity 1, VAT 20 %). */
export const newQuoteLine = (): LineDraft => ({ key: newKey(), quoteLineId: null, item: null, description: '', qty: '1', unitId: null, price: '', discount: '', priceRuleId: null, vatRateBp: '2000', saved: null, pricedKey: null, priceSource: 'catalog', needsListPrice: false, proposal: null });

/**
 * Ali 2026-11-30: a new quote opens with one empty line to type in (its key is fixed, 'new-start': the new form's
 * draft made again keeps the same row, so letters typed in its product field are never lost to a fresh row). A line still untouched (no product, no
 * description, no price, no Rem.%) is left out when checking and saving, so that starter line never blocks a save.
 */
export const isBlankLine = (l: LineDraft): boolean =>
  !l.quoteLineId && !l.item && !l.description.trim() && !l.price.trim() && !l.discount.trim();

/** The lines a save sends: the untouched empty ones left out. */
const filledLines = (d: QuoteDraft): QuoteDraft => (d.lines.some(isBlankLine) ? { ...d, lines: d.lines.filter((l) => !isBlankLine(l)) } : d);

// ---- choices --------------------------------------------------------------------------------

export const customers: Many2OneSource = {
  useOptions(text) {
    const t = text.trim();
    const q = useOp(customersList, {
      filters: ['active'],
      groupBy: null,
      // GA-05 / GA-06: name, phone, ICE or city, accents ignored (the server's 'all' search)
      search: t ? { field: 'all', text: t } : null,
      sort: { field: 'name', dir: 'asc' },
      offset: 0,
      limit: 8,
      groupKey: null,
    });
    return { options: (q.data?.rows ?? []).map((c) => ({ value: c.id, label: c.name })), loading: q.isPending };
  },
};

/** FW2 (MOS-UX-005): the quote's customer field, with "Créer « Nom »" for who may create a customer (partners.edit). */
const quoteCustomers: Many2OneSource = withCustomerCreate(customers);

/** GA-04: the catalogue's active items, asked from the server as typed (items.pick: code or name, accents ignored). */
const catalogue = itemPickSource();
const items: Many2OneSource = purchasePicker('item', {
  useOptions(text, onCreated, open) {
    const result = catalogue.useOptions(text, onCreated, open);
    const allowed = usePermissions().has('catalog.edit');
    const hint = allowed ? 'devisForm.productSetup' : 'devisForm.productAsk';
    return { ...result, hint: i18n.t(hint, { ns: 'ventes' }) };
  },
});

/** P5: show standard unit names in Arabic while keeping the stored DB code untouched. */
export function formatUnitOptionLabel(code: string): string {
  return unitLabel(code);
}

/** S4: short basis token shown on unit-price headers in BOTH FR and AR ("TTC" / "HT").
 * Uses the record's own pricesIncludeVat when present; falls back to the company setting only for a new draft. */
export function usePriceBasisLabel(draft?: unknown): string | null {
  const own = draft && typeof draft === 'object' ? (draft as { pricesIncludeVat?: boolean }).pricesIncludeVat : undefined;
  const q = useOp(meCompany, {}, { enabled: typeof own !== 'boolean' });
  if (typeof own === 'boolean') return own ? 'TTC' : 'HT';
  if (!q.data) return null;
  return q.data.pricesIncludeVat ? 'TTC' : 'HT';
}

export function useUnitOptions(): Option[] {
  const q = useOp(unitsList, {});
  return (q.data ?? []).map((u) => ({ value: u.id, label: formatUnitOptionLabel(u.code) }));
}

export function formatVatOptionLabel(r: { rateBp: number; label: string | null }): string {
  if (r.rateBp === 0 && r.label === 'Exonéré') return i18n.t('parametres.vatExempt', { ns: 'ventes' });
  if (r.rateBp === 0 && r.label === 'Exonéré (0 %)') {
    const pct0 = i18n.dir() === 'rtl' ? '\u20660 %\u2069' : '0 %';
    return `${i18n.t('parametres.vatExempt', { ns: 'ventes' })} (${pct0})`;
  }
  // P5: in Arabic, replace default French seeded labels like "TVA 20 %" with the localized Arabic rate label.
  const isDefaultFrenchVat = r.label !== null && /^TVA\s+\d+(?:[.,]\d+)?\s*%$/i.test(r.label.trim());
  const raw = (i18n.dir() === 'rtl' && isDefaultFrenchVat) || r.label === null
    ? i18n.t('devisForm.vatRate', { ns: 'ventes', rate: String(r.rateBp / 100).replace('.', ',') })
    : r.label;
  if (i18n.dir() === 'rtl' && /[\p{N}.,]+\s*%/u.test(raw)) {
    return /\p{Script=Arabic}/u.test(raw)
      ? raw.replace(/[\p{N}.,]+\s*%/gu, (m) => `\u2066${m}\u2069`)
      : `\u2066${raw}\u2069`;
  }
  return raw;
}

export function useVatOptions(): Option[] {
  const q = useOp(vatRates, {});
  return (q.data ?? [])
    .filter((r) => r.active)
    .map((r) => ({ value: String(r.rateBp), label: formatVatOptionLabel(r) }));
}

/** VAT 2026: the rates a NEW sales line may take (7 % / 14 % hidden from 2026; the document is dated today). */
export function useSalesVatOptions(): Option[] {
  return vatOptionsFor(useVatOptions(), null);
}

/** VAT 2026: a line's choices, its own saved rate kept so it still reads (the banner asks to change it). */
export function useSalesVatLineOptions(line: { vatRateBp: string | null }): Option[] {
  return withLineRate(vatOptionsFor(useVatOptions(), null, { keep: line.vatRateBp }), line.vatRateBp);
}

/**
 * T5 (2026-12-18): a saved line always reads its rate, as a TVA chip, even when the company's rate list does not hold
 * it (switched off, not loaded yet): "TVA 10 %" was missing while 20 % showed. Display only: the rate is the line's own.
 */
export function withLineRate(options: Option[], rate: string | null): Option[] {
  if (rate === null || rate === '' || options.some((o) => o.value === rate)) return options;
  const bp = Number(rate);
  if (!Number.isInteger(bp) || bp < 0) return options;
  return [...options, { value: rate, label: formatVatOptionLabel({ rateBp: bp, label: null }) }];
}

export { useCustomerBlock } from './customer-address';

/** Item names for lines already saved (the quote stores the item id, the description and the unit): one items.names call for all the lines (GA-04). */
export { useItemName };

// ---- record <-> draft ---------------------------------------------------------------------------

function toDraft(rec: Quote | null): QuoteDraft {
  if (!rec) return { customer: null, validUntil: null, lines: [{ ...newQuoteLine(), key: 'new-start' }], project: null, clientEventId: crypto.randomUUID() };
  return {
    original: rec,
    pricesIncludeVat: rec.pricesIncludeVat,
    customer: { value: rec.customerId, label: rec.customerName },
    project: rec.projectId ? { value: rec.projectId, label: '' } : null,
    validUntil: rec.validUntil,
    lines: rec.lines.map((l) => {
      // V-47: a line kept with its list price and Rem.% shows them; else its net
      const withDiscount = l.listPriceCentimes !== null && l.listPriceCentimes !== undefined && l.discountBp !== null && l.discountBp !== undefined;
      const line: LineDraft = {
        key: l.quoteLineId ?? `${rec.id}-${l.position}`,
        quoteLineId: l.quoteLineId,
        item: l.itemId ? { value: l.itemId, label: '' } : null,
        description: l.description,
        qty: qtyInput(l.qty),
        unitId: l.unitId,
        price: moneyInput(withDiscount ? l.listPriceCentimes! : l.unitPriceCentimes),
        discount: withDiscount ? percentInput(l.discountBp) : '',
        priceRuleId: l.priceRuleId ?? null,
        vatRateBp: String(l.vatRateBp),
        saved: { ht: l.htCentimes, vat: l.vatCentimes, ttc: l.ttcCentimes },
        pricesIncludeVat: rec.pricesIncludeVat,
        pricedKey: null,
        priceSource: l.priceSource ?? 'catalog',
        needsListPrice: false,
        proposal: null,
      };
      // a saved line is not priced again until its customer, item, unit or quantity changes
      return { ...line, pricedKey: pricingKey(rec.customerId, line) };
    }),
  };
}

function needsProposal(customerId: string | null, line: LineDraft): boolean {
  if (line.priceSource === 'manual' && !line.needsListPrice) return false;
  const key = pricingKey(customerId, line);
  return key !== null && key !== line.pricedKey;
}

function samePrice(a: LineDraft, b: LineDraft): boolean {
  return a.price === b.price && a.discount === b.discount && a.priceSource === b.priceSource && a.priceRuleId === b.priceRuleId;
}

function sameBasis(a: LineDraft, b: LineDraft): boolean {
  return a.item?.value === b.item?.value && a.unitId === b.unitId && parseQty(a.qty) === parseQty(b.qty);
}

/** `held` = the lines the server holds: a line goes without its price only when it is there with that same price. */
async function linesInput(client: ApiClient, draft: QuoteDraft, held?: Map<string, LineDraft>) {
  const customerId = draft.customer!.value;
  const lines = [...draft.lines];
  const pending = lines.flatMap((line, i) => needsProposal(customerId, line) ? [i] : []);
  if (pending.length) {
    const answer = await fetchQuotePrices(client, customerId, pending.map(i => lines[i]!), draft.pricesIncludeVat);
    if (answer.lines.length !== pending.length) throw new ApiFailure(0, 'bad_answer');
    pending.forEach((index, i) => {
      const line = lines[index]!;
      lines[index] = applyProposal(line, pricingKey(customerId, line)!, answer.lines[i]!);
    });
  }
  return lines.map((l) => {
    const fields = {
      // a line the draft no longer holds is written again as a new one
      ...(held && l.quoteLineId !== undefined ? { quoteLineId: held.has(l.key) ? l.quoteLineId : null } : {}),
      ...(l.item ? { itemId: l.item.value } : {}),
      ...(l.description.trim() ? { description: l.description.trim() } : {}),
      ...(l.unitId ? { unitId: l.unitId } : {}),
      qty: parseQty(l.qty) ?? 0,
      vatRateBp: Number(l.vatRateBp ?? 0),
    };
    const original = held?.get(l.key);
    if (l.quoteLineId && original && samePrice(l, original) && (sameBasis(l, original) || l.priceSource === 'manual')) {
      return fields;
    }
    const m = lineMoney(l);
    if (!m) throw new ApiFailure(400, 'price_required');
    return {
      ...fields,
      unitPriceCentimes: m.net,
      // display fields (0089): the server keeps them only when they give the net sent
      priceSource: l.priceSource,
      listPriceCentimes: l.priceSource === 'manual' ? parseMoney(l.price) : m.listPriceCentimes,
      discountBp: m.discountBp,
      priceRuleId: m.priceRuleId,
    };
  });
}

const edited = (l: LineDraft, patch: Partial<LineDraft>): LineDraft => ({ ...l, ...patch, saved: null });
/** A new item (picked or scanned): its own unit and a fresh proposal. */
const newItem = (l: LineDraft, item: Option | null, unitId: string | null = null): LineDraft => edited(l, {
  item, unitId, pricedKey: null, proposal: null, priceRuleId: null,
  ...(l.priceSource === 'manual' ? {} : { priceSource: 'catalog', price: '', discount: '' }),
});

/** L3: the sales order the quote became (quotes.get orderId), by its BC number. */
export function quoteSmartButtons(r: Quote): SmartButton[] {
  return r.orderId ? [{ id: 'order', labelKey: 'ventes:devisForm.smart.order', count: null, icon: 'sales', fit: true, to: recordPath(ORDER_PATH, r.orderId), needs: NEEDS.sales }] : [];
}

/** Late-payer warning (W5-3d), what the invoice will need from the customer (address, ICE) and the Calculateur links (1400) above the sheet. */
function QuoteDraftNotices(props: { draft: QuoteDraft; rec: Quote | null }) {
  return createElement(Fragment, null, createElement(QuoteLatePayerNotice, props), createElement(QuoteInvoiceNeeds, props), createElement(QuoteCalcLink, props));
}

/** The quote's own notices with the next-step panel (« Fait — et ensuite ? ») on top. */
function withNextStep(Own: ComponentType<{ rec: Quote }>): ComponentType<{ rec: Quote }> {
  return function QuoteNotices({ rec }: { rec: Quote }) {
    return createElement(Fragment, null, createElement(QuoteNextStep, { rec }), createElement(Own, { rec }));
  };
}

/** A line typed with a quantity of zero or less, or a negative price: its amount cannot be counted in the totals. */
export const lineToFix = (l: Pick<LineDraft, 'qty' | 'price' | 'saved'>): boolean =>
  l.saved === null && ((l.qty.trim() !== '' && (parseQty(l.qty) ?? 0) <= 0) || (l.price.trim() !== '' && (parseMoney(l.price) ?? -1) < 0));

export const DEVIS_FORM: FormDef<Quote, QuoteDraft, LineDraft> = {
  newIntro: QuoteGuideHint,
  key: 'ventes.devis.form',
  document: {
    labelKey: 'ventes:devisForm.preview.doc',
    listLabelKey: 'ventes:bureau.quotes',
    itemsLabelKey: 'ventes:bureau.lines',
    totalLabels: {
      'ventes:devisForm.totals.ht': 'views:bureau.htCentimes',
      'ventes:devisForm.totals.vat': 'ventes:devisForm.line.vat',
    },
    dates: (r, d) => [
      { labelKey: 'ventes:bureau.issued', value: r.quoteDate },
      { labelKey: 'ventes:bureau.valid', value: d.validUntil },
    ],
    party: (r) => r.customerName,
    details: CustomerAddress,
    editNeeds: MANAGE,
  },
  // GA-04: a save / Confirmer refreshes the quote's reads, not the shell and the catalogue lookups
  refresh: 'document',
  // GA-13: company VAT mode (HT vs TTC) for live line HT and totals before saving
  usesCompany: true,
  // GW2c (V-46): Odoo's orange credit alert above the sheet, warning only
  // + VAT 2026: a draft still carrying 7 % / 14 % (refused when sent)
  // + W5-3d: late-payer warning banner on new and open quotes (warns, never blocks)
  // + 1400: the Calculateur de devis entry points (calc.use): start a calculation, open the linked one, detach, copy
  draftNotice: QuoteDraftNotices,
  notice: withVatNotice<Quote>(withNextStep(QuoteCreditAlert), salesVatNotice((r) => ({ date: r.quoteDate, draft: r.status === 'draft', lines: r.lines }))),
  smartButtons: quoteSmartButtons,
  useRecord(id) {
    const q = useOp(quotesGet, { quoteId: id ?? '00000000-0000-4000-8000-000000000000', withRevision: true }, { enabled: id !== null });
    // Confirmed on this screen: its order is new, nothing is invoiced yet, so it is not read (one call saved).
    const [seenOpen, setSeenOpen] = useState<string | null>(null);
    if (q.data && q.data.status !== 'accepted' && seenOpen !== q.data.id) setSeenOpen(q.data.id);
    const orderId = q.data?.status === 'accepted' && seenOpen !== q.data.id ? q.data.orderId : null;
    const order = useOp(ordersGet, { orderId: orderId ?? '00000000-0000-4000-8000-000000000000' }, { enabled: !!orderId });
    const invoiced = order.data?.invoiceStatus === 'fully_invoiced';
    const data = useMemo(() => (q.data && invoiced ? { ...q.data, orderInvoiced: true } : q.data), [q.data, invoiced]);
    return { data, isPending: q.isPending || (!!orderId && order.isPending), error: q.error, refetch: () => void q.refetch() };
  },
  recordId: (r) => r.id,
  chatter: (r) => ({ recordType: 'quote', recordId: r.id }),
  title: (r) => (r ? titleNumber(r) : i18n.t('devisForm.newTitle', { ns: 'ventes' })),
  savedDraft: (r) => r.status === 'draft' ? {
    status: 'ventes:devisForm.savedDraft', total: 'ventes:devisForm.savedTotal', centimes: r.ttcCentimes,
  } : null,
  toDraft,
  // C1b: "Créer le devis" on a won tender (navigation state, never the URL)
  prefill: (state, base) => {
    const p = parseQuotePrefill(state);
    return p ? quoteFromPrefill(base, p) : null;
  },
  validate(draft) {
    const d = filledLines(draft);
    const e: ReturnType<FormDef<Quote, QuoteDraft>['validate']> = {};
    if (!d.customer) e.customer = 'required';
    if (d.lines.length === 0) e.lines = 'noLines';
    else if (d.lines.some((l) => (parseQty(l.qty) ?? 0) <= 0)) e.lines = 'positiveQuantity';
    else if (d.lines.some((l) => parseMoney(l.price) === null && !needsProposal(d.customer?.value ?? null, l))) e.lines = 'invalidAmount';
    else if (d.lines.some((l) => parsePercentBp(l.discount) === 'invalid')) e.lines = 'invalidNumber';
    else if (d.lines.some((l) => l.vatRateBp === null || (!l.item && !l.description.trim()))) e.lines = 'required';
    return e;
  },
  async save(client, draft, rec) {
    const d = filledLines(draft);
    let lines: Awaited<ReturnType<typeof linesInput>> | undefined;
    try {
      if (!rec) {
        lines = await linesInput(client, d);
        const r = await client.callOp(quotesCreate, { customerId: d.customer!.value, lines, projectId: d.project?.value ?? null, validUntil: d.validUntil, ...(d.clientEventId ? { clientEventId: d.clientEventId } : {}) });
        return r.id;
      }
      await saveDraft(rec, async () => found(await client.callOp(quotesGet, { quoteId: rec.id, withRevision: true })), async (base) => {
        const held = toDraft(base.revision ? base : d.original ?? base).lines;
        const same = d.lines.length === held.length && d.lines.every((l, i) => {
          const before = held[i]!;
          return l.key === before.key && l.description === before.description && l.vatRateBp === before.vatRateBp
            && sameBasis(l, before) && samePrice(l, before);
        });
        lines = same ? undefined : await linesInput(client, d, new Map(held.map(l => [l.key, l])));
        return { quoteId: rec.id, ...(lines ? { lines } : {}), validUntil: d.validUntil };
      }, (input) => client.callOp(quotesUpdate, input));
      return rec.id;
    } catch (e) {
      // GW2: under the proposal by more than the person's limit -> said with his maximum
      throw lines ? await overLimit(client, e, d.customer?.value ?? null, lines, d.pricesIncludeVat) : e;
    }
  },
  saveErrorText: overLimitText,
  saveErrorKeys: { ...QUOTE_REFUSALS, price_required: 'views:form.linePriceRequired', calc_linked: 'ventes:devisForm.errors.calc_linked', invalid_event: 'ventes:devisForm.errors.invalid_event' },
  canEdit: (r) => r === null || r.status === 'draft',
  status: (r) => r?.status ?? 'draft',
  steps: [
    { id: 'draft', labelKey: 'ventes:devisForm.steps.draft' },
    { id: 'sent', labelKey: 'ventes:devisForm.steps.sent' },
    { id: 'accepted', labelKey: 'ventes:devisForm.steps.accepted' },
  ],
  extraSteps: [
    { id: 'refused', labelKey: 'ventes:devisForm.steps.refused' },
    { id: 'expired', labelKey: 'ventes:devisForm.steps.expired' },
    { id: 'cancelled', labelKey: 'ventes:devisForm.steps.cancelled' },
  ],
  // Buttons per state as catalogued (ventes.md V-03-devis, V-03, V-03-cancelled, V-04). Confirmer = quotes.confirm
  // (draft or sent -> order in one transaction), Annuler = quotes.cancel (W10b-7). A 409 already_decided
  // (decided elsewhere meanwhile) reloads the quote and shows it as it now is (Fable task D).
  actions(r) {
    const a = (id: string, extra: Partial<FormAction<Quote>> = {}): FormAction<Quote> => ({ id, labelKey: `ventes:devisForm.actions.${id}` as FormAction<Quote>['labelKey'], ...extra });
    // V9: Aperçu = the document as the customer would see it (in the app, no public link). "Envoyer par
    // e-mail" is live (flow gap #2): its dialog shows what leaves, the send marks a draft as sent (send-document.tsx).
    const preview = a('preview', { opens: 'preview' });
    const confirm = (primary: boolean) => a('confirm', { primary, keepOnPhone: true, reloadOnDecided: true, needs: MANAGE, errorKeys: QUOTE_REFUSALS, run: async (c, q) => {
      const done = await c.callOp(quotesConfirm, { quoteId: q.id, ...expectedOf(q) });
      // « Fait — et ensuite ? »: the panel above the accepted quote (next-step.tsx)
      markDone('quote-confirmed', q.id);
      return done;
    } });
    const cancel = a('cancel', {
      destructive: true,
      confirm: { titleKey: 'ventes:devisForm.cancelConfirm.title', bodyKey: 'ventes:devisForm.cancelConfirm.body', confirmKey: 'ventes:devisForm.cancelConfirm.title' },
      reloadOnDecided: true,
      needs: MANAGE,
      run: (c, q) => c.callOp(quotesCancel, { quoteId: q.id }),
    });
    const email = (primary: boolean) => a('email', { primary, needs: MANAGE, dialog: QuoteSendDialog });
    const proforma = (primary: boolean) => a('proforma', { primary, needs: MANAGE, dialog: QuoteProFormaDialog });
    if (!r) return [a('email', { primary: true, stub: true }), a('confirm', { stub: true }), a('preview', { stub: true })];
    switch (r.status) {
      case 'draft':
        return [email(true), proforma(true), confirm(false), preview, cancel];
      case 'sent':
        return [email(false), confirm(true), proforma(false), preview, cancel];
      case 'accepted':
        // « Créer la facture »: the accepted quote's order, through the existing order -> invoice dialog (no accounting here).
        // cancelling an order is not quotes.cancel: stub
        // an order invoiced in full has no invoice left to make: no button for it
        return r.orderInvoiced
          ? [preview, proforma(false), a('cancel', { stub: true })]
          : [...(r.orderId ? [a('invoice', { primary: true, needs: MANAGE, dialog: QuoteInvoiceDialog })] : []), proforma(false), preview, a('cancel', { stub: true })];
      case 'cancelled':
        // read-only; no "Mettre en devis" (Fable ruling, task D)
        return [preview];
      default:
        return [preview];
    }
  },
  // 409 already_decided: quotes.get says whether the quote became an order meanwhile (orderId and the
  // order's printed number). The order is shown as the quote's "Bon de commande" state (the order screen
  // comes with the Commandes list, orders.get), with a line naming the order.
  async onDecided(c, q) {
    const now = await c.callOp(quotesGet, { quoteId: q.id });
    return now?.orderId ? i18n.t('devisForm.decidedToOrder', { ns: 'ventes', order: now.orderDisplayNumber ?? '' }) : null;
  },
  // Keep the source and any existing number. Only an unissued draft can be removed.
  gear(r) {
    if (!r) return [];
    const remove: FormAction<Quote> = {
      id: 'delete', labelKey: 'ventes:devisForm.gear.delete', needs: MANAGE,
      destructive: true, requiresClean: true, reloadOnDecided: true,
      confirm: {
        titleKey: 'views:actionsMenu.removeQuote', bodyKey: 'views:actionsMenu.removeQuoteBody',
        confirmKey: 'ventes:devisForm.gear.delete', values: (q) => ({ customer: q.customerName }),
      },
      run: (c, q) => c.callOp(quotesCancel, { quoteId: q.id, draftOnly: true }),
    };
    return [
      // V9: Imprimer = the server's PDF (the reference's sub-menu has one report for a quote: Devis / Commande)
      { id: 'print', labelKey: 'ventes:devisForm.gear.print', pdf: 'quote' } as FormAction<Quote>,
      { id: 'duplicate', labelKey: 'ventes:devisForm.gear.duplicate', needs: MANAGE, requiresClean: true, dialog: CopyToQuoteDialog },
      ...(r.status === 'draft' ? [remove] : []),
      ...(r.status === 'draft' ? [{ id: 'markSent', labelKey: 'ventes:devisForm.gear.markSent', needs: MANAGE, errorKeys: QUOTE_REFUSALS, run: (c, q) => c.callOp(quotesSend, { quoteId: q.id, ...expectedOf(q) }) } as FormAction<Quote>] : []),
      ...(r.status === 'sent'
        ? [{ id: 'markRefused', labelKey: 'ventes:devisForm.gear.markRefused', needs: MANAGE, reloadOnDecided: true, run: (c, q) => c.callOp(quotesRefuse, { quoteId: q.id }) } as FormAction<Quote>]
        : []),
      { ...shareRecord<Quote>(), needs: MANAGE },
    ];
  },
  left: [
    {
      id: 'customer',
      labelKey: 'ventes:devisForm.customer',
      widget: 'many2one',
      required: true,
      placeholderKey: 'ventes:devisForm.customerPlaceholder',
      opens: 'customer',
      get: (d) => d.customer,
      set: (d, v) => ({ ...d, customer: (v as Option | null) ?? null }),
      // the database keeps the customer of a saved quote (quotes.update has no customer)
      readOnly: (r) => r !== null,
      // FW2 (MOS-UX-005): a new name offers "Créer « Nom »" (the short client card), then the new customer is picked here
      source: quoteCustomers,
      hintAlways: true, // a warning or the record's data: stays written under the field (not behind the "i")
      useHint: (d) => useCustomerBlock(d.customer),
    },
    // C1b: the project of a quote made from a won tender (read-only; shown on the new quote only, quotes.get gives no name)
    { id: 'project', labelKey: 'ventes:devisForm.project', widget: 'char', get: (d) => d.project?.label ?? '', readOnly: () => true, useHidden: (d, r) => r !== null || !d.project },
    { id: 'billingAddress', labelKey: 'ventes:devisForm.billingAddress', widget: 'many2one', get: () => null, stub: true },
    { id: 'deliveryAddress', labelKey: 'ventes:devisForm.deliveryAddress', widget: 'many2one', get: () => null, stub: true },
  ],
  right: [
    {
      id: 'validUntil',
      labelKey: 'ventes:devisForm.validUntil',
      widget: 'date',
      get: (d) => d.validUntil,
      set: (d, v) => ({ ...d, validUntil: (v as string | null) ?? null }),
    },
    { id: 'quoteDate', labelKey: 'ventes:devisForm.quoteDate', widget: 'date', get: (_d, r) => r?.quoteDate ?? null },
    // GW3: the quote's Vendeur (0166; the customer's rep, else the author), read-only, once the server sends it
    { id: 'salesperson', labelKey: 'ventes:reps.salesperson', widget: 'char', get: (_d, r) => r?.salespersonName ?? '', readOnly: () => true, hidden: (r) => !r?.salespersonName },
    { id: 'paymentTerms', labelKey: 'ventes:devisForm.paymentTerms', widget: 'many2one', get: () => null, stub: true },
  ],
  tabs: [
    { id: 'lines', labelKey: 'ventes:devisForm.tabLines' },
    // V-03 / V-03-cancelled: "Produits optionnels" only while it is a quote (new, Devis, Envoyé)
    { id: 'optional', labelKey: 'ventes:devisForm.tabOptional', stub: true, when: (r) => r === null || r.status === 'draft' || r.status === 'sent' },
    { id: 'other', labelKey: 'ventes:devisForm.tabOther', stub: true },
  ],
  lines: {
    get: (d) => d.lines,
    set: (d, lines) => ({ ...d, lines }),
    key: (l) => l.key,
    newLine: newQuoteLine,
    addButton: true,
    // GW2: the proposal of changed lines, the person's limit, the Remise button (V-49)
    extra: LinePricing,
    stubLinks: ['views:form.addSection', 'views:form.addNote', 'views:form.catalog'],
    columns: [
      {
        id: 'product',
        labelKey: 'ventes:devisForm.line.product',
        widget: 'many2one',
        width: 130,
        wrap: true,
        get: (l) => l.item,
        set: (l, v) => {
          const item = (v as (Option & { baseUnitId?: string }) | null) ?? null;
          return item?.value === l.item?.value ? l : newItem(l, item, item?.baseUnitId);
        },
        source: items,
        useDisplay: (l) => useItemName(l.item?.value ?? null) || l.item?.label || '',
        // GW1: a scanned code + Enter fills the item and the code's unit (items.find_by_code)
        useEnterText: scanInto<LineDraft>((l, hit) => newItem(l, hit.item, hit.unitId)),
      },
      { id: 'description', labelKey: 'ventes:devisForm.line.description', widget: 'char', width: 110, wrap: true, get: (l) => l.description, set: (l, v) => edited(l, { description: String(v) }) },
      { id: 'qty', labelKey: 'ventes:devisForm.line.qty', widget: 'number', positive: true, width: 70, get: (l) => l.qty, set: (l, v) => edited(l, { qty: String(v) }) },
      {
        id: 'unit',
        labelKey: 'ventes:devisForm.line.unit',
        widget: 'selection',
        width: 68,
        get: (l) => l.unitId,
        set: (l, v) => edited(l, { unitId: (v as string | null) ?? null }),
        useOptions: useUnitOptions,
        // I-99: with an item, only its units marked for sale
        useLineOptions: lineUnitsFor('sale'),
      },
      // I-103 / I-104: the line's unit when it is a packaging, and its quantity (optional, hidden)
      { id: 'packagingQty', labelKey: 'ventes:wholesale.line.packagingQty', widget: 'number', width: 103, optional: 'hide', get: () => '', useDisplay: packagingCellOf('qty') },
      { id: 'packaging', labelKey: 'ventes:wholesale.line.packaging', widget: 'char', width: 140, optional: 'hide', get: () => '', useDisplay: packagingCellOf('name') },
      { id: 'price', labelKey: 'ventes:devisForm.line.price', widget: 'money', width: 100, useHeaderSuffix: usePriceBasisLabel, get: (l) => l.price, set: (l, v) => edited(l, { price: String(v), priceSource: 'manual', needsListPrice: false, priceRuleId: null }), useMark: useUnderMark },
      // V-47 / V-48: Rem.% (optional, shown), filled by the proposal
      { id: 'discount', labelKey: 'ventes:wholesale.line.discount', widget: 'number', width: 76, optional: 'show', whenSet: true, get: (l) => l.discount,
        set: (l, v) => edited(l, { discount: String(v), priceSource: 'manual', priceRuleId: null,
          needsListPrice: l.priceSource === 'manual' ? l.needsListPrice : l.price === '' }), useMark: useUnderMark },
      { id: 'vat', labelKey: 'ventes:devisForm.line.vat', widget: 'selection', width: 112, get: (l) => l.vatRateBp, set: (l, v) => edited(l, { vatRateBp: (v as string | null) ?? null }), useOptions: useSalesVatOptions, useLineOptions: useSalesVatLineOptions },
      {
        id: 'ht',
        labelKey: 'ventes:devisForm.line.ht',
        widget: 'amount',
        width: 128,
        get: (l, ctx) => l.saved?.ht ?? liveLineAmounts(l, l.pricesIncludeVat ?? ctx?.company?.pricesIncludeVat ?? false)?.ht ?? null,
      },
    ],
  },
  preview: {
    pdf: 'quote',
    docKey: 'ventes:devisForm.preview.doc',
    // a draft has no number (it is numbered when sent): the server's draft mark instead, as on its PDF
    number: (r) => (r.status === 'draft' ? null : r.displayNumber),
    mark: (r) => (r.status === 'draft' ? 'draft' : r.status === 'cancelled' ? 'cancelled' : null),
    customer: (r) => r.customerName,
    partnerId: (r) => r.customerId,
    pricesIncludeVat: (r) => r.pricesIncludeVat,
    dates: (r) => [
      { labelKey: 'ventes:devisForm.quoteDate', date: r.quoteDate },
      { labelKey: 'ventes:devisForm.validUntil', date: r.validUntil },
    ],
    lines: (r) =>
      r.lines.map((l) => ({
        key: String(l.position),
        description: l.description,
        qty: l.qty,
        unitPriceCentimes: l.unitPriceCentimes,
        listPriceCentimes: l.listPriceCentimes ?? null,
        discountBp: l.discountBp ?? null,
        vatRateBp: l.vatRateBp,
        htCentimes: l.htCentimes,
      })),
    awaitsAnswer: (r) => r.status === 'sent',
  },
  totals: (r, d, ctx) => {
    if (r && (!d || (d.lines.length === r.lines.length && d.lines.every((l) => l.saved !== null)))) {
      return [
        { labelKey: 'ventes:devisForm.totals.ht', centimes: r.htCentimes },
        { labelKey: 'ventes:devisForm.totals.vat', centimes: r.vatCentimes },
        { labelKey: 'ventes:devisForm.totals.ttc', centimes: r.ttcCentimes, big: true },
      ];
    }
    // Live test 2026-12-14: a negative quantity made the totals vanish (and a sum without that line would be wrong).
    // Now the totals area stays and says « à corriger » until the line is fixed; the message sits under the field.
    if (d && d.lines.some(lineToFix)) {
      return [
        { labelKey: 'ventes:devisForm.totals.ht', centimes: 0, pending: true },
        { labelKey: 'ventes:devisForm.totals.vat', centimes: 0, pending: true },
        { labelKey: 'ventes:devisForm.totals.ttc', centimes: 0, big: true, pending: true },
      ];
    }
    const includeVat = d?.pricesIncludeVat ?? r?.pricesIncludeVat ?? ctx?.company?.pricesIncludeVat ?? false;
    const live = d ? liveQuoteTotals(d.lines, includeVat) : null;
    return live
      ? [
          { labelKey: 'ventes:devisForm.totals.ht', centimes: live.ht },
          { labelKey: 'ventes:devisForm.totals.vat', centimes: live.vat },
          { labelKey: 'ventes:devisForm.totals.ttc', centimes: live.ttc, big: true },
        ]
      : [];
  },
};
