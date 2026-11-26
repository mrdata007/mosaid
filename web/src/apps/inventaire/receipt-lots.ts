// W2-C (trade swarm 2026-11-26, EPI-003 / BTP-004 / BTP UX-006): receiving lot-tracked goods. One place for what the
// Inventaire receipt, the Achats receipt and the order's "Recevoir les produits" share: which items follow lots, the
// places goods may go into (never the scrap place, Rebut, EPI-014), and the precise refusal of Valider line by line
// (no "Une erreur est survenue", no "facture" on a receipt). The database still decides (receipts.post).
import { itemsList, locationsList, receiptsGet, type OpOutput } from '@erp/contract';
import type { ApiClient } from '../../api/client';
import { ApiFailure } from '../../api/errors';
import { useOp } from '../../api/query';
import { i18n } from '../../i18n';
import { parseDateText } from '../../views/form/parse';
import type { FormAction, Option } from '../../views/form/types';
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

/** receipts.post after a fresh look at the receipt (the form may just have saved it): a problem is said, nothing is sent. */
export async function checkedReceiptPost<T>(client: ApiClient, receiptId: string, post: () => Promise<T>): Promise<T> {
  // review nit: a person who may post but not read receipts (no purchases.view) is not stopped by this look: the
  // database still refuses what is wrong (its refusal is then said in the receipt wording)
  const fresh = await client.callOp(receiptsGet, { receiptId }).catch(() => null);
  const problem = fresh ? receiptProblem(fresh) : null;
  if (problem) throw problem;
  return post();
}

/** The sentence of a Valider refusal: the line-by-line one, or the receipt wording of the server's batch_required. */
export function receiptRefusalText(e: unknown): string | null {
  if (e instanceof ReceiptRefusal) return e.text;
  if (e instanceof ApiFailure && e.code === 'batch_required') return t('batchRequired');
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
  return { options: places.map((l) => ({ value: l.id, label: l.name })), defaultId: places.find((l) => l.isDefault)?.id ?? null, loading: q.isPending };
}
