// V5 "Créer une facture" — what the dialog sends, kept apart from the screen so it can be tested.
// Rules (verdict A3, web brief V5): one clientEventId per click target, made when the dialog OPENS and
// reused on every retry (the database answers the same draft for the same id + content, 0074); for a
// selection, one id per order for the whole loop, and one result per order (made / refused + reason).
// The content of a request is fixed the first time it is built, so a retry sends exactly the same body.
//
// An order is invoiced from its posted delivery notes that are not on a live invoice yet
// (invoices.create_from_deliveries): every line of such a note names its order line, so the order's
// Facturé / À facturer move. orders.get gives no order-line id, so invoices.create cannot link lines to
// the order: service lines (nothing to deliver) are refused with a plain reason until the API gives
// the line ids (reported as a missing field).
import { deliveriesGet, invoicesCreateFromDeliveries, ordersGet, type OpInput } from '@erp/contract';
import type { ApiClient } from '../../api/client';
import { ApiFailure } from '../../api/errors';

export type CreateInput = Omit<OpInput<typeof invoicesCreateFromDeliveries>, 'clientEventId'>;

export type Refusal = 'nothing' | 'services' | 'cancelled' | 'linked' | 'partner' | 'changed' | 'price' | 'network' | 'forbidden' | 'other';

export interface InvoiceResult {
  /** The order id, or 'deliveries' for one invoice from chosen delivery notes. */
  key: string;
  /** The order's BC number when known (else empty). */
  label: string;
  invoiceId?: string;
  refusal?: Refusal;
  /** Asking again can help (no answer, server error); the same event id is reused. */
  retry: boolean;
}

/** One dialog's run: its event ids (made at once, when the dialog opens) and the request bodies once built. */
export class InvoiceRun {
  private readonly events = new Map<string, string>();
  private readonly inputs = new Map<string, CreateInput>();
  private readonly labels = new Map<string, string>();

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

  keep(key: string, input: CreateInput, label = ''): void {
    if (!this.inputs.has(key)) this.inputs.set(key, input);
    if (label) this.labels.set(key, label);
  }

  label(key: string): string {
    return this.labels.get(key) ?? '';
  }
}

/** A failed call -> the plain reason shown in the dialog. */
export function refusalOf(e: unknown): { refusal: Refusal; retry: boolean } {
  if (!(e instanceof ApiFailure)) return { refusal: 'other', retry: false };
  if (e.code === 'network' || e.status >= 500) return { refusal: 'network', retry: true };
  if (e.code === 'document_linked') return { refusal: 'linked', retry: false };
  if (e.code === 'partner_mismatch') return { refusal: 'partner', retry: false };
  if (e.code === 'invalid_event') return { refusal: 'changed', retry: false };
  if (e.code === 'price_required') return { refusal: 'price', retry: false };
  if (e.status === 403) return { refusal: 'forbidden', retry: false };
  return { refusal: 'other', retry: false };
}

/** What to send for one order: its posted notes still to invoice (sorted ids), or why there is nothing. */
export async function planOrder(client: ApiClient, orderId: string): Promise<{ label: string; input?: CreateInput; refusal?: Refusal }> {
  const order = await client.callOp(ordersGet, { orderId });
  if (!order) return { label: '', refusal: 'nothing' };
  const label = order.displayNumber;
  if (order.status === 'cancelled') return { label, refusal: 'cancelled' };
  const posted = order.deliveries.filter((d) => d.status === 'posted');
  const notes = await Promise.all(posted.map((d) => client.callOp(deliveriesGet, { deliveryNoteId: d.id })));
  const ids = notes.flatMap((n) => (n && n.status === 'posted' && n.toInvoice ? [n.id] : [])).sort();
  if (ids.length > 0) return { label, input: { deliveryNoteIds: ids, invoiceDate: null } };
  const services = order.lines.some((l) => l.deliveredQty === null && Number(l.toInvoiceQty) > 0);
  return { label, refusal: services ? 'services' : 'nothing' };
}

async function send(client: ApiClient, run: InvoiceRun, key: string, input: CreateInput): Promise<InvoiceResult> {
  try {
    const { id } = await client.callOp(invoicesCreateFromDeliveries, { clientEventId: run.eventOf(key), ...input });
    return { key, label: run.label(key), invoiceId: id, retry: false };
  } catch (e) {
    return { key, label: run.label(key), ...refusalOf(e) };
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
          out.push({ key: orderId, label: plan.label, refusal: plan.refusal ?? 'nothing', retry: false });
          continue;
        }
        run.keep(orderId, plan.input, plan.label);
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
