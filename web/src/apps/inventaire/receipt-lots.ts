// W2-C (trade swarm 2026-11-26, EPI-003 / BTP-004 / BTP UX-006): receiving lot-tracked goods. One place for what the
// Inventaire receipt, the Achats receipt and the order's "Recevoir les produits" share: which items follow lots, the
// places goods may go into (never the scrap place, Rebut, EPI-014), and the precise refusal of Valider line by line
// (no "Une erreur est survenue", no "facture" on a receipt). The database still decides (receipts.post).
import { locationLabel } from './location-label';
import { itemsList, locationsList, receiptsGet, type OpOutput } from '@erp/contract';
import type { ApiClient } from '../../api/client';
import { ApiFailure } from '../../api/errors';
import { useOp } from '../../api/query';
import { i18n } from '../../i18n';
import { parseDateText, qtyInput } from '../../views/form/parse';
import type { FormAction, Option } from '../../views/form/types';
import { iso } from '../../views/scan/bidi';
import type { LabelKey } from '../registry';
import { todayMorocco } from '../ventes/vat2026';

type Receipt = NonNullable<OpOutput<typeof receiptsGet>>;
type ReceiptLine = Receipt['lines'][number];

/** A Valider refused before or by the server, said line by line (FormAction.errorText reads `text`). */
export class ReceiptRefusal extends ApiFailure {
  constructor(code: 'batch_required' | 'invalid_event', readonly text: string) {
    super(400, code);
    this.name = 'ReceiptRefusal';
  }
}

const t = (key: string, values: Record<string, unknown> = {}) => (i18n.t as unknown as (k: string, v: Record<string, unknown>) => string)(`receiptLots.${key}`, { ns: 'inventaire', ...values });

/** "Ligne 2 · Lait UHT 1L" for each line, joined. */
function lineNames(lines: readonly ReceiptLine[]): string {
  return lines.map((l) => t('line', { n: l.position, name: l.itemName || l.description || '' })).join(', ');
}

/**
 * What stops this receipt from being validated, in one sentence, or null: no supplier; a lot-tracked line without its
 * lot; a lot on an item that follows none.
 */
export function receiptProblem(r: Pick<Receipt, 'supplierId' | 'lines'>): ReceiptRefusal | null {
  if (!r.supplierId) return new ReceiptRefusal('invalid_event', t('noSupplier'));
  const noLot = r.lines.filter((l) => l.tracksBatches === true && !l.batchNumber);
  if (noLot.length > 0) return new ReceiptRefusal('batch_required', t('batchMissing', { lines: lineNames(noLot) }));
  const extra = r.lines.filter((l) => l.tracksBatches === false && l.batchNumber);
  if (extra.length > 0) return new ReceiptRefusal('invalid_event', t('batchNotTracked', { lines: lineNames(extra) }));
  // a line without an order and without its amount: the server's price_required sentence says it (receipts.post)
  return null;
}

/**
 * Enregistrer refused (receipts.update, invalid_event): the lines kept on their order line with another product than the
 * one ordered, each with the product ordered; null when no line explains the refusal.
 */
export function notOrderedRefusal(r: Pick<Receipt, 'lines'>, draft: readonly { poLineId: string | null; item: Option | null }[]): ReceiptRefusal | null {
  const lines = draft.flatMap((l, i) => {
    const before = l.poLineId === null ? undefined : r.lines.find((x) => x.poLineId === l.poLineId);
    if (!before || before.itemId === l.item?.value) return [];
    const line = t('line', { n: i + 1, name: iso(l.item?.label ?? '') });
    const ordered = before.itemName || before.description;
    return [ordered ? t('notOrderedLine', { line, ordered: iso(ordered) }) : line];
  });
  return lines.length > 0 ? new ReceiptRefusal('invalid_event', t('notOrdered', { lines: lines.join(', ') })) : null;
}

/**
 * 0732 (GA-03): one line received beyond its order, as the question names it: "ligne 1 · Planche : commandé 60,
 * déjà reçu 0, vous recevez 999 (+939)". Figures in base units (decimal strings of the database); ordered / received
 * / qty null when the answer did not carry them (the sentence then says the excess only).
 */
export interface OverLine {
  n: number;
  name: string;
  ordered: string | null;
  received: string | null;
  qty: string | null;
  over: string;
}

/**
 * The order lines of a receipt that go beyond what is still open (receipts.get overQtyBase > 0, per order line: the
 * server's sum, two lots of 40 on 60 = one row "+20"), named by their first line.
 */
export function overLinesOf(r: Pick<Receipt, 'lines'>): OverLine[] {
  const seen = new Set<string>();
  const out: OverLine[] = [];
  for (const l of r.lines) {
    if (l.poLineId === null || l.overQtyBase === null || !(Number(l.overQtyBase) > 0) || seen.has(l.poLineId)) continue;
    seen.add(l.poLineId);
    out.push({ n: l.position, name: l.itemName || l.description || '', ordered: l.orderedQtyBase ?? null, received: l.receivedQtyBase ?? null, qty: l.orderLineQtyBase ?? null, over: l.overQtyBase });
  }
  return out;
}

