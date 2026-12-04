// CSRF guard for browser (cookie-authenticated) requests. Plan 4b W-D3.
// SameSite=Strict + the __Host- prefix already keep other sites' requests from carrying our cookies,
// but sibling sub-domains count as the "same site" for SameSite, so every request that USES a cookie
// must also prove it comes from our own page script:
//   - a request is "cookie-authenticated" when it has no valid Bearer header and carries one of our
//     two cookies (any value), or when it goes to a /v1/web/* route (those work only with cookies);
//   - `Sec-Fetch-Site: cross-site` -> refused, whatever the method;
//   - unsafe methods (POST, ...): header `X-Mosaid-Web: 1` AND an `Origin` listed in WEB_ORIGINS;
//     a custom header cannot be sent cross-origin without a CORS preflight, and this API answers no
//     preflight (no CORS anywhere);
//   - GET / HEAD: an Origin, when the browser sends one, must be listed. /v1/web/* GETs also need the
//     header (only our script calls them). GET /v1/files/:id needs no header, so an <img> works with
//     the cookie alone; its answer carries Cross-Origin-Resource-Policy: same-origin (files/routes.ts).
// Anything else -> 403 bad_origin, before rate limits, session checks or body parsing.
// Bearer clients (phones) are never affected: with a valid Bearer header cookies are ignored
// (sessionToken in http.ts) and this guard lets the request through.
import { WEB_HEADER } from '@erp/contract';
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { bearerToken, hasCookie, type WebCookies } from '../http.js';

export interface WebGuardOptions {
  origins: readonly string[];
  cookies: WebCookies;
}

const SAFE = new Set(['GET', 'HEAD']);

/** True when the request is allowed by the guard. Exported for unit tests. */
export function webGuardAllows(req: FastifyRequest, o: WebGuardOptions, allowed: ReadonlySet<string>): boolean {
  const route = req.routeOptions.url ?? '';
  // /v1/public/* (the public site's form) never reads a session or a cookie: a browser sending our
  // cookies along (mosaid.ma and app.mosaid.ma are the same site) must not be refused there. Those
  // routes check their own Origin list (public/demo-request.ts).
  if (route.startsWith('/v1/public/')) return true;
  // W5-7: /v1/portal/* has its own isolated origin + header CSRF guard and its own cookie; it never reads internal cookies.
  if (route.startsWith('/v1/portal/')) return true;
  const isWeb = route.startsWith('/v1/web/');
  const usesCookie = bearerToken(req.headers.authorization) === null && (hasCookie(req, o.cookies.session) || hasCookie(req, o.cookies.device));
  if (!isWeb && !usesCookie) return true;

  // A browser that says the request comes from another site is refused outright (GETs included,
  // e.g. an <img> on another site): Fetch Metadata, sent by current browsers on every request.
  if (req.headers['sec-fetch-site'] === 'cross-site') return false;
  const origin = req.headers.origin;
  const headerOk = req.headers[WEB_HEADER] === '1';
  if (origin !== undefined && !allowed.has(origin)) return false;
  if (SAFE.has(req.method)) return !isWeb || headerOk;
  return headerOk && origin !== undefined;
}

/**
 * Registers the guard as an onRequest hook on the whole server. Must be registered AFTER
 * @fastify/cookie (its onRequest hook fills req.cookies); server.ts does this with a plugin that
 * skips encapsulation, loaded in order after the cookie plugin.
 */
export async function webGuardPlugin(app: FastifyInstance, o: WebGuardOptions): Promise<void> {
  const allowed = new Set(o.origins);
  app.addHook('onRequest', async (req: FastifyRequest, reply: FastifyReply) => {
    if (req.cookies == null) throw new Error('web_guard_before_cookie_plugin'); // fail closed
    if (!webGuardAllows(req, o, allowed)) return reply.code(403).send({ code: 'bad_origin' });
  });
}
// The hook must apply to every route, not only to this plugin's own scope.
// [Docs: fastify.dev Reference/Plugins, "Handle the scope": skip-override]
(webGuardPlugin as unknown as Record<symbol, boolean>)[Symbol.for('skip-override')] = true;
