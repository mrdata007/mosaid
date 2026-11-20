// Signed unsubscribe tokens for the automatic e-mails (design 2026-11-20 §5 rule 6).
// token = base64url(JSON {kind, company, id}) + '.' + base64url(HMAC-SHA256(payload, secret)).
// No expiry on purpose: an unsubscribe link in an old e-mail must keep working. The token only lets its
// holder STOP e-mails to one customer or one member: it reads nothing and starts nothing.
import { createHmac, timingSafeEqual } from 'node:crypto';

export interface UnsubTarget {
  kind: 'customer' | 'member';
  company: string;
  id: string;
}

export const MIN_SECRET_LENGTH = 32;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const B64URL = /^[A-Za-z0-9_-]+$/;

function mac(payload: string, secret: string): Buffer {
  return createHmac('sha256', secret).update(`mosaid-mail-unsubscribe:${payload}`).digest();
}

export function signToken(t: UnsubTarget, secret: string): string {
  if (secret.length < MIN_SECRET_LENGTH) throw new Error('mail_unsubscribe_secret');
  const payload = Buffer.from(JSON.stringify({ kind: t.kind, company: t.company, id: t.id })).toString('base64url');
  return `${payload}.${mac(payload, secret).toString('base64url')}`;
}

export function verifyToken(token: string, secret: string): UnsubTarget | null {
  if (secret.length < MIN_SECRET_LENGTH || token.length > 512) return null;
  const parts = token.split('.');
  if (parts.length !== 2) return null;
  const [payload, sig] = parts as [string, string];
  if (!B64URL.test(payload) || !B64URL.test(sig)) return null;
  const given = Buffer.from(sig, 'base64url');
  const want = mac(payload, secret);
  if (given.length !== want.length || !timingSafeEqual(given, want)) return null;
  try {
    const p = JSON.parse(Buffer.from(payload, 'base64url').toString('utf8')) as Record<string, unknown>;
    if ((p.kind !== 'customer' && p.kind !== 'member') || typeof p.company !== 'string' || typeof p.id !== 'string') return null;
    if (!UUID.test(p.company) || !UUID.test(p.id)) return null;
    return { kind: p.kind, company: p.company, id: p.id };
  } catch {
    return null;
  }
}

/** The link printed at the bottom of an e-mail. */
export function unsubscribeUrl(publicUrl: string, route: string, t: UnsubTarget, secret: string): string {
  return `${publicUrl.replace(/\/+$/, '')}${route}?t=${encodeURIComponent(signToken(t, secret))}`;
}
