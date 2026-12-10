// A small client for the staff PIN and module switch routes (/admin/v1/pin/*, /admin/v1/companies/:id/modules,
// /admin/v1/modules). Same wire rules as the dashboard's client (api.ts): same origin, X-Mosaid-Admin: 1, the staff
// cookie, JSON; a refusal is { code } plus the few numbers the PIN dialog needs (attemptsLeft, lockedUntil).
// It keeps those numbers, which api.ts does not carry. Writes carry a clientEventId and a reason.
import { cleanReason } from '@erp/contract';

export const STAFF_BASE = '/admin/v1';

export class StaffFailure extends Error {
  constructor(
    /** HTTP status; 0 when nothing came back. */
    readonly status: number,
    readonly code: string,
    readonly attemptsLeft: number | null = null,
    readonly lockedUntil: string | null = null,
  ) {
    super(code);
    this.name = 'StaffFailure';
  }
}

/** The codes that mean "ask the PIN": the page opens its PIN dialog and sends the call again. */
export const PIN_ASK_CODES: ReadonlySet<string> = new Set(['pin_required', 'pin_not_set']);

/** Any error with a `code` (this client's, or api.ts's AdminFailure once it knows the PIN codes). */
export function codeOf(e: unknown): string {
  return typeof (e as { code?: unknown } | null)?.code === 'string' ? (e as { code: string }).code : '';
}

export interface StaffRequestOptions {
  fetch?: typeof fetch;
}

export async function staffRequest<T>(method: 'GET' | 'POST', path: string, body?: unknown, o: StaffRequestOptions = {}): Promise<T> {
  const doFetch = o.fetch ?? ((input: RequestInfo | URL, init?: RequestInit) => globalThis.fetch(input, init));
  const headers: Record<string, string> = { 'X-Mosaid-Admin': '1', Accept: 'application/json' };
  if (body !== undefined) headers['Content-Type'] = 'application/json';
  let res: Response;
  try {
    res = await doFetch(STAFF_BASE + path, {
      method,
      headers,
      credentials: 'same-origin',
      cache: 'no-store',
      body: body === undefined ? undefined : JSON.stringify(body),
    });
  } catch {
    throw new StaffFailure(0, 'network');
  }
  const text = await res.text().catch(() => '');
  let data: Record<string, unknown> = {};
  if (text) {
    try {
      data = JSON.parse(text) as Record<string, unknown>;
    } catch {
      if (res.ok) throw new StaffFailure(res.status, 'bad_answer');
    }
  }
  if (!res.ok) {
    throw new StaffFailure(
      res.status,
      typeof data.code === 'string' ? data.code : 'unknown_code',
      typeof data.attemptsLeft === 'number' ? data.attemptsLeft : null,
      typeof data.lockedUntil === 'string' ? data.lockedUntil : null,
    );
  }
  return data as T;
}

/** A write: clientEventId (replay-safe) and the written reason are added. */
export function staffWrite<T>(path: string, body: Record<string, unknown>, reason: string, newId: () => string = () => crypto.randomUUID()): Promise<T> {
  return staffRequest<T>('POST', path, { ...body, clientEventId: newId(), reason: cleanReason(reason) });
}

export interface PinStatus {
  hasPin: boolean;
  verifiedUntil: string | null;
  lockedUntil: string | null;
  attemptsLeft: number;
}

export const getPinStatus = () => staffRequest<PinStatus>('GET', '/pin/status');
export const verifyPin = (pin: string) => staffRequest<{ ok: true }>('POST', '/pin/verify', { pin });
export const setPin = (pin: string, password: string) => staffRequest<{ ok: true }>('POST', '/pin/set', { pin, password });
