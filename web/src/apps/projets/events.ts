// Event ids of the Projets creates (projects.create, tasks.create, timesheets.log), by the rule of Comptabilité
// money.tsx: one clientEventId per screen / dialog while its write is pending; dropped after a success (the next
// write is a new event); KEPT after a failure whose outcome is unknown (network, 5xx, bad answer, unknown code: the
// same id goes again and the server answers the first result); RENEWED only after a refusal certain to have
// written nothing (the database raised before its write, the event row rolled back with it). invalid_event is
// never renewed: the same id already carries another content; the screen asks to reload and check.
import { ApiFailure } from '../../api/errors';

/** Refusals of the Projets writes that wrote nothing (0066 raises before the insert). */
export const NOTHING_WRITTEN: readonly string[] = [
  'project_closed',
  'project_not_closable',
  'immutable_row',
  'invalid_date',
  'invalid_quantity',
  'code_taken',
  'not_found',
  'forbidden',
  'invalid_input',
  'invalid_transition',
  'already_decided',
];

/** One word for a failure: network (or a 5xx), forbidden (403), else the API code; 'other' for a non-API error. */
export function refusalOf(e: unknown): string {
  if (!(e instanceof ApiFailure)) return 'other';
  if (e.code === 'network' || e.status >= 500) return 'network';
  if (e.status === 403) return 'forbidden';
  return e.code;
}

export class ProjectEvent {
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

const pending = new Map<string, ProjectEvent>();

/** Runs a create with the pending event of `key` (made on first use, dropped after a success). */
export async function withProjectEvent<T>(key: string, write: (eventId: string) => Promise<T>): Promise<T> {
  let e = pending.get(key);
  if (!e) pending.set(key, (e = new ProjectEvent()));
  try {
    const out = await write(e.current);
    pending.delete(key);
    return out;
  } catch (err) {
    e.afterFailure(refusalOf(err));
    throw err;
  }
}

/** Codes said in plain words (projet:errors.*); anything else: the generic sentence. */
export const PROJECT_CODES = [
  'network',
  'forbidden',
  'project_closed',
  'project_not_closable',
  'immutable_row',
  'invalid_date',
  'invalid_quantity',
  'code_taken',
  'not_found',
  'invalid_event',
  'already_decided',
  'invalid_transition',
] as const;
export type ProjectCode = (typeof PROJECT_CODES)[number] | 'other';

export function projectCode(e: unknown): ProjectCode {
  const r = refusalOf(e);
  return (PROJECT_CODES as readonly string[]).includes(r) ? (r as ProjectCode) : 'other';
}
