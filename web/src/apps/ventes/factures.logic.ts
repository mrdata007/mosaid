// V5 "Créer une facture" — what the dialog sends, kept apart from the screen so it can be tested.
// Rules (verdict A3, web brief V5): one clientEventId per click target, made when the dialog OPENS and
// reused on every retry (the database answers the same draft for the same id + content, 0074); for a
// selection, one id per order for the whole loop, and one result per order (made / refused + reason).
// The content of a request is fixed the first time it is built, so a retry sends exactly the same body.
//
// Web brief V5-fix (Verdict 0077, like Odoo): an order is invoiced by its LINES, delivered or not. One
// invoices.create per order with every order line that still has something to invoice (orders.get
// toInvoiceLineQty > 0; the basis follows the item's invoice policy, the server's rule): item, text,
// unit, price and rate copied from orders.get, qty = toInvoiceLineQty, salesOrderLineId = orderLineId.
// Nothing is computed here. No line left: 'over' when something is already invoiced or on a draft,
// else 'nothing'. The server's ceiling (over_invoiced) gives 'over' too. Posting moves no stock for
// order lines (0077), so the draft posts without a location.
// "Bons de livraison à facturer" stays on invoices.create_from_deliveries (one draft from chosen notes).
import { invoicesCreate, invoicesCreateDeposit, invoicesCreateFromDeliveries, invoicesGet, ordersGet, type OpInput, type OpOutput } from '@erp/contract';
import type { ApiClient } from '../../api/client';
import { ApiFailure } from '../../api/errors';
import { parseMoney } from '../../views/form/parse';
import { priceDotAmbiguous } from './factures.draft';

export type OrderInput = Omit<OpInput<typeof invoicesCreate>, 'clientEventId'>;
export type DeliveriesInput = Omit<OpInput<typeof invoicesCreateFromDeliveries>, 'clientEventId'>;
export type CreateInput = OrderInput | DeliveriesInput;
type Order = NonNullable<OpOutput<typeof ordersGet>>;

export type Refusal = 'nothing' | 'over' | 'cancelled' | 'linked' | 'partner' | 'changed' | 'price' | 'network' | 'forbidden' | 'other';

export const ORDER_PATH = '/a/ventes/commandes';
export const INVOICE_PATH = '/a/ventes/factures';

export interface InvoiceResult {
  /** The order id, or 'deliveries' for one invoice from chosen delivery notes. */
  key: string;
  /** The order's BC number when known (else empty). */
  label: string;
  invoiceId?: string;
  refusal?: Refusal;
  /** 'over': where the order's invoices are (its one live invoice, several: the customer's invoices, else the order). */
  link?: string;
  /** Asking again can help (no answer, server error); the same event id is reused. */
  retry: boolean;
}

/** One dialog's run: its event ids (made at once, when the dialog opens) and the request bodies once built. */
export class InvoiceRun {
  private readonly events = new Map<string, string>();
  private readonly inputs = new Map<string, CreateInput>();
  private readonly labels = new Map<string, string>();
  private readonly links = new Map<string, string>();

  constructor(keys: readonly string[], newId: () => string = () => crypto.randomUUID()) {
    for (const k of keys) this.events.set(k, newId());
  }

  eventOf(key: string): string {
    const id = this.events.get(key);
    if (!id) throw new Error(`no event for ${key}`);
    return id;
  }

  input(key: string): CreateInput | undefined {
    return this.inputs.get(key);
  }

  keep(key: string, input: CreateInput, label = '', link = ''): void {
    if (!this.inputs.has(key)) this.inputs.set(key, input);
    if (label) this.labels.set(key, label);
    if (link) this.links.set(key, link);
  }

  label(key: string): string {
    return this.labels.get(key) ?? '';
  }

  link(key: string): string | undefined {
    return this.links.get(key);
  }
}

/** A failed call -> the plain reason shown in the dialog. */
export function refusalOf(e: unknown): { refusal: Refusal; retry: boolean } {
  if (!(e instanceof ApiFailure)) return { refusal: 'other', retry: false };
  if (e.code === 'network' || e.status >= 500) return { refusal: 'network', retry: true };
  if (e.code === 'over_invoiced') return { refusal: 'over', retry: false };
  if (e.code === 'document_linked') return { refusal: 'linked', retry: false };
  if (e.code === 'partner_mismatch') return { refusal: 'partner', retry: false };
  if (e.code === 'invalid_event') return { refusal: 'changed', retry: false };
  if (e.code === 'price_required') return { refusal: 'price', retry: false };
  if (e.status === 403) return { refusal: 'forbidden', retry: false };
  return { refusal: 'other', retry: false };
}

