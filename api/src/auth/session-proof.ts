import { createHmac, timingSafeEqual } from 'node:crypto';

export const SESSION_PROOF_HEADER = 'x-mosaid-session-proof';

/** A context precondition for a previously observed session. It does not authenticate a request. */
export function makeSessionProof(pepper: string, sessionHash: string, companyId: string): string {
  return createHmac('sha256', pepper)
    .update('mosaid:session-proof:v1\0')
    .update(sessionHash)
    .update('\0')
    .update(companyId)
    .digest('base64url');
}

/**
 * 1618: who the browser's offline copies and unsent work belong to. The same person in the same company always gets the same
 * value; it is opaque (HMAC) and authenticates nothing. A header, not a body field: an older open page parses the body strictly.
 */
export const PERSON_KEY_HEADER = 'x-mosaid-person-key';

export function makePersonKey(pepper: string, companyId: string, userId: string): string {
  return createHmac('sha256', pepper)
    .update('mosaid:offline-person:v1\0')
    .update(companyId)
    .update('\0')
    .update(userId)
    .digest('base64url');
}

export function matchesSessionProof(provided: unknown, expected: string | undefined): boolean {
  return expected !== undefined
    && typeof provided === 'string'
    && /^[A-Za-z0-9_-]{43}$/.test(provided)
    && timingSafeEqual(Buffer.from(provided), Buffer.from(expected));
}
