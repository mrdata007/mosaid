// The admin dashboard's HTTP client (plan §5, D2). Every call goes to /admin/v1/* on the same origin with the
// header X-Mosaid-Admin: 1 (the guard refuses any call without it), the staff cookie (credentials
// same-origin; the browser keeps it, no script can read it) and JSON. A refusal is `{ code }` -> AdminFailure.
// write(): every admin write carries a clientEventId (uuid, replay-safe) and a reason (plan D1-bis: no code,
// no step-up). A replay of the same write (same clientEventId and body) gets the first answer.
import { cleanReason, type AdminCode, type StaffPinCode } from '@erp/contract';

export const ADMIN_BASE = '/admin/v1';

/** Codes made in the browser: no answer, an answer that is not JSON, a code we do not know. */
export type AdminFailureCode = AdminCode | StaffPinCode | 'network' | 'bad_answer' | 'unknown_code';

const KNOWN: ReadonlySet<string> = new Set<AdminFailureCode>([
  'bad_credentials',
  'bad_origin',
  'busy',
  'forbidden_ip',
  'forbidden_role',
  'invalid_event',
  'invalid_input',
  'internal',
  'no_session',
  'not_found',
  'password_change_required',
  'rate_limited',
  'too_large',
  // slice A8
  'already_converted',
  'other_company',
  'invalid_phone',
  'phone_missing',
  'phone_taken',
  'same_phone',
  // 1360
  'reason_must_mention',
  // 1380 (activation link)
  'already_activated',
  'resend_limit',
  'mail_unavailable',
  'owner_link_refused',
  // 1391 (paid subscriptions)
  'amount_mismatch',
  'no_plan_choice',
  'company_locked',
  'duplicate_payment',
  // 1392
  'seller_identity_incomplete',
  'test_company',
  'no_payment_yet',
  'monthly_closed',
  // 1494 (staff PIN step-up)
  'pin_required',
  'pin_not_set',
  'pin_locked',
  'bad_pin',
  'weak_pin',
  // 1480 (self sign-ups)
  'invalid_state',
  'already_exists',
  // 1612 (WhatsApp inbox)
  'window_closed',
]);

export class AdminFailure extends Error {
  constructor(
    /** HTTP status; 0 when nothing came back or nothing was sent. */
    readonly status: number,
    readonly code: AdminFailureCode,
  ) {
    super(code);
    this.name = 'AdminFailure';
  }
}

export function failureOf(status: number, body: unknown): AdminFailure {
  const rec = typeof body === 'object' && body !== null ? (body as Record<string, unknown>) : {};
  const code = typeof rec.code === 'string' && KNOWN.has(rec.code) ? (rec.code as AdminFailureCode) : 'unknown_code';
  return new AdminFailure(status, code);
}

export interface AdminApiHooks {
  /** The session is gone (expired, idle, ended by another login): back to the login page. */
  onNoSession(): void;
  /** The server wants the forced password change first. */
  onPasswordChangeRequired(): void;
  /** Any answer from the server (the idle clock restarts). */
  onActivity?(): void;
}

export interface AdminApiOptions {
  fetch?: typeof fetch;
  newId?: () => string;
}

export interface WriteOptions {
  /** 10 to 500 characters, written to the journal. */
  reason: string;
  /** Reuse an id to retry the SAME write after an unclear failure (the server answers a replay with the first answer). */
  clientEventId?: string;
}

export interface AdminApi {
  get<T>(path: string, query?: Record<string, string | number | undefined>): Promise<T>;
  /** A plain POST (login, logout, password): no clientEventId. */
  post<T>(path: string, body?: unknown): Promise<T>;
  /** An admin write: clientEventId + reason added. */
  write<T>(path: string, body: Record<string, unknown>, opts: WriteOptions): Promise<T>;
  /** An admin write whose answer is a file (the demo-requests CSV): the text; a refusal is still `{ code }`. */
  writeText(path: string, body: Record<string, unknown>, opts: WriteOptions): Promise<string>;
  /** A POST whose answer is a file (a RISMA invoice, PDF): the bytes; a refusal is still `{ code }`. */
  postBlob(path: string, body?: Record<string, unknown>): Promise<Blob>;
  /** A GET whose answer is a file (a photo, a voice note of the WhatsApp inbox): the bytes with the server's type. */
  getBlob(path: string): Promise<Blob>;
}

/** Paths whose no_session is an answer, not a lost session (the login form, the first session check). */
const QUIET = new Set(['/login', '/logout', '/session']);