/**
 * Where the order's invoices are: its one live invoice; several = the invoices list on the order's customer
 * (L4: invoices.list cannot filter on an order; the customer's list holds them all); none live = the order.
 */
export function invoicesLink(order: Order): string {
  const live = order.invoices.filter((x) => x.kind === 'invoice' && x.status !== 'cancelled' && x.isDeposit !== true);
  if (live.length === 1) return `${INVOICE_PATH}/${encodeURIComponent(live[0]!.id)}`;
  if (live.length > 1) return `${INVOICE_PATH}?${new URLSearchParams({ q: `customer:${order.customerName}` }).toString()}`;
  return `${ORDER_PATH}/${encodeURIComponent(order.id)}`;
}

/** One invoice line per order line still to invoice, copied from orders.get (nothing computed). */
function lineOf(l: Order['lines'][number]): OrderInput['lines'][number] {
  return {
    ...(l.itemId ? { itemId: l.itemId } : {}),
    ...(l.description ? { description: l.description } : {}),
    ...(l.unitId ? { unitId: l.unitId } : {}),
    qty: Number(l.toInvoiceLineQty),
    unitPriceCentimes: l.unitPriceCentimes,
    vatRateBp: l.vatRateBp,
    salesOrderLineId: l.orderLineId,
  };
}

/** What to send for one order: its lines still to invoice, or why there is nothing. */
export async function planOrder(client: ApiClient, orderId: string): Promise<{ label: string; input?: OrderInput; refusal?: Refusal; link?: string }> {
  const order = await client.callOp(ordersGet, { orderId });
  if (!order) return { label: '', refusal: 'nothing' };
  const label = order.displayNumber;
  if (order.status === 'cancelled') return { label, refusal: 'cancelled' };
  const link = invoicesLink(order);
  const lines = order.lines.filter((l) => Number(l.toInvoiceLineQty) > 0).map(lineOf);
  if (lines.length > 0) return { label, link, input: { customerId: order.customerId, salesOrderId: order.id, lines, invoiceDate: null, dueDate: null } };
  // nothing left: already on an invoice or a draft, or nothing invoiceable yet ('delivery' items not delivered)
  if (order.lines.some((l) => Number(l.invoicedLineQty) > 0)) return { label, refusal: 'over', link };
  return { label, refusal: 'nothing' };
}

async function send(client: ApiClient, run: InvoiceRun, key: string, input: CreateInput): Promise<InvoiceResult> {
  const clientEventId = run.eventOf(key);
  try {
    const { id } =
      'deliveryNoteIds' in input ? await client.callOp(invoicesCreateFromDeliveries, { clientEventId, ...input }) : await client.callOp(invoicesCreate, { clientEventId, ...input });
    return { key, label: run.label(key), invoiceId: id, retry: false };
  } catch (e) {
    const r = refusalOf(e);
    const link = r.refusal === 'over' ? run.link(key) : undefined;
    return { key, label: run.label(key), ...r, ...(link ? { link } : {}) };
  }
}

/** One draft per order, one after the other; a refusal of one order never stops the others. */
export async function invoiceOrders(client: ApiClient, run: InvoiceRun, orderIds: readonly string[]): Promise<InvoiceResult[]> {
  const out: InvoiceResult[] = [];
  for (const orderId of orderIds) {
    let input = run.input(orderId);
    if (!input) {
      try {
        const plan = await planOrder(client, orderId);
        if (!plan.input) {
          const link = plan.refusal === 'over' ? plan.link : undefined;
          out.push({ key: orderId, label: plan.label, refusal: plan.refusal ?? 'nothing', retry: false, ...(link ? { link } : {}) });
          continue;
        }
        run.keep(orderId, plan.input, plan.label, plan.link);
        input = plan.input;
      } catch (e) {
        out.push({ key: orderId, label: run.label(orderId), ...refusalOf(e) });
        continue;
      }
    }
    out.push(await send(client, run, orderId, input));
  }
  return out;
}

export const DELIVERIES_KEY = 'deliveries';

/** One draft from chosen posted delivery notes (one customer; the database checks it). */
export async function invoiceDeliveries(client: ApiClient, run: InvoiceRun, noteIds: readonly string[]): Promise<InvoiceResult> {
  run.keep(DELIVERIES_KEY, { deliveryNoteIds: [...noteIds].sort(), invoiceDate: null });
  return send(client, run, DELIVERIES_KEY, run.input(DELIVERIES_KEY)!);
}

