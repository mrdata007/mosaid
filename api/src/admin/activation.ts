// The activation link, admin side (1380): make the token, seal it, build what the database needs.
// The admin program has NO outbound network (lead decision on #382) and never sends a mail. It makes the token (32 random
// bytes, base64url), hands the database (a) its SHA-256, which is all that is stored of it, and (b) the token SEALED under
// the outbox public key (activation-seal.ts): the customer API's sender, the only holder of the private key, opens it at
// send time, builds `<WEB_APP_URL>/activer#t=<token>` and mails it. So the clear token exists in this program's memory for
// the length of one request, and after that nowhere readable by it: not in an answer, a journal row, a log line, or the
// database. The `#` keeps it out of every server log; the page consumes nothing on load (mail scanners pre-open links).
import type { KeyObject } from 'node:crypto';
import { sealToken } from '../auth/activation-seal.js';
import { newToken, sha256hex } from '../auth/session.js';

export interface MintedToken {
  /** The clear token: sealed at once, never returned, stored or logged. */
  token: string;
  /** SHA-256 hex: the only form the database keeps. */
  hash: string;
  /** RSA-OAEP of the token under the outbox public key (base64). */
  sealed: string;
}

export function mintSealedToken(publicKey: KeyObject): MintedToken {
  const token = newToken();
  return { token, hash: sha256hex(token), sealed: sealToken(publicKey, token) };
}

export const activationUrl = (appUrl: string, token: string): string => `${appUrl.replace(/\/+$/, '')}/activer#t=${token}`;

/** "k***@exemple.ma": where it went, never the whole address. */
export function maskEmail(email: string): string {
  const at = email.lastIndexOf('@');
  if (at < 1) return '***';
  return `${email.slice(0, 1)}***${email.slice(at)}`;
}
