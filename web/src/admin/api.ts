// The admin dashboard's HTTP client (plan §5, D2). Every call goes to /admin/v1/* on the same origin with the
// header X-Mosaid-Admin: 1 (the guard refuses any call without it), the staff cookie (credentials
// same-origin; the browser keeps it, no script can read it) and JSON. A refusal is `{ code }` -> AdminFailure.
// write(): every admin write carries a clientEventId (uuid, replay-safe) and a reason; on step_up_required it
// asks for a code (normal: 5 minutes, single: this action only) and retries ONCE with the same clientEventId
// and the same body, so the server can never apply it twice.
import type { AdminCode } from '@erp/contract';

export const ADMIN_BASE = '/admin/v1';

/** Codes made in the browser: no answer, an answer that is not JSON, a code we do not know, a cancelled code. */
export type AdminFailureCode = AdminCode | 'network' | 'bad_answer' | 'unknown_code' | 'step_up_cancelled';

const KNOWN: ReadonlySet<string> = new Set<AdminFailureCode>([
  'bad_credentials',
  'bad_origin',
  'forbidden_ip',
  'forbidden_role',
  'invalid_event',
  'invalid_input',
  'internal',
  'no_session',
  'not_found',
  'password_change_required',
  'rate_limited',
  'step_up_required',
  'too_large',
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
  /** Opens the code dialog; true = a step-up was accepted (retry), false = cancelled. */
  stepUp(single: boolean): Promise<boolean>;
  /** The session is gone (expired, idle, ended by another login): back to the login page. */
  onNoSession(): void;
  /** The server wants the forced passphrase change first. */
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
  /** A high action (lock, export, staff disable...): the code is typed for this action only. */
  single?: boolean;
}

export interface AdminApi {
  get<T>(path: string, query?: Record<string, string | number | undefined>): Promise<T>;
  /** A plain POST (login, logout, step-up, password): no clientEventId, no step-up retry. */
  post<T>(path: string, body?: unknown): Promise<T>;
  /** An admin write: clientEventId + reason added, step-up asked and retried once if needed. */
  write<T>(path: string, body: Record<string, unknown>, opts: WriteOptions): Promise<T>;
}

/** Paths whose no_session is an answer, not a lost session (the login form, the first session check). */
const QUIET = new Set(['/login', '/logout', '/session']);

export function createAdminApi(hooks: AdminApiHooks, opts: AdminApiOptions = {}): AdminApi {
  const doFetch = opts.fetch ?? ((input: RequestInfo | URL, init?: RequestInit) => globalThis.fetch(input, init));
  const newId = opts.newId ?? (() => crypto.randomUUID());

  async function request<T>(method: 'GET' | 'POST', path: string, body?: unknown): Promise<T> {
    const headers: Record<string, string> = { 'X-Mosaid-Admin': '1', Accept: 'application/json' };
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
    let data: unknown = null;
    const text = await res.text().catch(() => '');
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
    async write<T>(path: string, body: Record<string, unknown>, o: WriteOptions) {
      const full = { ...body, clientEventId: newId(), reason: o.reason.trim() };
      try {
        return await request<T>('POST', path, full);
      } catch (e) {
        if (!(e instanceof AdminFailure) || e.code !== 'step_up_required') throw e;
      }
      if (!(await hooks.stepUp(o.single === true))) throw new AdminFailure(0, 'step_up_cancelled');
      // once, with the same clientEventId and body
      return request<T>('POST', path, full);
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
  | 'error.step_up_cancelled'
  | 'error.invalid_input'
  | 'error.invalid_event'
  | 'error.not_found'
  | 'error.generic' {
  if (!(e instanceof AdminFailure)) return 'error.generic';
  switch (e.code) {
    case 'bad_credentials':
    case 'rate_limited':
    case 'network':
    case 'forbidden_role':
    case 'forbidden_ip':
    case 'bad_origin':
    case 'step_up_cancelled':
    case 'invalid_input':
    case 'invalid_event':
    case 'not_found':
      return `error.${e.code}`;
    default:
      return 'error.generic';
  }
}
