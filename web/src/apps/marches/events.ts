// Event ids of the Marchés creates (tenders.create; the receipt's drive_documents.create goes through the Drive
// rule of documents/events.ts), by the rule of Comptabilité money.tsx: one clientEventId per dialog while its write
// is pending; dropped after a success (the next write is a new event); KEPT after a failure whose outcome is unknown
// (network, 5xx, bad answer, unknown code: the same id goes again and the server answers the first result); RENEWED
// only after a refusal certain to have written nothing (0068 raises before its write; the event row rolls back with
// it). invalid_event is never renewed: the same id already carries another content; the screen asks to reload.
import { ApiFailure } from '../../api/errors';

/** Refusals of the Marchés writes that wrote nothing (0068 raises before the insert). */
export const NOTHING_WRITTEN: readonly string[] = [
  'duplicate_document',
  'code_taken',
  'invalid_date',
  'invalid_rate',
  'vat_rate_retired',
  'invalid_amount',
  'not_found',
  'forbidden',
  'invalid_input',
  'invalid_transition',
  'already_decided',
  // MP3 (0130-0133): refused before any write
  'terms_incomplete',
  // 0663: a price revision without the contract's revision VAT, refused before any write
  'revision_rate_missing',
  'cumulative_decrease',
  'totals_mismatch',
  'negative_instalment',
  // Marchés AI (0141): the begin of a run raises before its insert; ai_unavailable answers before any write.
  'ai_unavailable',
  'ai_disabled',
  'ai_budget_exceeded',
  // 1131: the owner has not accepted the AI data text
  'ai_data_not_accepted',
  'ai_busy',
  // marches_reco.alert_save past 20 alerts: refused before any write
  'too_many',
];

/** One word for a failure: network (or a 5xx), the cancelled PIN, forbidden (403 but the self-approval), else the code. */
export function refusalOf(e: unknown): string {
  if (!(e instanceof ApiFailure)) return 'other';
  // 503 from the AI routes: not a lost answer, the AI is not available on this server (nothing was written)
  if (e.code === 'ai_unavailable') return 'ai_unavailable';
  if (e.code === 'network' || e.status >= 500) return 'network';
  if (e.code === 'pin_required') return 'pin';
  if (e.code === 'forbidden_role') return 'forbidden_role';
  if (e.status === 403) return 'forbidden';
  return e.code;
}

export class TenderEvent {
  private id: string;
  constructor(private readonly make: () => string = () => crypto.randomUUID()) {
    this.id = make();
  }
  /** When the pending event was made (a content-keyed write lets it go after CONTENT_EVENT_MS). */
  readonly born = Date.now();
  get current(): string {
    return this.id;
  }
  afterFailure(refusal: string): void {
    if (NOTHING_WRITTEN.includes(refusal)) this.id = this.make();
  }
}

const pending = new Map<string, TenderEvent>();

/** Runs a write with the pending event of `key` (made on first use, dropped after a success). maxAgeMs: an older
 *  pending event is replaced by a new one (content-keyed writes: a person typing the same value again much later
 *  means it again, and must not get the first answer replayed without the value being applied). */
export async function withTenderEvent<T>(key: string, write: (eventId: string) => Promise<T>, maxAgeMs?: number): Promise<T> {
  let e = pending.get(key);
  if (e && maxAgeMs !== undefined && Date.now() - e.born > maxAgeMs) e = undefined;
  if (!e) pending.set(key, (e = new TenderEvent()));
  try {
    const out = await write(e.current);
    pending.delete(key);
    return out;
  } catch (err) {
    e.afterFailure(refusalOf(err));
    throw err;
  }
}

/** The event key of a write on an existing record: the same record and the same content keep one event while it is
 *  pending (a retry replays the first answer); other content is another write, with its own event (never
 *  invalid_event for a person who changed a field after a network failure). */
/** How long a content-keyed retry keeps its event: long enough for "réessayer" after a lost answer. */
export const CONTENT_EVENT_MS = 5 * 60 * 1000;

export function contentKey(kind: string, recordId: string, content: unknown): string {
  return `${kind}:${recordId}:${JSON.stringify(content)}`;
}

/** Codes said in plain words (marches:errors.*); anything else: the generic sentence. */
export const TENDER_CODES = [
  'network',
  'pin',
  'forbidden',
  'forbidden_role',
  'tender_not_ready',
  'check_required',
  'deadline_passed',
  'already_decided',
  'invalid_transition',
  'duplicate_document',
  'code_taken',
  'document_linked',
  'invalid_date',
  'invalid_rate',
  'vat_rate_retired',
  'invalid_amount',
  'invalid_event',
  'no_estimate',
  'not_found',
  'too_large',
  'closed_stage',
  'terms_incomplete',
  'revision_rate_missing',
  'cumulative_decrease',
  'totals_mismatch',
  'negative_instalment',
  'ai_unavailable',
  'ai_disabled',
  'ai_budget_exceeded',
  // 1131: the owner has not accepted the AI data text
  'ai_data_not_accepted',
  'ai_busy',
  // marches_reco.alert_save: 20 saved searches per person
  'too_many',
  'period_locked',
  'year_closed',
  'rule_missing',
  'project_closed',
  'invalid_quantity',
  'stale',
] as const;
export type TenderCode = (typeof TENDER_CODES)[number] | 'other';

export function tenderCode(e: unknown): TenderCode {
  const r = typeof e === 'string' ? e : refusalOf(e);
  return (TENDER_CODES as readonly string[]).includes(r) ? (r as TenderCode) : 'other';
}
