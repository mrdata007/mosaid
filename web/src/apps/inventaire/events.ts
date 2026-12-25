// Event ids of the Inventaire writes (stock.transfer, stock.scrap, receipts.*), by the rule of Comptabilité
// money.tsx: one clientEventId per record / dialog and content while it is pending; dropped after a success (the
// next write is a new event); KEPT after a failure whose outcome is unknown (network, cancelled PIN, bad answer,
// unknown code, already_decided: the same id goes again and the server answers the first result); RENEWED only
// after a refusal certain to have written nothing (the database raised before its write: the whole transaction,
// event row included, rolled back). invalid_event is never renewed: the same id already carries another content,
// it may have been written; the screen asks to reload and check.
import { ApiFailure } from '../../api/errors';

/** Refusals of the stock writes that are certain to have written nothing (0054 / 0052 raise before the write). */
export const STOCK_NOTHING_WRITTEN: readonly string[] = [
  'draft_changed',
  'insufficient_stock',
  'invalid_movement',
  'no_stock_item',
  'invalid_quantity',
  'batch_required',
  'expired_only',
  'not_found',
  'forbidden',
  'invalid_input',
  'invalid_transition',
  'invalid_date',
  'empty_document',
  'document_linked',
  'value_changed',
  'reversal_not_possible',
  // GW5 bons de retour (0168 raises before the write)
  'over_returned',
  'return_invoiced',
  'no_default_location',
  'price_required',
  // L3 counts / supplier returns (0591 / 0592 raise before the write; 'stale' rolls the whole post back)
  'stale',
  'supplier_return_link_invalid',
  // 0732: receipts.post beyond the order without the yes (raised before post_receipt, the event rolled back)
  'over_receipt_unconfirmed',
  // 0775: zone count overlaps another open count on the same store (raised before insert)
  'stock_count_overlap',
];

/** One word for a failure: network (or a 5xx), pin (cancelled / wrong PIN), forbidden (403), else the API code. */
export function stockRefusal(e: unknown): string {
  if (!(e instanceof ApiFailure)) return 'other';
  if (e.code === 'network' || e.status >= 500) return 'network';
  if (e.code === 'pin_required') return 'pin';
  if (e.status === 403) return 'forbidden';
  return e.code;
}

export class StockEvent {
  private id: string;
  constructor(private readonly make: () => string = () => crypto.randomUUID()) {
    this.id = make();
  }
  get current(): string {
    return this.id;
  }
  afterFailure(refusal: string): void {
    if (STOCK_NOTHING_WRITTEN.includes(refusal)) this.id = this.make();
  }
}

const pending = new Map<string, StockEvent>();

/** Runs a write with the pending event of `key` (made on first use, dropped after a success). */
export async function withStockEvent<T>(key: string, write: (eventId: string) => Promise<T>): Promise<T> {
  let e = pending.get(key);
  if (!e) pending.set(key, (e = new StockEvent()));
  try {
    const out = await write(e.current);
    pending.delete(key);
    return out;
  } catch (err) {
    e.afterFailure(stockRefusal(err));
    throw err;
  }
}

/** Codes a stock write says in plain words (inventaire:errors.*); anything else: the generic sentence. */
export const STOCK_CODES = [
  'network',
  'pin',
  'forbidden',
  'insufficient_stock',
  'invalid_movement',
  'no_stock_item',
  'batch_required',
  'expired_only',
  'not_found',
  'invalid_event',
  'already_decided',
  'document_linked',
  'empty_document',
  'over_delivered',
  'invalid_transition',
  'invalid_input',
  'over_returned',
  'return_invoiced',
  'invalid_date',
  'no_default_location',
  'price_required',
  'stale',
  'supplier_return_link_invalid',
  'supplier_return_link_required',
  // 0741 first count: flagged costs need a costs.view validator; an opening too large to store
  'first_count_costs_unchecked',
  'first_count_costs_basis_changed',
  'first_count_value_too_large',
  'stock_count_overlap',
  'over_receipt_unconfirmed',
  // 1240 (P1-1): a lot received or counted again with another expiry
  'batch_expiry_conflict',
] as const;
export type StockCode = (typeof STOCK_CODES)[number] | 'other';

export function stockCode(e: unknown): StockCode {
  const r = stockRefusal(e);
  return (STOCK_CODES as readonly string[]).includes(r) ? (r as StockCode) : 'other';
}
