// "Créer une livraison" from an order (audit N1, REVIEW STOP: stock). What the dialog sends, kept apart from the
// screen so it can be tested. Nothing moves stock here: deliveries.create makes a DRAFT note; stock goes out only
// when the note is validated (deliveries.post, PIN, in Inventaire).
// Rules: only item lines of an open order, only what is still to deliver; the quantity is in the LINE's unit (the
// server converts, the web previews in base units) and may not exceed what is left (the server checks again when the note is
// posted: over_delivered). One event id per dialog, made when it opens and reused on "Réessayer"; the body is
// fixed the first time it is built, so a retry sends exactly the same request.
import { deliveriesCreate, ordersGet, type OpInput, type OpOutput } from '@erp/contract';
import { ApiFailure } from '../../api/errors';
import { parseStockQty } from '../../views/form/parse';

type Order = NonNullable<OpOutput<typeof ordersGet>>;
export type DeliveryInput = Omit<OpInput<typeof deliveriesCreate>, 'clientEventId'>;

export interface DeliverableLine {
  orderLineId: string;
  itemId: string;
  unitId: string | null;
  description: string;
  /** What is left to deliver, in the line's unit ("2,5"): the quantity the dialog starts with and its ceiling. */
  remaining: number;
  factorToBase: string;
}

const round3 = (n: number) => Math.round(n * 1000) / 1000;

/** The item lines of an open order with something left to deliver (text lines and service lines are never delivered). */
export function deliverableLines(order: Order): DeliverableLine[] {
  if (order.status !== 'open') return [];
  const out: DeliverableLine[] = [];
  for (const l of order.lines) {
    if (!l.itemId || l.deliveredLineQty === null) continue;
    const remaining = l.availableLineQty != null ? Number(l.availableLineQty)
      : Math.max(0, round3(Number(l.qty) - Number(l.deliveredLineQty) - Number(l.returnedLineQty ?? 0)));
    if (remaining > 0) out.push({ factorToBase: l.factorToBase ?? String(Number(l.orderedQty) / Number(l.qty)), orderLineId: l.orderLineId, itemId: l.itemId, unitId: l.unitId, description: l.description, remaining });
  }
  return out;
}

export function deliveryNeeds(lines: DeliverableLine[], typed: Readonly<Record<string, string>>) {
  const needs: { itemId: string; qtyBase: number }[] = [];
  for (const l of lines) {
    const text = typed[l.orderLineId];
    if (!text?.trim()) continue;
    const qty = parseStockQty(text);
    if (qty === null || qty > l.remaining) return [];
    if (!qty) continue;
    const [whole, fraction = ''] = l.factorToBase.split('.');
    if (!/^\d+(?:\.\d+)?$/.test(l.factorToBase)) return [];
    const scale = 10n ** BigInt(fraction.length);
    const milli = BigInt(Math.round(qty * 1000)) * BigInt(whole + fraction);
    const qtyBase = Number((milli + scale / 2n) / scale) / 1000;
    if (qtyBase <= 0) return [];
    needs.push({ itemId: l.itemId, qtyBase });
  }
  return needs;
}

/** Whether the order form shows "Créer une livraison": something is left to deliver. */
export const canDeliver = (order: Order): boolean => deliverableLines(order).length > 0;

export type DeliveryPlan = { input: DeliveryInput } | { error: 'nothing' | 'invalid' | 'too_much' };

/**
 * The request for the quantities typed (by order line id; a blank or 0 skips the line). 'invalid' = not a positive
 * number; 'too_much' = more than what is left; 'nothing' = every line skipped.
 */
export function planDelivery(order: Order, typed: Readonly<Record<string, string>>): DeliveryPlan {
  const lines: DeliveryInput['lines'] = [];
  for (const l of deliverableLines(order)) {
    const text = (typed[l.orderLineId] ?? '').trim();
    if (text === '') continue;
    const q = parseStockQty(text);
    if (q === null) return { error: 'invalid' };
    if (q === 0) continue;
    if (q > l.remaining) return { error: 'too_much' };
    lines.push({ itemId: l.itemId, ...(l.unitId ? { unitId: l.unitId } : {}), ...(l.description.trim() ? { description: l.description.trim().slice(0, 300) } : {}), qty: q, salesOrderLineId: l.orderLineId });
  }
  if (lines.length === 0) return { error: 'nothing' };
  return { input: { customerId: order.customerId, salesOrderId: order.id, lines, projectId: order.projectId, locationId: null } };
}

export type DeliveryRefusal = 'network' | 'changed' | 'no_location' | 'forbidden' | 'notfound' | 'other';

/** A failed call -> the plain reason shown in the dialog. Only a lost answer can be asked again (same event id). */
export function refusalOf(e: unknown): { refusal: DeliveryRefusal; retry: boolean } {
  if (!(e instanceof ApiFailure)) return { refusal: 'other', retry: false };
  if (e.code === 'network' || e.status >= 500) return { refusal: 'network', retry: true };
  if (e.code === 'no_default_location') return { refusal: 'no_location', retry: false };
  if (e.code === 'invalid_event') return { refusal: 'changed', retry: false };
  if (e.status === 403) return { refusal: 'forbidden', retry: false };
  if (e.status === 404) return { refusal: 'notfound', retry: false };
  return { refusal: 'other', retry: false };
}
