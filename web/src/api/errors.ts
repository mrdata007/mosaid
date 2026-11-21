// Every failure of an API call becomes one ApiFailure { status, code }. Screens map the code to a
// picture + message; they never read a server sentence (there is none). requestId only on 500s.
import { API_ERROR_CODES, type ApiErrorCode } from '@erp/contract';

/** Codes made in the browser: no answer at all, an answer that breaks the contract, or a code the contract does not list. */
export const CLIENT_CODES = ['network', 'bad_answer', 'unknown_code'] as const;
export type ClientCode = (typeof CLIENT_CODES)[number];
export type FailureCode = ApiErrorCode | ClientCode;

export class ApiFailure extends Error {
  constructor(
    /** HTTP status; 0 when nothing came back (network) or nothing was sent (invalid_input). */
    readonly status: number,
    readonly code: FailureCode,
    readonly requestId?: string,
    /** The API's `detail` (ledger_mismatch: which checks differ, in French, from the database). Only that code carries one. */
    readonly detail?: string,
  ) {
    super(code);
    this.name = 'ApiFailure';
  }
}

export function isApiFailure(e: unknown): e is ApiFailure {
  return e instanceof ApiFailure;
}

function isApiErrorCode(code: unknown): code is ApiErrorCode {
  return typeof code === 'string' && API_ERROR_CODES.includes(code);
}

/** A non-2xx answer -> ApiFailure. The body is `{ code, requestId? }` (api/src/server.ts). */
export function failureFromAnswer(status: number, body: unknown): ApiFailure {
  const rec = typeof body === 'object' && body !== null ? (body as Record<string, unknown>) : {};
  const code: FailureCode = isApiErrorCode(rec.code) ? rec.code : 'unknown_code';
  const requestId = typeof rec.requestId === 'string' ? rec.requestId : undefined;
  const detail = typeof rec.detail === 'string' && rec.detail.trim() !== '' ? rec.detail.slice(0, 1000) : undefined;
  return new ApiFailure(status, code, requestId, detail);
}
