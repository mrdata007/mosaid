// POST /v1/terms/accept   body JSON { kind, version, lang, sha256 }  -> 200 { created } or { code }
// 1130: one person accepts one published text (the sign-in gate, Paramètres > Documents acceptés). Run AS THE CALLER
// through the internal op terms.accept (app.terms_accept: latest version, exact text, owner-only kinds by the
// owner), with the keyed hash of the caller's IP (HMAC-SHA256 under the server's PIN pepper: the IP itself is never
// stored, and the hash cannot be reversed without the server's secret). No PIN, except for 'ai_data' (the executor
// asks the owner's PIN of the last hour: it opens the AI / voice wall). An expired trial may still accept
// (the acceptance is the one write, like the PDF route's own file row); a blocked account answers 403 account_blocked.
// A human route only: never marked as an AI channel (the database refuses an AI channel or a connector anyway).
import { createHmac } from 'node:crypto';
import { TERMS_ACCEPT_PATH, TermsAcceptBody } from '@erp/contract';
import type { FastifyInstance } from 'fastify';
import type { DbPool } from '../db.js';
import { ApiError } from '../errors.js';
import { runOp, type SessionResolver } from '../executor.js';
import { sessionToken, type WebCookies } from '../http.js';
import { INTERNAL_REGISTRY } from '../registry/index.js';

export interface TermsRouteDeps {
  pool: DbPool;
  sessions: SessionResolver;
  now: () => Date;
  cookies: WebCookies;
  ipMax: number;
  /** The server's PIN pepper: keys the IP hash. */
  pepper: string;
}

/** The stored form of an IP: 64 hex, keyed (null when the socket gave none). IPv4-mapped IPv6 counts as IPv4. */
export function termsIpHash(pepper: string, ip: string | undefined): string | null {
  const raw = (ip ?? '').trim().replace(/^::ffff:(?=\d+\.\d+\.\d+\.\d+$)/, '');
  if (raw === '') return null;
  return createHmac('sha256', pepper).update('mosaid:terms-ip:v1\0').update(raw).digest('hex');
}

export function registerTermsRoutes(app: FastifyInstance, deps: TermsRouteDeps): void {
  const exec = { pool: deps.pool, sessions: deps.sessions, now: deps.now };
  const accept = INTERNAL_REGISTRY.get('terms.accept');
  if (!accept) throw new Error('terms.accept missing');

  app.post(TERMS_ACCEPT_PATH, { config: { rateLimit: { max: deps.ipMax, timeWindow: 60_000 } }, bodyLimit: 4 * 1024 }, async (req) => {
    const token = sessionToken(req, deps.cookies);
    if (!token) throw new ApiError(401, 'no_session');
    const body = TermsAcceptBody.safeParse(req.body ?? null);
    if (!body.success) throw new ApiError(400, 'invalid_input');
    const r = (await runOp(exec, accept, token, { ...body.data, ipHash: termsIpHash(deps.pepper, req.ip) }, { allowWriteWhenReadOnly: true })) as {
      created: boolean;
    };
    return { created: r.created };
  });
}
