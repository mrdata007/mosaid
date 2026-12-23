// The admin program's central role gate: one table of "METHOD /route pattern" -> the lowest role that may call it
// (the three-role model stays: lecture < exploitation < admin), enforced in a preValidation hook BEFORE any body is
// read or validated, so a refused caller learns nothing from a 400 and a forgotten check inside a route cannot open
// a door. Every route still checks its own role in the database (staff._require): this is the second lock.
//   - 'public'  : no session needed (the login form, the container health check, logout which is idempotent);
//   - 'session' : any signed-in staff member, even before the forced password change (session, password);
//   - a role    : staff._require(token, role) (a temporary password must be changed first).
// A route that is NOT in the table is refused (403 forbidden_role) until it is listed here: the table is the audit
// (api/test/admin-route-audit.test.ts walks adminRouteTable() and checks both directions).
// Answers are always { code }: 401 no_session, 403 forbidden_role, 403 password_change_required.
import { ADMIN_COOKIE } from '@erp/contract';
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { sha256hex } from '../auth/session.js';
import type { DbPool } from '../db.js';
import { cookieValue } from '../http.js';
import { mapStaffError, staffCall } from './tx.js';

export type AdminRouteRole = 'public' | 'session' | 'lecture' | 'exploitation' | 'admin';

/** Route -> lowest role. Some routes need more for some inputs (suspending a company: admin + PIN, checked by the database). */
export const ADMIN_ROUTE_ROLES: Readonly<Record<string, AdminRouteRole>> = Object.freeze({
  // session
  'GET /admin/v1/healthz': 'public',
  'POST /admin/v1/login': 'public',
  'POST /admin/v1/logout': 'public',
  'GET /admin/v1/session': 'session',
  'POST /admin/v1/password': 'session',
  'GET /admin/v1/audit': 'lecture',
  'GET /admin/v1/staff': 'lecture',
  'POST /admin/v1/staff/:id/disable': 'admin',
  // staff PIN (migration 1494)
  'GET /admin/v1/pin/status': 'lecture',
  'POST /admin/v1/pin/verify': 'lecture',
  'POST /admin/v1/pin/set': 'lecture',
  // support & diagnostics (migration 1493)
  'GET /admin/v1/diagnostics/companies': 'lecture',
  'GET /admin/v1/diagnostics/audit': 'lecture',
  'GET /admin/v1/diagnostics/audit/facets': 'lecture',
  'GET /admin/v1/diagnostics/infra': 'lecture',
  // tenants, renewals, executive overview (migration 1492)
  'GET /admin/v1/tenants': 'lecture',
  'GET /admin/v1/tenants/filters': 'lecture',
  'GET /admin/v1/tenants/search': 'lecture',
  'GET /admin/v1/tenants/:id/overview': 'lecture',
  'GET /admin/v1/tenants/:id/activation-ref': 'lecture', // 1519
  'GET /admin/v1/renewals': 'lecture',
  'GET /admin/v1/executive': 'lecture',
  'POST /admin/v1/tenants/:id/activate-virement': 'admin',
  // companies: reads
  'GET /admin/v1/companies': 'lecture',
  'GET /admin/v1/companies/:id': 'lecture',
  'POST /admin/v1/companies/:id/reveal-phone': 'admin',
  'GET /admin/v1/payment-account': 'admin',
  'GET /admin/v1/health': 'lecture',
  // companies: writes (plan: exploitation, but leaving 'active' / suspending is admin, and suspending also asks the PIN)
  'POST /admin/v1/companies/:id/plan': 'exploitation',
  'POST /admin/v1/companies/:id/pack': 'exploitation',
  'POST /admin/v1/companies/:id/sector': 'exploitation',
  'POST /admin/v1/companies/:id/ai-switch': 'exploitation',
  'POST /admin/v1/companies/:id/ai-budget': 'exploitation',
  'POST /admin/v1/companies/:id/storage-quota': 'exploitation',
  'POST /admin/v1/companies/:id/plan-tier': 'exploitation',
  'POST /admin/v1/companies/:id/ai-doc-pack': 'exploitation',
  'POST /admin/v1/payment-account': 'admin',
  // module switches (migration 1494): turning one OFF also asks the PIN
  'GET /admin/v1/companies/:id/modules': 'lecture',
  'POST /admin/v1/companies/:id/modules': 'exploitation',
  'GET /admin/v1/modules': 'lecture',
  // demo requests
  'GET /admin/v1/demo-requests': 'lecture',
  'POST /admin/v1/demo-requests/:id/status': 'exploitation',
  'GET /admin/v1/demo-requests/:id/review': 'admin',
  'POST /admin/v1/demo-requests/export': 'admin',
  'POST /admin/v1/demo-requests/:id/convert': 'admin',
  // self sign-ups
  'GET /admin/v1/self-signups': 'lecture',
  'POST /admin/v1/self-signups/:id/block': 'exploitation',
  'POST /admin/v1/self-signups/:id/approve': 'exploitation',
  'POST /admin/v1/self-signups/:id/reject': 'exploitation',
  // billing
  'GET /admin/v1/companies/:id/subscription': 'lecture',
  'POST /admin/v1/companies/:id/plan-choice': 'admin',
  'POST /admin/v1/companies/:id/payment': 'admin',
  'POST /admin/v1/companies/:id/grace': 'admin',
  'POST /admin/v1/companies/:id/paid-until': 'admin',
  'POST /admin/v1/companies/:id/payments/:paymentId/invoice': 'admin',
  // AI usage
  'GET /admin/v1/ai/usage': 'lecture',
  'GET /admin/v1/ai/usage/:companyId': 'lecture',
  // onboarding and activation
  'POST /admin/v1/companies': 'admin',
  'POST /admin/v1/companies/:id/sheet': 'admin',
  'GET /admin/v1/owners-not-activated': 'lecture',
  'GET /admin/v1/activation': 'lecture',
  'POST /admin/v1/companies/:id/activation/resend': 'admin',
  // the WhatsApp inbox (migration 1609): people's messages, so nothing for lecture
  'GET /admin/v1/whatsapp/unread': 'exploitation',
  'GET /admin/v1/whatsapp/conversations': 'exploitation',
  'GET /admin/v1/whatsapp/conversations/:id': 'exploitation',
  'GET /admin/v1/whatsapp/messages/:id/file': 'exploitation',
  'POST /admin/v1/whatsapp/conversations/:id/read': 'exploitation',
  'POST /admin/v1/whatsapp/conversations/:id/reply': 'exploitation',
  'POST /admin/v1/whatsapp/conversations/:id/bot': 'exploitation',
  'POST /admin/v1/whatsapp/conversations/:id/delete': 'admin',
});

