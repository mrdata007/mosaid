// Event ids of the CRM creates (opportunities.create, opportunities.create_quote), by the rule of Projets events.ts
// (Comptabilité money.tsx): one clientEventId per screen / dialog while its write is pending; dropped after a success
// (the next write is a new event); KEPT after a failure whose outcome is unknown (network, 5xx, bad answer, unknown
// code: the same id goes again and the server answers the first result); RENEWED only after a refusal certain to have
// written nothing (0145 raises before its write). invalid_event is never renewed: the same id already carries another
// content; the screen asks to reload and check.
import { ApiFailure } from '../../api/errors';

/** Refusals of the CRM writes that wrote nothing (0145 raises before the insert). */
export const NOTHING_WRITTEN: readonly string[] = ['customer_required', 'invalid_transition', 'already_decided', 'code_taken', 'not_found', 'forbidden', 'invalid_input'];

/** One word for a failure: network (or a 5xx), forbidden (403), else the API code; 'other' for a non-API error. */
export function refusalOf(e: unknown): string {
  if (!(e instanceof ApiFailure)) return 'other';
  if (e.code === 'network' || e.status >= 500) return 'network';
  if (e.status === 403) return 'forbidden';
  return e.code;
}

export class CrmEvent {
  private id: string;
  constructor(private readonly make: () => string = () => crypto.randomUUID()) {
    this.id = make();
  }
  get current(): string {
    return this.id;
  }
  afterFailure(refusal: string): void {
    if (NOTHING_WRITTEN.includes(refusal)) this.id = this.make();
  }
}

const pending = new Map<string, CrmEvent>();

/** Runs a create with the pending event of `key` (made on first use, dropped after a success). */
export async function withCrmEvent<T>(key: string, write: (eventId: string) => Promise<T>): Promise<T> {
  let e = pending.get(key);
  if (!e) pending.set(key, (e = new CrmEvent()));
  try {
    const out = await write(e.current);
    pending.delete(key);
    return out;
  } catch (err) {
    e.afterFailure(refusalOf(err));
    throw err;
  }
}

/** Codes said in plain words (crm:errors.*); anything else: the generic sentence. */
export const CRM_CODES = ['network', 'forbidden', 'not_found', 'invalid_transition', 'already_decided', 'customer_required', 'code_taken', 'invalid_event', 'invalid_input', 'duplicate_partner', 'invalid_ice'] as const;
export type CrmCode = (typeof CRM_CODES)[number] | 'other';

export function crmCode(e: unknown): CrmCode {
  const r = refusalOf(e);
  return (CRM_CODES as readonly string[]).includes(r) ? (r as CrmCode) : 'other';
}
