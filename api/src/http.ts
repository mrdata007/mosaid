// Small HTTP helpers shared by the routes.
import type { FastifyRequest } from 'fastify';

/** `Authorization: Bearer <token>` -> token, else null. */
export function bearerToken(header: unknown): string | null {
  if (typeof header !== 'string') return null;
  const m = /^Bearer ([A-Za-z0-9._~+/=-]{1,256})$/.exec(header);
  return m?.[1] ?? null;
}

// ---- browser cookies (Plan 4b W-D3) --------------------------------------------------------------
// Production (COOKIE_SECURE=true): `__Host-` names, so the browser accepts them only with Secure,
// Path=/ and no Domain, set by an https page — a sibling sub-domain cannot plant or overwrite them.
// MDN (Set-Cookie, "Cookie prefixes", read 2026-11-17) does not say whether http://localhost may set
// a `__Host-` cookie, so local http dev (COOKIE_SECURE=false, loopback HOST only, config.ts) uses
// plain names without Secure. Only the names of the current mode are ever read: a production server
// never accepts a plain `mo_sess` cookie.

export interface WebCookies {
  device: string;
  session: string;
  /** 0156: the owner recovery request (10 minutes). */
  recovery: string;
  /** 0194: the password reset request (10 minutes; its own cookie, so it never mixes with a recovery). */
  reset: string;
  secure: boolean;
}

export function webCookies(secure: boolean): WebCookies {
  return secure
    ? { device: '__Host-mo_dev', session: '__Host-mo_sess', recovery: '__Host-mo_rec', reset: '__Host-mo_pwr', secure: true }
    : { device: 'mo_dev', session: 'mo_sess', recovery: 'mo_rec', reset: 'mo_pwr', secure: false };
}

/** W5-7 Customer portal cookie name (completely separate from internal app cookies). */
export const PORTAL_HEADER = 'x-mosaid-portal';
export function portalCookieName(secure: boolean): string {
  return secure ? '__Host-mo_portal' : 'mo_portal';
}

/** Device secrets and session tokens are 32 random bytes, base64url (43 characters). */
const COOKIE_VALUE_RE = /^[A-Za-z0-9_-]{43}$/;

/** A cookie's value when it has the shape of a secret / token, else null. */
export function cookieValue(req: FastifyRequest, name: string): string | null {
  const v = (req.cookies as Record<string, string | undefined> | undefined)?.[name];
  return typeof v === 'string' && COOKIE_VALUE_RE.test(v) ? v : null;
}

/** True when the request carries the cookie at all (any value): the CSRF guard looks at this. */
export function hasCookie(req: FastifyRequest, name: string): boolean {
  const v = (req.cookies as Record<string, string | undefined> | undefined)?.[name];
  return typeof v === 'string' && v !== '';
}

/**
 * The session token of a request: the Bearer header (phones), else the session cookie (browsers).
 * A request with a Bearer header never uses a cookie. A cookie token is only ever returned for a
 * request that passed the web guard (web-guard.ts runs on every request before any route).
 */
export function sessionToken(req: FastifyRequest, cookies: WebCookies): string | null {
  return bearerToken(req.headers.authorization) ?? cookieValue(req, cookies.session);
}