// ---- Facture d'acompte (1568, invoices.create_deposit) ------------------------------------------------------------
// Live only for ONE open (confirmed, not locked) order: several orders or delivery notes keep the two Acompte
// choices disabled with their reason. Mode 'percent': 1 to 99 % typed (2 decimals at most), sent as basis points;
// mode 'amount': a TTC in dirhams above 0 and strictly under what remains (order TTC minus its live deposits:
// draft + posted deposit invoices, minus posted credit notes on them). The figure shown is the TTC the database will
// write (percent: round(order TTC x bp / 10000), the same half-up rounding); the database checks the ceiling again
// (deposit_over_order) and splits the VAT. Money rule as "Nouvelle facture" (factures.draft.ts NewInvoiceWrite): one
// event id made when the dialog opens; the body is fixed by the first click; "Réessayer" sends the same id and body;
// only a refusal certain to have written nothing frees the fields and makes a new id.

export type DepositMode = 'percent' | 'amount';
export type DepositInput = Omit<OpInput<typeof invoicesCreateDeposit>, 'clientEventId'>;

/** Why the Acompte choices stay disabled (said beside them); 'live' = they can be chosen. */
export type DepositAvailability = 'live' | 'loading' | 'several' | 'deliveries' | 'notOpen' | 'locked' | 'unreadable' | 'full';

/** The order figures the deposit checks need: its TTC and the TTC its live deposits already take. */
export interface DepositBasis {
  orderId: string;
  orderTtcCentimes: number;
  liveDepositsCentimes: number;
}

/** What is left for a new deposit: order TTC minus live deposits (a new deposit must stay strictly under it). */
export const depositRoom = (b: DepositBasis): number => b.orderTtcCentimes - b.liveDepositsCentimes;

/** Whether the Acompte choices are live for what the dialog was opened on. */
export function depositAvailability(kind: 'orders' | 'deliveries', count: number, order: { status: string; locked: boolean } | null | undefined, basis: DepositBasis | null | undefined, failed = false): DepositAvailability {
  if (kind === 'deliveries') return 'deliveries';
  if (count !== 1) return 'several';
  if (failed) return 'unreadable';
  if (order === undefined || basis === undefined) return 'loading';
  if (order === null || basis === null || order.status !== 'open') return 'notOpen';
  if (order.locked) return 'locked';
  return depositRoom(basis) <= 1 ? 'full' : 'live';
}

/**
 * The order's live deposits (TTC): its deposit invoices not cancelled, minus the posted credit notes on them. Read
 * from invoices.get (orders.get names them, without amounts); credit notes are read only when there is a deposit.
 */
export async function depositBasisOf(client: ApiClient, order: Order): Promise<DepositBasis> {
  const deposits = order.invoices.filter((x) => x.kind === 'invoice' && x.isDeposit === true && x.status !== 'cancelled');
  let live = 0;
  if (deposits.length > 0) {
    const ids = new Set(deposits.map((x) => x.id));
    const credits = order.invoices.filter((x) => x.kind === 'credit_note' && x.status === 'posted');
    const read = await Promise.all([...deposits, ...credits].map((x) => client.callOp(invoicesGet, { invoiceId: x.id })));
    for (const inv of read) {
      if (!inv) continue;
      if (inv.kind === 'invoice' && ids.has(inv.id)) live += inv.ttcCentimes;
      else if (inv.kind === 'credit_note' && inv.status === 'posted' && inv.corrects && ids.has(inv.corrects.invoiceId)) live -= inv.ttcCentimes;
    }
  }
  return { orderId: order.id, orderTtcCentimes: order.ttcCentimes, liveDepositsCentimes: Math.max(live, 0) };
}

/** "30", "12,5", "12.25 %" -> basis points (1250); null when not a number with at most 2 decimals. */
export function percentBpOf(text: string): number | null {
  const s = text.replace(/[\s\u00a0\u202f]/g, '').replace(/%$/, '').replace(',', '.');
  const m = /^(\d{1,3})(?:\.(\d{1,2}))?$/.exec(s);
  if (!m) return null;
  return Number(m[1]) * 100 + Number((m[2] ?? '').padEnd(2, '0'));
}

/** The deposit TTC of a percentage: round(order TTC x bp / 10000), half up (exact for any size: BigInt). */
export function depositOfPercent(orderTtcCentimes: number, bp: number): number {
  const p = BigInt(orderTtcCentimes) * BigInt(bp);
  return Number((p * 2n + 10000n) / 20000n);
}

