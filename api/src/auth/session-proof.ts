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

export function matchesSessionProof(provided: unknown, expected: string | undefined): boolean {
  return expected !== undefined
    && typeof provided === 'string'
    && /^[A-Za-z0-9_-]{43}$/.test(provided)
    && timingSafeEqual(Buffer.from(provided), Buffer.from(expected));
}
