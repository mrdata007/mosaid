// Support & diagnostics reads (migration 1493): company activity radar, searchable journal, infrastructure pulse.
// Same trust boundary as read-routes.ts: one staff.* function per route with the session token hash; the database
// checks the session and the role (staff._require, 'lecture' for all four) and returns counts, dates and fixed
// metadata only. Answers go through strict schemas: a column the database would add is refused, never passed on.
import { ADMIN_COOKIE, type z } from '@erp/contract';
// TODO(contract-index): import from '@erp/contract' once contract/src/index.ts re-exports admin-diagnostics.
import {
  AdminAuditFacetsAnswer,
  AdminAuditSearchAnswer,
  AdminAuditSearchQuery,
  AdminInfraAnswer,
  AdminRadarAnswer,
  AdminRadarQuery,
} from '../../../contract/src/admin-diagnostics.js';
import type { FastifyInstance, FastifyRequest } from 'fastify';
import { sha256hex } from '../auth/session.js';
import type { DbPool } from '../db.js';
import { cookieValue } from '../http.js';
import type { AdminConfig } from './config.js';
import { AdminError, staffCall } from './tx.js';

export interface AdminDiagnosticsDeps {
  pool: DbPool;
  config: AdminConfig;
}

function parse<S extends z.ZodType>(schema: S, v: unknown): z.output<S> {
  const r = schema.safeParse(v ?? {});
  if (!r.success) throw new AdminError(400, 'invalid_input');
  return r.data;
}

const iso = (v: unknown): string => (v instanceof Date ? v.toISOString() : new Date(String(v)).toISOString());
const isoOrNull = (v: unknown): string | null => (v === null || v === undefined ? null : iso(v));
const num = (v: unknown): number => Number(v ?? 0);
const intOrNull = (v: unknown): number | null => (v === null || v === undefined ? null : Number(v));

function tokenHashOf(req: FastifyRequest): string {
  const token = cookieValue(req, ADMIN_COOKIE);
  if (!token) throw new AdminError(401, 'no_session');
  return sha256hex(token);
}

type Json = Record<string, unknown>;
const beatOf = (b: Json | null | undefined) =>
  b ? { state: b.state, at: isoOrNull(b.at), lastOkAt: isoOrNull(b.lastOkAt), ageSeconds: intOrNull(b.ageSeconds) } : null;

export function registerAdminDiagnosticsRoutes(app: FastifyInstance, deps: AdminDiagnosticsDeps): void {
  const { pool, config } = deps;
  const readLimit = { rateLimit: { max: config.ipMax, timeWindow: 60_000 } };

  // The activity radar: one SQL function aggregates every company (counts and dates only), paged and sortable.
  app.get('/admin/v1/diagnostics/companies', { config: readLimit }, async (req) => {
    const th = tokenHashOf(req);
    const q = parse(AdminRadarQuery, req.query);
    const rows = await staffCall(pool, th, (c) =>
      c.query<Json>(
        `SELECT id::text AS id, name, status, created_at, last_login_at, invoices_7d, quotes_7d, stock_7d, score, flag,
                total::int AS total, n_all::int AS n_all, n_active::int AS n_active, n_at_risk::int AS n_at_risk,
                n_dormant::int AS n_dormant, window_days
           FROM staff.company_radar($1, $2, $3, $4, $5, $6)`,
        [th, q.search || null, q.tab, q.sort, q.dir, q.page],
      ),
    );
    const first = rows[0];
    // An empty page past the end still has to answer the tab counts: ask again for page 1 of the set.
    let counts = first;
    if (!counts && q.page > 1) {
      counts = (
        await staffCall(pool, th, (c) =>
          c.query<Json>('SELECT n_all::int AS n_all, n_active::int AS n_active, n_at_risk::int AS n_at_risk, n_dormant::int AS n_dormant, window_days FROM staff.company_radar($1, $2, $3, $4, $5, 1)', [
            th,
            q.search || null,
            'all',
            q.sort,
            q.dir,
          ]),
        )
      )[0];
    }
    return AdminRadarAnswer.parse({
      total: num(first?.total),
      windowDays: counts ? num(counts.window_days) : 7,
      counts: { all: num(counts?.n_all), active: num(counts?.n_active), atRisk: num(counts?.n_at_risk), dormant: num(counts?.n_dormant) },
      rows: rows.map((r) => ({
        id: r.id,
        name: r.name,
        status: r.status,
        createdAt: iso(r.created_at),
        lastLoginAt: isoOrNull(r.last_login_at),
        invoices7d: num(r.invoices_7d),
        quotes7d: num(r.quotes_7d),
        stock7d: num(r.stock_7d),
        score: num(r.score),
        flag: r.flag,
      })),
    });
  });

  // The searchable journal (the old GET /admin/v1/audit stays as it is).
  app.get('/admin/v1/diagnostics/audit', { config: readLimit }, async (req) => {
    const th = tokenHashOf(req);
    const { page, ...filters } = parse(AdminAuditSearchQuery, req.query);
    const rows = await staffCall(pool, th, (c) =>
      c.query<Json>(
        `SELECT id::text AS id, at, actor, staff_id::text AS staff_id, staff_email, action, company_id::text AS company_id, company_name,
                target, reason, before, after, ip, result, total::int AS total
           FROM staff.audit_search($1, $2, $3)`,
        [th, filters, page],
      ),
    );
    return AdminAuditSearchAnswer.parse({
      total: num(rows[0]?.total),
      rows: rows.map((r) => ({
        id: r.id,
        at: iso(r.at),
        actor: r.actor,
        staffId: r.staff_id ?? null,
        staffEmail: r.staff_email ?? null,
        action: r.action,
        companyId: r.company_id ?? null,
        companyName: r.company_name ?? null,
        target: r.target ?? null,
        reason: r.reason,
        before: r.before ?? null,
        after: r.after ?? null,
        ip: r.ip ?? null,
        result: r.result,
      })),
    });
  });

  app.get('/admin/v1/diagnostics/audit/facets', { config: readLimit }, async (req) => {
    const th = tokenHashOf(req);
    const rows = await staffCall(pool, th, (c) => c.query<{ r: Json }>('SELECT staff.audit_facets($1) AS r', [th]));
    return AdminAuditFacetsAnswer.parse(rows[0]?.r ?? { actions: [], staff: [], companies: [] });
  });

  // Infrastructure pulse: database, nightly backup (from its heartbeat, staff.ops_heartbeats 'backup' / 'backup_check',
  // written by deploy/mosaid.sh beat) and the background jobs.
  app.get('/admin/v1/diagnostics/infra', { config: readLimit }, async (req) => {
    const th = tokenHashOf(req);
    const rows = await staffCall(pool, th, (c) => c.query<{ r: Json }>('SELECT staff.infra_pulse($1) AS r', [th]));
    const r = rows[0]?.r;
    if (!r) throw new AdminError(404, 'not_found');
    const b = r.backup as Json | null;
    const jobs = (r.jobs as Json[] | null) ?? [];
    return AdminInfraAnswer.parse({
      serverTime: iso(r.serverTime),
      lastMigration: r.lastMigration ?? null,
      databaseBytes: num(r.databaseBytes),
      backup: b
        ? { ...beatOf(b), state: b.state, sizeBytes: intOrNull(b.sizeBytes), checksum: b.checksum ?? null }
        : null,
      backupCheck: beatOf(r.backupCheck as Json | null),
      jobs: jobs.map((j) => ({ job: j.job, state: j.state, at: isoOrNull(j.at), ok: j.ok ?? null, detail: j.detail ?? null, lastOkAt: isoOrNull(j.lastOkAt) })),
    });
  });
}