/** The bounds of a typed percentage: 1 % to 99 %. */
export const PERCENT_MIN_BP = 100;
export const PERCENT_MAX_BP = 9900;

/** Why the deposit is not sent (said under the field; nothing is sent). */
export type DepositProblem = 'percentInvalid' | 'percentRange' | 'amountInvalid' | 'amountZero' | 'amountOver' | 'percentOver';

/** The typed figure -> the op's body and the TTC it makes, or why not. */
export function planDeposit(basis: DepositBasis, mode: DepositMode, text: string, invoiceDate: string | null = null): { input: DepositInput; ttcCentimes: number } | { error: DepositProblem } {
  const room = depositRoom(basis);
  if (mode === 'percent') {
    const bp = percentBpOf(text);
    if (bp === null) return { error: 'percentInvalid' };
    if (bp < PERCENT_MIN_BP || bp > PERCENT_MAX_BP) return { error: 'percentRange' };
    const ttc = depositOfPercent(basis.orderTtcCentimes, bp);
    if (ttc <= 0) return { error: 'amountZero' };
    if (ttc >= room) return { error: 'percentOver' };
    return { input: { salesOrderId: basis.orderId, mode: 'percent', percentBp: bp, invoiceDate }, ttcCentimes: ttc };
  }
  if (priceDotAmbiguous(text)) return { error: 'amountInvalid' };
  const ttc = parseMoney(text);
  if (ttc === null) return { error: 'amountInvalid' };
  if (ttc <= 0) return { error: 'amountZero' };
  if (ttc >= room) return { error: 'amountOver' };
  return { input: { salesOrderId: basis.orderId, mode: 'amount', amountTtcCentimes: ttc, invoiceDate }, ttcCentimes: ttc };
}

/** invoices.create_deposit refusals said in plain words (ventes:invoiceDialog.deposit.refusal.*). */
export type DepositRefusal = 'over' | 'changed' | 'state' | 'event' | 'notFound' | 'network' | 'forbidden' | 'invalid' | 'other';

export function depositRefusalOf(e: unknown): DepositRefusal {
  if (!(e instanceof ApiFailure)) return 'other';
  if (e.code === 'network' || e.status >= 500) return 'network';
  if (e.status === 403) return 'forbidden';
  if (e.code === 'deposit_over_order') return 'over';
  if (e.code === 'deposit_changed') return 'changed';
  if (e.code === 'invalid_transition' || e.code === 'already_decided') return 'state';
  if (e.code === 'invalid_event') return 'event';
  if (e.code === 'not_found') return 'notFound';
  if (e.code === 'invalid_input' || e.code === 'invalid_amount') return 'invalid';
  return 'other';
}

/**
 * Refusals certain to have written nothing (the database raised and rolled back, the event row included; or the
 * client refused the body): the fields open again with a new event id. Kept: network, other (a broken answer may
 * have been written), event (the id may already carry another content).
 */
export const DEPOSIT_NOTHING_WRITTEN: readonly DepositRefusal[] = ['over', 'changed', 'state', 'notFound', 'forbidden', 'invalid'];

/** Asking again with the same id and body can help (and never makes a second deposit). */
export const depositRetryable = (r: DepositRefusal): boolean => r === 'network' || r === 'other';

export type DepositSendResult = { invoiceId: string } | { problem: DepositProblem } | { refusal: DepositRefusal };

/** One dialog's deposit write: its event id (made when the dialog opens) and the body fixed by the first send. */
export class DepositWrite {
  private id: string;
  private body: DepositInput | null = null;
  constructor(private readonly make: () => string = () => crypto.randomUUID()) {
    this.id = make();
  }

  get eventId(): string {
    return this.id;
  }

  /** A body is fixed (sent without a certain "nothing written"): the fields stay locked, the button says Réessayer. */
  get fixed(): boolean {
    return this.body !== null;
  }

  async send(client: ApiClient, plan: () => { input: DepositInput } | { error: DepositProblem }): Promise<DepositSendResult> {
    if (!this.body) {
      const p = plan();
      if ('error' in p) return { problem: p.error };
      this.body = p.input;
    }
    try {
      const { invoiceId } = await client.callOp(invoicesCreateDeposit, { clientEventId: this.id, ...this.body });
      return { invoiceId };
    } catch (e) {
      const refusal = depositRefusalOf(e);
      if (DEPOSIT_NOTHING_WRITTEN.includes(refusal)) {
        this.body = null;
        this.id = this.make();
      }
      return { refusal };
    }
  }
}
