// /v1/public/ops-status (migration 1481): protected read-only operational health summary for n8n workflow 16.
// REVIEW STOP: shared-key read route, server-to-server only.
//
// - ZERO TENANT DATA: returns strictly operational aggregates, heartbeats, migration version, issue-register status,
//   uptime, and server flags (yes/no). Never returns any company ID, company name, user ID, email, phone, ICE,
//   invoice, stock, payroll, or secret.
// - Fail-closed: when N8N_OPS_STATUS_KEY is unset / empty, GET /v1/public/ops-status answers 404 (route disabled).
// - When configured, requires header X-Mosaid-Key compared in constant time (SHA-256 digests + crypto.timingSafeEqual)
//   against N8N_OPS_STATUS_KEY (separate from N8N_LIFECYCLE_KEY and N8N_SITE_POSTS_KEY). Missing, empty, query-string,
//   or wrong key -> 401.
// - Rate-limited per IP (default 60/min), Cache-Control: no-store on every response, NO CORS headers (server-to-server
//   only), never reads or sets cookies/sessions.
import { createHash, timingSafeEqual } from 'node:crypto';
import type { FastifyInstance } from 'fastify';
import type { DbPool } from '../db.js';
import { inTransaction } from '../executor.js';
import { issueRegisterHealth } from '../issue-register-health.js';

export const OPS_STATUS_ROUTE = '/v1/public/ops-status';

const CRITICAL_HEARTBEATS = new Set(['backup', 'backup_check', 'health_beat']);

export type HeartbeatState = 'ok' | 'failed' | 'late' | 'unknown';

export interface OpsHeartbeat {
  job: string;
  ok: boolean | null;
  state: HeartbeatState;
  at: string | null;
  lastOkAt: string | null;
  ageSeconds: number | null;
  detail: string | null;
}

export interface OpsBackupSummary {
  ok: boolean | null;
  state: HeartbeatState;
  at: string | null;
  lastOkAt: string | null;
  ageSeconds: number | null;
  detail: string | null;
  sizeBytes: number | null;
  checksum: string | null;
  check: {
    ok: boolean | null;
    state: HeartbeatState;
    at: string | null;
    lastOkAt: string | null;
    ageSeconds: number | null;
    detail: string | null;
  };
}

export interface OpsErrorCounts {
  lifecycleFailed: number;
  lifecyclePending: number;
  inboxFailed: number;
  inboxStuck: number;
}

export interface OpsServerFlags {
  sms: 'yes' | 'no' | null;
  email: 'yes' | 'no' | null;
  ai_client: 'yes' | 'no' | null;
  inbox_reader: 'yes' | 'no' | null;
}

interface DbOpsStatusPayload {
  lastMigration: string | null;
  heartbeats: OpsHeartbeat[];
  backup: OpsBackupSummary;
  errorCounts: OpsErrorCounts;
  serverFlags: OpsServerFlags;
}

export interface OpsStatusDeps {
  pool: DbPool;
  /** N8N_OPS_STATUS_KEY. null / empty = the route answers 404. */
  opsStatusKey: string | null;
  ipMaxPerMin: number;
  issueRegisterHealthDir?: string | undefined;
  now: () => Date;
}

const digest = (s: string) => createHash('sha256').update(s, 'utf8').digest();

function keyMatches(given: unknown, want: string): boolean {
  const g = typeof given === 'string' ? given : '';
  // equal-length digests: comparison time does not depend on where strings differ
  const eq = timingSafeEqual(digest(g), digest(want));
  return g.length > 0 && eq;
}

export function registerOpsStatusRoutes(app: FastifyInstance, deps: OpsStatusDeps): void {
  // Server-to-server only: always no-store, NEVER emit CORS headers.
  app.addHook('onSend', async (_req, reply) => {
    reply.header('cache-control', 'no-store');
    reply.removeHeader('access-control-allow-origin');
    reply.removeHeader('access-control-allow-credentials');
    reply.removeHeader('access-control-allow-headers');
    reply.removeHeader('access-control-allow-methods');
  });

  app.setErrorHandler(async (err: unknown, req, reply) => {
    const status = (err as { statusCode?: number }).statusCode;
    if (status === 429) return reply.code(429).send({ code: 'rate_limited' });
    if (typeof status === 'number' && status >= 400 && status < 500) return reply.code(400).send({ code: 'invalid_input' });
    req.log.error({ errCode: (err as { code?: unknown }).code ?? 'unknown' }, 'ops_status_error');
    return reply.code(500).send({ code: 'internal' });
  });

  app.get(
    OPS_STATUS_ROUTE,
    { config: { rateLimit: { max: deps.ipMaxPerMin, timeWindow: 60_000 } } },
    async (req, reply) => {
      if (!deps.opsStatusKey) return reply.code(404).send({ code: 'not_found' });
      if (!keyMatches(req.headers['x-mosaid-key'], deps.opsStatusKey)) {
        return reply.code(401).send({ code: 'unauthorized' });
      }

      const checkedAtDate = deps.now();
      const checkedAt = checkedAtDate.toISOString();
      const uptimeSeconds = Math.floor(process.uptime());
      const issueRegister = deps.issueRegisterHealthDir
        ? { status: await issueRegisterHealth(deps.issueRegisterHealthDir, checkedAtDate) }
        : null;

      let dbData: DbOpsStatusPayload | null = null;
      try {
        const rows = await inTransaction(deps.pool, async (conn) => {
          await conn.query('SET LOCAL ROLE app_auth');
          return conn.query<{ status: DbOpsStatusPayload }>('SELECT auth.ops_status() AS status');
        });
        dbData = rows[0]?.status ?? null;
      } catch (err) {
        req.log.error({ errCode: (err as { code?: unknown }).code ?? 'unknown' }, 'ops_status_db_unreachable');
        return reply.code(503).send({
          ok: false,
          checkedAt,
          uptimeSeconds,
          migrations: null,
          issueRegister,
          backup: null,
          heartbeats: [],
          errorCounts: null,
          serverFlags: null,
        });
      }

      if (!dbData) {
        return reply.code(503).send({
          ok: false,
          checkedAt,
          uptimeSeconds,
          migrations: null,
          issueRegister,
          backup: null,
          heartbeats: [],
          errorCounts: null,
          serverFlags: null,
        });
      }

      const issueRegisterOk = issueRegister === null || issueRegister.status === 'healthy';
      const heartbeatsOk = dbData.heartbeats.every(
        (h) => !CRITICAL_HEARTBEATS.has(h.job) || (h.ok !== false && h.state !== 'failed' && h.state !== 'late'),
      );
      const ok = issueRegisterOk && heartbeatsOk;

      return reply.code(200).send({
        ok,
        checkedAt,
        uptimeSeconds,
        migrations: dbData.lastMigration ?? null,
        issueRegister,
        backup: dbData.backup,
        heartbeats: dbData.heartbeats,
        errorCounts: dbData.errorCounts,
        serverFlags: dbData.serverFlags,
      });
    },
  );
}
