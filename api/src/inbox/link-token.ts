// Signed per-company upload link tokens (W5-5c, 1221):
//   token = base64url(id) + '.' + base64url(HMAC-SHA256(INBOX_LINK_SECRET, 'mosaid-inbox-link-v1:' + id + '|' + version))
// Nothing secret is stored in the database: the owner can always show the link or QR again, and
// rotating a link increments `version` (immediately invalidating every previous token).
// Same security family as api/src/mail/unsub.ts (node:crypto only, zero npm packages).
import { createHmac, timingSafeEqual } from 'node:crypto';

export const MIN_INBOX_LINK_SECRET_LENGTH = 32;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const B64URL = /^[A-Za-z0-9_-]+$/;

function mac(id: string, version: number, secret: string): Buffer {
  return createHmac('sha256', secret).update(`mosaid-inbox-link-v1:${id}|${version}`).digest();
}

/** Signs a link id + version into a URL-safe token. */
export function signInboxLinkToken(id: string, version: number, secret: string): string {
  const normId = id.toLowerCase();
  if (!UUID.test(normId) || !Number.isInteger(version) || version < 1) throw new Error('invalid_inbox_link');
  if (secret.length < MIN_INBOX_LINK_SECRET_LENGTH) throw new Error('inbox_link_secret');
  const idPart = Buffer.from(normId, 'utf8').toString('base64url');
  const sigPart = mac(normId, version, secret).toString('base64url');
  return `${idPart}.${sigPart}`;
}

/** Extracts the candidate link UUID from a token without checking the signature yet (for DB lookup). */
export function parseInboxLinkToken(token: string): { id: string; sig: Buffer } | null {
  if (typeof token !== 'string' || token.length < 10 || token.length > 256) return null;
  const parts = token.split('.');
  if (parts.length !== 2) return null;
  const [idPart, sigPart] = parts as [string, string];
  if (!B64URL.test(idPart) || !B64URL.test(sigPart)) return null;
  const id = Buffer.from(idPart, 'base64url').toString('utf8');
  if (!UUID.test(id)) return null;
  const sig = Buffer.from(sigPart, 'base64url');
  if (sig.length !== 32) return null;
  return { id, sig };
}

/** Constant-time HMAC verification against the link's current live version from the database. */
export function verifyInboxLinkToken(token: string, expectedId: string, version: number, secret: string): boolean {
  if (secret.length < MIN_INBOX_LINK_SECRET_LENGTH) return false;
  if (!Number.isInteger(version) || version < 1) return false;
  const parsed = parseInboxLinkToken(token);
  if (!parsed || parsed.id !== expectedId.toLowerCase()) return false;
  const want = mac(parsed.id, version, secret);
  return parsed.sig.length === want.length && timingSafeEqual(parsed.sig, want);
}