/** The sentence of one over line. */
export function overLineText(l: OverLine): string {
  const name = l.n > 0 ? t('line', { n: l.n, name: l.name }) : l.name;
  if (l.ordered === null || l.received === null || l.qty === null) return t('overLineShort', { name, over: qtyInput(l.over) });
  return t('overLine', { name, ordered: qtyInput(l.ordered), received: qtyInput(l.received), qty: qtyInput(l.qty), over: qtyInput(l.over) });
}

/**
 * Valider on a receipt beyond its order: asked first (the screen's own look, or the server's refusal when another
 * receipt was posted meanwhile: then the fresh figures). FormAction.errorDialogs reads `lines`.
 */
export class OverReceiptRefusal extends ApiFailure {
  /** `stale`: the server refused although the screen had asked nothing or other figures (a receipt posted meanwhile). */
  constructor(readonly lines: readonly OverLine[], readonly stale = false) {
    super(409, 'over_receipt_unconfirmed');
    this.name = 'OverReceiptRefusal';
  }
}

/**
 * receipts.post after a fresh look at the receipt (the form may just have saved it): a problem is said, nothing is sent.
 * 0732 (GA-03): without `confirmOver`, a line beyond its order is asked first (OverReceiptRefusal, nothing sent);
 * `post` gets the yes to send (receipts.post confirmOver). A server over_receipt_unconfirmed (figures changed
 * meanwhile) comes back as the same question with the fresh figures.
 */
export async function checkedReceiptPost<T>(client: ApiClient, receiptId: string, post: (confirmOver: boolean) => Promise<T>, confirmOver = false): Promise<T> {
  // review nit: a person who may post but not read receipts (no purchases.view) is not stopped by this look: the
  // database still refuses what is wrong (its refusal is then said in the receipt wording)
  const look = () => client.callOp(receiptsGet, { receiptId }).catch(() => null);
  const fresh = await look();
  const problem = fresh ? receiptProblem(fresh) : null;
  if (problem) throw problem;
  if (!confirmOver && fresh) {
    const over = overLinesOf(fresh);
    if (over.length > 0) throw new OverReceiptRefusal(over);
  }
  try {
    return await post(confirmOver);
  } catch (e) {
    if (e instanceof ApiFailure && e.code === 'over_receipt_unconfirmed' && !(e instanceof OverReceiptRefusal)) {
      const again = await look();
      throw new OverReceiptRefusal(again ? overLinesOf(again) : [], true);
    }
    throw e;
  }
}

/** The sentence of a Valider or Enregistrer refusal: the line-by-line one, or the receipt wording of the server's batch_required. */
export function receiptRefusalText(e: unknown): string | null {
  if (e instanceof ReceiptRefusal) return e.text;
  if (e instanceof ApiFailure && e.code === 'batch_required') return t('batchRequired');
  // 1240 (P1-1): the lot exists with another expiry; the whole receipt was refused
  if (e instanceof ApiFailure && e.code === 'batch_expiry_conflict') return i18n.t('errors.batch_expiry_conflict', { ns: 'inventaire' });
  return null;
}

/**
 * STK-02 (Atelier Bois): a lot whose expiry is already past, from the draft on screen (expiryText jj/mm/aaaa) or else the
 * saved receipt (expiryDate). Receiving it is asked first (Valider confirms), never refused: the goods did arrive.
 */
export function hasExpiredLot(rec: { lines: readonly { expiryDate: string | null }[] } | null, draft: unknown, today = todayMorocco()): boolean {
  const typed = (draft as { lines?: readonly { expiryText?: string }[] } | null)?.lines;
  if (typed && typed.some((l) => l.expiryText !== undefined)) {
    return typed.some((l) => {
      const d = parseDateText(l.expiryText ?? '');
      return d !== 'invalid' && d !== null && d < today;
    });
  }
  return (rec?.lines ?? []).some((l) => l.expiryDate !== null && l.expiryDate < today);
}

/** The question Valider asks before an expired lot enters the stock (FormAction.confirm + confirmWhen). */
export function expiredLotConfirm<R extends { lines: readonly { expiryDate: string | null }[] }>(): Pick<FormAction<R>, 'confirm' | 'confirmWhen'> {
  return {
    confirm: { titleKey: 'inventaire:receiptLots.expiredTitle' as LabelKey, bodyKey: 'inventaire:receiptLots.expiredBody' as LabelKey, confirmKey: 'inventaire:receiptLots.expiredConfirm' as LabelKey },
    confirmWhen: (rec, draft) => hasExpiredLot(rec, draft),
  };
}

/** Item id -> lot tracked (items.list, already cached by the item pickers). */
export function useTrackedItems(): ReadonlySet<string> {
  const q = useOp(itemsList, {});
  return new Set((q.data ?? []).filter((i) => i.tracksBatches).map((i) => i.id));
}

/** Places goods may be received into or moved to: active, never the scrap place (Rebut). */
export function receivingLocations<L extends { kind: string; active: boolean }>(all: readonly L[]): L[] {
  return all.filter((l) => l.active && l.kind !== 'damaged');
}

/** The receiving places as choices, the default warehouse first. */
export function useReceivingLocations(): { options: Option[]; defaultId: string | null; loading: boolean } {
  const q = useOp(locationsList, {});
  const places = receivingLocations(q.data ?? []);
  return { options: places.map((l) => ({ value: l.id, label: locationLabel(l.name, l.isDefault) })), defaultId: places.find((l) => l.isDefault)?.id ?? null, loading: q.isPending };
}
