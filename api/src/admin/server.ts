// The admin program's HTTP server (plan D2): its own Fastify instance, its own host
// (ADMIN_DOMAIN), its own process (admin/main.ts) and database login (erp_admin -> app_staff).
// It registers NO customer route (/v1/*, /mcp, /oauth): those answer 404 here, and the customer
// server registers no /admin route. buildAdminServer() never listens; tests use inject().
// Every answer: { code } errors only, Cache-Control: no-store, X-Robots-Tag: noindex, and the
// security headers. No CORS anywhere. Bodies are never logged; cookie / authorization headers are
// redacted from any log line.
import cookie from '@fastify/cookie';
import rateLimit from '@fastify/rate-limit';
import Fastify, { type FastifyInstance } from 'fastify';
import type { Writable } from 'node:stream';
import type { DbPool } from '../db.js';
import { registerAdminActivationRoutes } from './activation-routes.js';
import { registerAdminAiRoutes } from './ai-routes.js';
import { registerAdminAuthRoutes } from './auth-routes.js';
import { registerAdminBillingRoutes } from './billing-routes.js';
import type { AdminConfig } from './config.js';
import { registerAdminDemoRoutes } from './demo-routes.js';
import { registerAdminSelfSignupRoutes } from './self-signup-routes.js';
import { onboardingFromPepper } from './onboarding-credential.js';
import type { OnboardingPort } from './onboarding-port.js';
import { registerAdminOnboardingRoutes } from './onboarding-routes.js';
import { makeLeadAlert, type LeadAlert } from '../lead-alert.js';
import { adminGuardPlugin, HEALTHZ } from './guard.js';
import { registerAdminDiagnosticsRoutes } from './diagnostics-routes.js';
import { registerAdminFlagsRoutes } from './flags-routes.js';
import { registerAdminPinRoutes } from './pin-routes.js';
import { registerAdminRoleGate } from './role-gate.js';
import { registerAdminTenantsRoutes } from './tenants-routes.js';
import { registerAdminReadRoutes } from './read-routes.js';
import { makeStaffHasher, type StaffHasher } from './secrets.js';
import { mapStaffError, staffTx } from './tx.js';
import { registerAdminWhatsAppRoutes } from './whatsapp-routes.js';
import { registerAdminWriteRoutes } from './write-routes.js';

export interface AdminServerDeps {
  db: DbPool;
  config: AdminConfig;
  /** Passphrase hashing. Default: scrypt with STAFF_PEPPER. */
  hasher?: StaffHasher;
  /** Clock (kept for later routes). Default: the system clock. */
  now?: () => Date;
  /** Where log lines go (tests capture them). Default: stdout. */
  logStream?: Writable;
  /**
   * Slice A8 (create a company, access sheets). Default: from config.pinPepper (null without it: the
   * routes answer 404, the session says onboarding: false). main.ts passes one after the argon2 self-test.
   */
  onboarding?: OnboardingPort | null;
  /** Phone alert for a new company. Default: ntfy at config.alertNtfyUrl (none when unset). Tests pass a fake. */
  leadAlert?: LeadAlert;
}

/** Same values as the web app (web/vite.config.ts SECURITY_HEADERS), plus what an API answer needs. */
export const ADMIN_SECURITY_HEADERS: Readonly<Record<string, string>> = Object.freeze({
  'cache-control': 'no-store',
  'x-robots-tag': 'noindex, nofollow',
  'x-content-type-options': 'nosniff',
  'referrer-policy': 'no-referrer',
  'x-frame-options': 'DENY',
  'content-security-policy': "default-src 'none'; frame-ancestors 'none'; base-uri 'none'",
  'cross-origin-resource-policy': 'same-origin',
  'strict-transport-security': 'max-age=31536000',
});

export const ADMIN_BODY_LIMIT = 16 * 1024;

export interface AdminRoute {
  method: string;
  url: string;
}
const ROUTE_TABLES = new WeakMap<FastifyInstance, AdminRoute[]>();

/** Every route this admin server registered (method + path pattern); tests walk it (T17 canary). */
export function adminRouteTable(app: FastifyInstance): readonly AdminRoute[] {
  return ROUTE_TABLES.get(app) ?? [];
}

