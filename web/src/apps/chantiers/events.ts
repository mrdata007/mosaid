// Event ids of the Chantiers writes (chantiers.create, site_requests.draft / to_purchase_order / to_transfer,
// site_stock.use / count), by the rule of Comptabilité money.tsx: one clientEventId per screen / dialog while its
// write is pending; dropped after a success (the next write is a new event); KEPT after a failure whose outcome is
// unknown (network, 5xx, cancelled PIN, bad answer, unknown code: the same id goes again and the server answers the
// first result); RENEWED only after a refusal certain to have written nothing (0079 raises before its write, the
// event row rolls back with it). invalid_event is never renewed: the same id already carries another content; the
// screen asks to reload and check.
import { ApiFailure } from '../../api/errors';

/** Refusals of the 0079 writes that wrote nothing (each function checks before it writes). */
export const SITE_NOTHING_WRITTEN: readonly string[] = [
  'project_closed',
  'invalid_transition',
  'code_taken',
  'not_found',
  'forbidden',
  'invalid_input',
  'invalid_quantity',
  'invalid_date',
  'insufficient_stock',
  'invalid_movement',
  'batch_required',
  'invalid_rate',
  'vat_rate_retired',
  'document_linked',
  'stock_moved_after',
];

/** One word for a failure: network (or a 5xx), pin (cancelled / wrong PIN), forbidden (403), else the API code. */
export function siteRefusal(e: unknown): string {
  if (!(e instanceof ApiFailure)) return 'other';
  if (e.code === 'network' || e.status >= 500) return 'network';
  if (e.code === 'pin_required') return 'pin';
  if (e.status === 403) return 'forbidden';
  return e.code;
}

export class SiteEvent {
  private id: string;
  constructor(private readonly make: () => string = () => crypto.randomUUID()) {
    this.id = make();
  }
  get current(): string {
    return this.id;
  }
  afterFailure(refusal: string): void {
    if (SITE_NOTHING_WRITTEN.includes(refusal)) this.id = this.make();
  }
}

const pending = new Map<string, SiteEvent>();

/** Runs a write with the pending event of `key` (made on first use, dropped after a success). */
export async function withSiteEvent<T>(key: string, write: (eventId: string) => Promise<T>): Promise<T> {
  let e = pending.get(key);
  if (!e) pending.set(key, (e = new SiteEvent()));
  try {
    const out = await write(e.current);
    pending.delete(key);
    return out;
  } catch (err) {
    e.afterFailure(siteRefusal(err));
    throw err;
  }
}

/** Codes said in plain words (chantiers:errors.*); anything else: the generic sentence. */
export const SITE_CODES = [
  'network',
  'pin',
  'forbidden',
  'project_closed',
  'invalid_transition',
  'code_taken',
  'not_found',
  'invalid_event',
  'insufficient_stock',
  'invalid_quantity',
  'batch_required',
  'invalid_rate',
  'vat_rate_retired',
  'invalid_date',
  'stock_moved_after',
  'already_decided',
  'document_linked',
  'period_locked',
  'year_closed',
] as const;
export type SiteCode = (typeof SITE_CODES)[number] | 'other';

export function siteCode(e: unknown): SiteCode {
  const r = siteRefusal(e);
  return (SITE_CODES as readonly string[]).includes(r) ? (r as SiteCode) : 'other';
}