/** The high-stakes actions that also ask the staff PIN (documented here; the checks live in the database / the routes). */
export const ADMIN_PIN_GATED: readonly string[] = Object.freeze([
  'POST /admin/v1/companies/:id/plan (state "locked": suspend)',
  'POST /admin/v1/companies/:id/modules (enabled false: module OFF)',
  'POST /admin/v1/payment-account',
  'POST /admin/v1/companies/:id/sheet (new access sheet = account reset)',
  'POST /admin/v1/staff/:id/disable',
]);

export interface AdminRoleGateDeps {
  pool: DbPool;
}

/** Registers the gate. Register it BEFORE the routes, in the same scope (server.ts). */
export function registerAdminRoleGate(app: FastifyInstance, deps: AdminRoleGateDeps): void {
  app.addHook('preValidation', async (req: FastifyRequest, reply: FastifyReply) => {
    const url = req.routeOptions?.url;
    if (!url) return; // the 404 handler
    const method = req.method === 'HEAD' ? 'GET' : req.method;
    const need = ADMIN_ROUTE_ROLES[`${method} ${url}`];
    if (need === 'public') return;
    if (need === undefined) return reply.code(403).send({ code: 'forbidden_role' }); // fail closed
    const token = cookieValue(req, ADMIN_COOKIE);
    if (!token) return reply.code(401).send({ code: 'no_session' });
    const th = sha256hex(token);
    const role = need === 'session' ? 'lecture' : need;
    try {
      await staffCall(deps.pool, th, (c) => c.query('SELECT staff.check_role($1, $2, $3)', [th, role, need === 'session']));
    } catch (err) {
      const m = mapStaffError(err);
      if (m && (m.status === 401 || m.status === 403)) return reply.code(m.status).send({ code: m.code });
      throw err;
    }
  });
}
