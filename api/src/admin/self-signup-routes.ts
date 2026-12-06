// Admin staff routes for self-service sign-ups (1480), same access rules as demo requests:
//   GET  /admin/v1/self-signups?status=&page=   lecture       list pending/to_review/verified/blocked/rejected/expired sign-ups
//   POST /admin/v1/self-signups/:id/block       exploitation  { clientEventId, reason } -> block a pending/to_review sign-up
//   POST /admin/v1/self-signups/:id/approve     exploitation  { clientEventId, reason } -> approve a verified to_review sign-up (creates company + 1380 activation outbox)
//   POST /admin/v1/self-signups/:id/reject      exploitation  { clientEventId, reason } -> reject a pending/to_review sign-up (owner gets nothing more)
import { ADMIN_COOKIE, AdminWriteAnswer, AdminWriteBase, z } from '@erp/contract';
import type { FastifyInstance, FastifyRequest } from 'fastify';
import { sha256hex } from '../auth/session.js';
import type { DbPool } from '../db.js';
import { cookieValue } from '../http.js';
import { mintSealedToken } from './activation.js';
import type { AdminConfig } from './config.js';
import { AdminError, staffCall } from './tx.js';

export interface AdminSelfSignupDeps {
  pool: DbPool;
  config: AdminConfig;
}

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const ACTIVATION_DAYS = 7;

const ListQuery = z.strictObject({
  status: z.enum(['pending', 'to_review', 'verified', 'blocked', 'rejected', 'expired']).optional(),
  page: z.coerce.number().int().min(1).max(10000).default(1),
});

const ActionBody = AdminWriteBase;

function parse<S extends z.ZodType>(schema: S, v: unknown): z.output<S> {
  const r = schema.safeParse(v ?? {});
  if (!r.success) throw new AdminError(400, 'invalid_input');
  return r.data;
}

const iso = (v: unknown): string => (v instanceof Date ? v : new Date(String(v))).toISOString();
const isoOrNull = (v: unknown): string | null => (v === null || v === undefined ? null : iso(v));

function tokenHashOf(req: FastifyRequest): string {
  const token = cookieValue(req, ADMIN_COOKIE);
  if (!token) throw new AdminError(401, 'no_session');
  return sha256hex(token);
}

export function registerAdminSelfSignupRoutes(app: FastifyInstance, deps: AdminSelfSignupDeps): void {
  const { pool, config } = deps;
  const limit = { rateLimit: { max: config.ipMax, timeWindow: 60_000 } };

  app.get('/admin/v1/self-signups', { config: limit }, async (req) => {
    const th = tokenHashOf(req);
    const q = parse(ListQuery, req.query);
    const rows = await staffCall(pool, th, (c) =>
      c.query<Record<string, unknown>>(
        `SELECT id::text AS id, created_at AS "createdAt", company_name AS "companyName", ice, trade, city,
                owner_name AS "ownerName", owner_email AS "ownerEmail", owner_phone AS "ownerPhone", lang,
                expires_at AS "expiresAt", status, verified_at AS "verifiedAt",
                company_id::text AS "companyId", blocked_at AS "blockedAt",
                blocked_by_name AS "blockedByName", blocked_reason AS "blockedReason", total::int AS total
           FROM staff.self_signup_list($1, $2, $3)`,
        [th, q.status ?? null, q.page],
      ),
    );
    return {
      total: Number(rows[0]?.total ?? 0),
      rows: rows.map((r) => ({
        id: r.id,
        createdAt: iso(r.createdAt),
        companyName: r.companyName,
        ice: r.ice,
        trade: r.trade,
        city: r.city,
        ownerName: r.ownerName,
        ownerEmail: r.ownerEmail,
        ownerPhone: r.ownerPhone,
        lang: r.lang,
        expiresAt: iso(r.expiresAt),
        status: r.status,
        verifiedAt: isoOrNull(r.verifiedAt),
        companyId: r.companyId ?? null,
        blockedAt: isoOrNull(r.blockedAt),
        blockedByName: r.blockedByName ?? null,
        blockedReason: r.blockedReason ?? null,
      })),
    };
  });

  app.post<{ Params: { id: string } }>('/admin/v1/self-signups/:id/block', { config: limit }, async (req) => {
    const th = tokenHashOf(req);
    const b = parse(ActionBody, req.body);
    if (!UUID_RE.test(req.params.id)) throw new AdminError(404, 'not_found');
    const rows = await staffCall(pool, th, (c) =>
      c.query<{ r: Record<string, unknown> }>(
        'SELECT staff.self_signup_block_once($1, $2, $3, $4) AS r',
        [th, b.clientEventId, req.params.id, b.reason],
      ),
    );
    return AdminWriteAnswer.parse({ data: rows[0]?.r ?? {} });
  });

  app.post<{ Params: { id: string } }>('/admin/v1/self-signups/:id/approve', { config: limit }, async (req) => {
    const th = tokenHashOf(req);
    const b = parse(ActionBody, req.body);
    if (!UUID_RE.test(req.params.id)) throw new AdminError(404, 'not_found');
    if (!config.activationSeal) throw new AdminError(409, 'mail_unavailable');
    const minted = mintSealedToken(config.activationSeal);
    const rows = await staffCall(pool, th, (c) =>
      c.query<{ r: Record<string, unknown> }>(
        'SELECT staff.approve_signup_once($1, $2, $3, $4, $5, $6, $7) AS r',
        [th, b.clientEventId, req.params.id, b.reason, minted.hash, minted.sealed, ACTIVATION_DAYS],
      ),
    );
    return AdminWriteAnswer.parse({ data: rows[0]?.r ?? {} });
  });

  app.post<{ Params: { id: string } }>('/admin/v1/self-signups/:id/reject', { config: limit }, async (req) => {
    const th = tokenHashOf(req);
    const b = parse(ActionBody, req.body);
    if (!UUID_RE.test(req.params.id)) throw new AdminError(404, 'not_found');
    const rows = await staffCall(pool, th, (c) =>
      c.query<{ r: Record<string, unknown> }>(
        'SELECT staff.reject_signup_once($1, $2, $3, $4) AS r',
        [th, b.clientEventId, req.params.id, b.reason],
      ),
    );
    return AdminWriteAnswer.parse({ data: rows[0]?.r ?? {} });
  });
}
