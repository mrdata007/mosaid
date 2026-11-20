// The admin program's request guard (plan D2), stricter than the customer web guard. Runs as the
// first onRequest hook on every request, before rate limits, body parsing, cookies or any database
// call:
//   1. the exact `GET /admin/v1/healthz` (container health check, reads nothing) passes from a
//      loopback address, and from the allow-list's addresses;
//   2. IP allow-list (ADMIN_ALLOW_IPS), when set: another address -> 403 forbidden_ip;
//   3. Host must equal ADMIN_DOMAIN (the host of ADMIN_ORIGIN) -> else 403 bad_origin;
//   4. no Authorization header at all (no Bearer here) -> 401 no_session;
//   5. Sec-Fetch-Site, when sent, must be 'same-origin' ('same-site' is refused: app.mosaid.ma is a
//      sibling) -> else 403 bad_origin;
//   6. Origin: required and exact on every method but GET / HEAD; exact when sent on GET / HEAD;
//   7. header X-Mosaid-Admin: 1 on EVERY request but that exact health check (default deny, QA STOP 1
//      F1: no decision on a path prefix, so /%61dmin/..., //admin/..., /admin/v1/healthz. ... cannot
//      skip it). A custom header cannot be sent cross-origin without a CORS preflight, and this
//      program answers none.
import { ADMIN_HEADER } from '@erp/contract';
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import type { BlockList } from 'node:net';
import { isIP } from 'node:net';

export interface AdminGuardOptions {
  /** host[:port] accepted in the Host header */
  domain: string;
  /** exact Origin, e.g. https://admin.mosaid.ma */
  origin: string;
  allowIps: BlockList | null;
}

export const HEALTHZ = '/admin/v1/healthz';
const SAFE = new Set(['GET', 'HEAD']);

/** The client address as the allow-list sees it ('::ffff:1.2.3.4' -> '1.2.3.4'). */
function clientIp(req: FastifyRequest): { addr: string; type: 'ipv4' | 'ipv6' } | null {
  const raw = (req.ip ?? '').replace(/^::ffff:(?=\d+\.\d+\.\d+\.\d+$)/, '');
  const k = isIP(raw);
  return k === 0 ? null : { addr: raw, type: k === 4 ? 'ipv4' : 'ipv6' };
}

const isLoopback = (ip: { addr: string; type: 'ipv4' | 'ipv6' } | null): boolean =>
  ip !== null && (ip.type === 'ipv4' ? ip.addr.startsWith('127.') : ip.addr === '::1');

/** null = allowed; else the refusal. Exported for unit tests. */
export function adminGuardCheck(req: FastifyRequest, o: AdminGuardOptions): { status: number; code: 'forbidden_ip' | 'bad_origin' | 'no_session' } | null {
  const ip = clientIp(req);
  // The raw request line, byte for byte: no decoding, no query string.
  const healthz = req.url === HEALTHZ && SAFE.has(req.method);
  if (healthz && isLoopback(ip)) return null;
  if (o.allowIps && (!ip || !o.allowIps.check(ip.addr, ip.type))) return { status: 403, code: 'forbidden_ip' };
  if (healthz) return null;
  const host = typeof req.headers.host === 'string' ? req.headers.host.toLowerCase() : '';
  if (host !== o.domain.toLowerCase()) return { status: 403, code: 'bad_origin' };
  if (req.headers.authorization !== undefined) return { status: 401, code: 'no_session' };
  const sfs = req.headers['sec-fetch-site'];
  if (sfs !== undefined && sfs !== 'same-origin') return { status: 403, code: 'bad_origin' };
  const origin = req.headers.origin;
  if (SAFE.has(req.method)) {
    if (origin !== undefined && origin !== o.origin) return { status: 403, code: 'bad_origin' };
  } else if (origin !== o.origin) {
    return { status: 403, code: 'bad_origin' };
  }
  if (req.headers[ADMIN_HEADER] !== '1') return { status: 403, code: 'bad_origin' };
  return null;
}

/** Registers the guard on the whole server (skip-override: not encapsulated). Register it first. */
export async function adminGuardPlugin(app: FastifyInstance, o: AdminGuardOptions): Promise<void> {
  app.addHook('onRequest', async (req: FastifyRequest, reply: FastifyReply) => {
    const refused = adminGuardCheck(req, o);
    if (refused) return reply.code(refused.status).send({ code: refused.code });
  });
}
(adminGuardPlugin as unknown as Record<symbol, boolean>)[Symbol.for('skip-override')] = true;