export function createAdminApi(hooks: AdminApiHooks, opts: AdminApiOptions = {}): AdminApi {
  const doFetch = opts.fetch ?? ((input: RequestInfo | URL, init?: RequestInit) => globalThis.fetch(input, init));
  const newId = opts.newId ?? (() => crypto.randomUUID());

  async function request<T>(method: 'GET' | 'POST', path: string, body?: unknown, asText = false, asBlob = false): Promise<T> {
    const headers: Record<string, string> = {
      'X-Mosaid-Admin': '1',
      Accept: asBlob ? (method === 'GET' ? '*/*' : 'application/pdf, application/json') : asText ? 'text/csv, application/json' : 'application/json',
    };
    if (body !== undefined) headers['Content-Type'] = 'application/json';
    let res: Response;
    try {
      res = await doFetch(ADMIN_BASE + path, {
        method,
        headers,
        credentials: 'same-origin',
        cache: 'no-store',
        body: body === undefined ? undefined : JSON.stringify(body),
      });
    } catch {
      throw new AdminFailure(0, 'network');
    }
    hooks.onActivity?.();
    if (asBlob && res.ok) return (await res.blob()) as T;
    let data: unknown = null;
    const text = await res.text().catch(() => '');
    if (asText && res.ok) return text as T;
    if (text) {
      try {
        data = JSON.parse(text);
      } catch {
        if (res.ok) throw new AdminFailure(res.status, 'bad_answer');
      }
    }
    if (!res.ok) {
      const f = failureOf(res.status, data);
      const bare = path.split('?')[0] ?? path;
      if (f.code === 'no_session' && !QUIET.has(bare)) hooks.onNoSession();
      if (f.code === 'password_change_required') hooks.onPasswordChangeRequired();
      throw f;
    }
    return data as T;
  }

  return {
    get<T>(path: string, query?: Record<string, string | number | undefined>) {
      const qs = new URLSearchParams();
      for (const [k, v] of Object.entries(query ?? {})) if (v !== undefined && v !== '') qs.set(k, String(v));
      const q = qs.toString();
      return request<T>('GET', q ? `${path}?${q}` : path);
    },
    post<T>(path: string, body?: unknown) {
      return request<T>('POST', path, body ?? {});
    },
    write<T>(path: string, body: Record<string, unknown>, o: WriteOptions) {
      return request<T>('POST', path, { ...body, clientEventId: o.clientEventId ?? newId(), reason: cleanReason(o.reason) });
    },
    writeText(path: string, body: Record<string, unknown>, o: WriteOptions) {
      return request<string>('POST', path, { ...body, clientEventId: o.clientEventId ?? newId(), reason: cleanReason(o.reason) }, true);
    },
    postBlob(path: string, body?: Record<string, unknown>) {
      return request<Blob>('POST', path, body ?? {}, false, true);
    },
    getBlob(path: string) {
      return request<Blob>('GET', path, undefined, false, true);
    },
  };
}

/** The admin catalogue key for a failure (error.*). */
export function adminErrorKey(e: unknown):
  | 'error.bad_credentials'
  | 'error.rate_limited'
  | 'error.network'
  | 'error.forbidden_role'
  | 'error.forbidden_ip'
  | 'error.bad_origin'
  | 'error.busy'
  | 'error.invalid_input'
  | 'error.invalid_event'
  | 'error.not_found'
  | 'error.invalid_phone'
  | 'error.same_phone'
  | 'error.phone_taken'
  | 'error.phone_missing'
  | 'error.already_converted'
  | 'error.other_company'
  | 'error.reason_must_mention'
  | 'error.already_activated'
  | 'error.resend_limit'
  | 'error.mail_unavailable'
  | 'error.owner_link_refused'
  | 'error.amount_mismatch'
  | 'error.no_plan_choice'
  | 'error.company_locked'
  | 'error.duplicate_payment'
  | 'error.seller_identity_incomplete'
  | 'error.test_company'
  | 'error.no_payment_yet'
  | 'error.monthly_closed'
  | 'error.pin_required'
  | 'error.pin_not_set'
  | 'error.pin_locked'
  | 'error.bad_pin'
  | 'error.weak_pin'
  | 'error.invalid_state'
  | 'error.already_exists'
  | 'error.window_closed'
  | 'error.generic' {
  if (!(e instanceof AdminFailure)) return 'error.generic';
  switch (e.code) {
    case 'bad_credentials':
    case 'rate_limited':
    case 'network':
    case 'forbidden_role':
    case 'forbidden_ip':
    case 'bad_origin':
    case 'busy':
    case 'invalid_input':
    case 'invalid_event':
    case 'not_found':
    // slice A8 (create a company, access sheets)
    case 'invalid_phone':
    case 'same_phone':
    case 'phone_taken':
    case 'phone_missing':
    case 'already_converted':
    case 'other_company':
    case 'reason_must_mention':
    // 1380 (activation link)
    case 'already_activated':
    case 'resend_limit':
    case 'mail_unavailable':
    case 'owner_link_refused':
    // 1391 (paid subscriptions)
    case 'amount_mismatch':
    case 'no_plan_choice':
    case 'company_locked':
    case 'duplicate_payment':
    case 'seller_identity_incomplete':
    case 'test_company':
    case 'no_payment_yet':
    case 'monthly_closed':
    // 1494 (staff PIN step-up)
    case 'pin_required':
    case 'pin_not_set':
    case 'pin_locked':
    case 'bad_pin':
    case 'weak_pin':
    // 1480 (self sign-ups)
    case 'invalid_state':
    case 'already_exists':
    // 1612 (WhatsApp inbox)
    case 'window_closed':
      return `error.${e.code}`;
    default:
      return 'error.generic';
  }
}