export function buildAdminServer(deps: AdminServerDeps): FastifyInstance {
  const { config } = deps;
  const hasher = deps.hasher ?? makeStaffHasher(config.staffPepper);
  const now = deps.now ?? (() => new Date());
  const onboarding = deps.onboarding !== undefined ? deps.onboarding : onboardingFromPepper(config.pinPepper);

  const app = Fastify({
    logger: {
      level: config.logLevel,
      ...(deps.logStream ? { stream: deps.logStream } : {}),
      redact: { paths: ['req.headers.authorization', 'req.headers.cookie', 'res.headers["set-cookie"]', 'req.body', 'body'], censor: '[redacted]' },
    },
    trustProxy: config.trustProxy,
    bodyLimit: ADMIN_BODY_LIMIT,
  });

  const routes: AdminRoute[] = [];
  ROUTE_TABLES.set(app, routes);
  app.addHook('onRoute', (r) => {
    for (const m of Array.isArray(r.method) ? r.method : [r.method]) routes.push({ method: String(m), url: r.url });
  });

  // The guard first: nothing (cookies, rate limits, body parsing, database) runs for a refused request.
  void app.register(adminGuardPlugin, { domain: config.adminDomain, origin: config.adminOrigin, allowIps: config.allowIps });
  void app.register(cookie);
  registerAdminRoleGate(app, { pool: deps.db });

  app.addHook('onSend', async (_req, reply) => {
    for (const [k, v] of Object.entries(ADMIN_SECURITY_HEADERS)) reply.header(k, v);
  });

  app.setNotFoundHandler(async (_req, reply) => reply.code(404).send({ code: 'not_found' }));

  app.setErrorHandler(async (err: unknown, req, reply) => {
    const e = err as { statusCode?: number; code?: string };
    const mapped = mapStaffError(err);
    if (mapped) return reply.code(mapped.status).send({ code: mapped.code });
    const status = typeof e.statusCode === 'number' ? e.statusCode : 500;
    if (status === 429) return reply.code(429).send({ code: 'rate_limited' });
    if (status === 413) return reply.code(413).send({ code: 'too_large' });
    if (status >= 400 && status < 500) return reply.code(400).send({ code: 'invalid_input' });
    // The kind of error and the request id only: a message may carry SQL or input.
    req.log.error({ errCode: typeof e.code === 'string' ? e.code : 'unknown' }, 'internal_error');
    return reply.code(500).send({ code: 'internal', requestId: req.id });
  });

  void app.register(rateLimit, { global: false });

  void app.register(async (scope) => {
    // Container health check (no session): the database answers as app_staff, nothing is read.
    scope.get(HEALTHZ, { config: { rateLimit: { max: config.ipMax, timeWindow: 60_000 } } }, async () => {
      await staffTx(deps.db, (c) => c.query('SELECT 1'));
      return { ok: true };
    });
    registerAdminAuthRoutes(scope, { pool: deps.db, hasher, config, now, onboarding: onboarding !== null, activationMail: config.activationSeal !== null });
    registerAdminReadRoutes(scope, { pool: deps.db, config });
    registerAdminWriteRoutes(scope, { pool: deps.db, config });
    registerAdminDemoRoutes(scope, { pool: deps.db, config, now });
    registerAdminSelfSignupRoutes(scope, { pool: deps.db, config });
    registerAdminBillingRoutes(scope, { pool: deps.db, config });
    registerAdminAiRoutes(scope, { pool: deps.db, config });
    registerAdminOnboardingRoutes(scope, {
      pool: deps.db,
      config,
      port: onboarding,
      alert: deps.leadAlert ?? makeLeadAlert(config.alertNtfyUrl, app.log),
    });
    registerAdminActivationRoutes(scope, { pool: deps.db, config });
    registerAdminDiagnosticsRoutes(scope, { pool: deps.db, config });
    registerAdminTenantsRoutes(scope, { pool: deps.db, config });
    registerAdminPinRoutes(scope, { pool: deps.db, hasher, config });
    registerAdminFlagsRoutes(scope, { pool: deps.db, config });
    registerAdminWhatsAppRoutes(scope, { pool: deps.db, config });
  });

  return app;
}
