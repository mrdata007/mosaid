// Demo requests (plan §5, slice A6, migration 0208): the "Parlez à notre équipe" requests from the public site.
//   GET  /admin/v1/demo-requests?status=&since=&page=   lecture        one page + counts per status
//   POST /admin/v1/demo-requests/:id/status              exploitation   { clientEventId, reason, status }
//   POST /admin/v1/demo-requests/export                  admin          { clientEventId, reason, since } -> text/csv
//   GET  /admin/v1/demo-requests/:id/review              admin          blocks / warnings for the convert screen (1360)
// Personal data of prospects (law 09-08). The export answers a CSV attachment (no-store, the CLI's format:
// admin/core/csv.ts, formula-injection guard included); the journal row holds the count only (0208). D1-bis:
// no step-up; the role is checked by the database (staff._require) and a refusal is recorded (staffCall).
import {
  ADMIN_COOKIE,
  AdminDemoAnswer,
  AdminDemoExportBody,
  AdminDemoQuery,
  AdminDemoReviewAnswer,
  AdminDemoStatusBody,
  demoComplete,
  AdminWriteAnswer,
  type z,
} from '@erp/contract';
import type { FastifyInstance, FastifyRequest } from 'fastify';
import { sha256hex } from '../auth/session.js';
import type { DbPool } from '../db.js';
import { cookieValue } from '../http.js';
import type { AdminConfig } from './config.js';
import { toCsv, type DemoRow } from './core/csv.js';
import { AdminError, staffCall } from './tx.js';

export interface AdminDemoDeps {
  pool: DbPool;
  config: AdminConfig;
  /** Clock for the file name. Default: the system clock. */
  now?: () => Date;
}

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function parse<S extends z.ZodType>(schema: S, v: unknown): z.output<S> {
  const r = schema.safeParse(v ?? {});
  if (!r.success) throw new AdminError(400, 'invalid_input');
  return r.data;
}

const iso = (v: unknown): string => (v instanceof Date ? v.toISOString() : new Date(String(v)).toISOString());
const isoOrNull = (v: unknown): string | null => (v === null || v === undefined ? null : iso(v));
const num = (v: unknown): number => Number(v ?? 0);

function tokenHashOf(req: FastifyRequest): string {
  const token = cookieValue(req, ADMIN_COOKIE);
  if (!token) throw new AdminError(401, 'no_session');
  return sha256hex(token);
}

/** 'demandes-demo-2026-11-20.csv' (Casablanca day). */
export function exportFileName(now: Date): string {
  const day = new Intl.DateTimeFormat('en-CA', { timeZone: 'Africa/Casablanca', year: 'numeric', month: '2-digit', day: '2-digit' }).format(now);
  return `demandes-demo-${day}.csv`;
}

export function registerAdminDemoRoutes(app: FastifyInstance, deps: AdminDemoDeps): void {
  const { pool, config } = deps;
  const now = deps.now ?? (() => new Date());
  const readLimit = { rateLimit: { max: config.ipMax, timeWindow: 60_000 } };
  const writeLimit = { rateLimit: { max: config.ipMax, timeWindow: 60_000 } };
  // An export carries every prospect: the same per-IP budget as login and the phone reveal.
  const exportLimit = { rateLimit: { max: config.loginIpMax, timeWindow: 60_000 } };

  app.get('/admin/v1/demo-requests', { config: readLimit }, async (req) => {
    const th = tokenHashOf(req);
    const q = parse(AdminDemoQuery, req.query);
    const [rows, counts] = await staffCall(pool, th, async (c) => {
      const list = await c.query<Record<string, unknown>>(
        `SELECT id::text AS id, created_at AS "createdAt", first_name AS "firstName", last_name AS "lastName", email,
                company_size AS "companySize", company_name AS "companyName", ice, job_role AS "jobRole", heard_from AS "heardFrom",
                status, status_at AS "statusAt", status_by_name AS "statusByName", status_note AS "statusNote",
                company_id::text AS "companyId", total::int AS total,
                city, trade, charges_vat AS "chargesVat", phone, lang, start_mode AS "startMode", import_from AS "importFrom",
                setup_self AS "setupSelf", setup_name AS "setupName", setup_phone AS "setupPhone", requester_is_owner AS "requesterIsOwner"
           FROM staff.demo_list($1, $2, $3, $4)`,
        [th, q.status ?? null, q.since ?? null, q.page],
      );
      const n = await c.query<{ d: Record<string, unknown> | null }>('SELECT staff.demo_counts($1) AS d', [th]);
      return [list, n[0]?.d ?? {}] as const;
    });
    return AdminDemoAnswer.parse({
      total: num(rows[0]?.total),
      counts: { new: num(counts.new), contacted: num(counts.contacted), converted: num(counts.converted), rejected: num(counts.rejected) },
      rows: rows.map((r) => {
        const file = {
          phone: (r.phone as string | null) ?? null,
          setupSelf: (r.setupSelf as boolean | null) ?? null,
          setupName: (r.setupName as string | null) ?? null,
          setupPhone: (r.setupPhone as string | null) ?? null,
          requesterIsOwner: (r.requesterIsOwner as boolean | null) ?? null,
        };
        return {
        id: r.id,
        createdAt: iso(r.createdAt),
        firstName: r.firstName,
        lastName: r.lastName,
        email: r.email,
        companySize: r.companySize,
        companyName: r.companyName,
        ice: r.ice,
        jobRole: r.jobRole ?? null,
        heardFrom: r.heardFrom ?? null,
        status: r.status,
        statusAt: isoOrNull(r.statusAt),
        statusByName: r.statusByName ?? null,
        statusNote: r.statusNote ?? null,
        companyId: r.companyId ?? null,
        city: r.city ?? null,
        trade: r.trade ?? null,
        chargesVat: r.chargesVat ?? null,
        lang: r.lang ?? null,
        startMode: r.startMode ?? null,
        importFrom: r.importFrom ?? null,
        ...file,
        complete: demoComplete(file),
        };
      }),
    });
  });

  app.post<{ Params: { id: string } }>('/admin/v1/demo-requests/:id/status', { config: writeLimit }, async (req) => {
    const th = tokenHashOf(req);
    const b = parse(AdminDemoStatusBody, req.body);
    if (!UUID_RE.test(req.params.id)) throw new AdminError(404, 'not_found');
    const rows = await staffCall(pool, th, (c) =>
      c.query<{ r: Record<string, unknown> }>('SELECT staff.demo_set_status_once($1, $2, $3, $4, $5) AS r', [th, b.clientEventId, req.params.id, b.status, b.reason]),
    );
    return AdminWriteAnswer.parse({ data: rows[0]?.r ?? {} });
  });

  app.get<{ Params: { id: string } }>('/admin/v1/demo-requests/:id/review', { config: readLimit }, async (req) => {
    const th = tokenHashOf(req);
    if (!UUID_RE.test(req.params.id)) throw new AdminError(404, 'not_found');
    const rows = await staffCall(pool, th, (c) => c.query<{ r: Record<string, unknown> }>('SELECT staff.demo_review($1, $2) AS r', [th, req.params.id]));
    const r = rows[0]?.r ?? {};
    const list = (v: unknown): Record<string, unknown>[] => (Array.isArray(v) ? (v as Record<string, unknown>[]) : []);
    return AdminDemoReviewAnswer.parse({
      phoneTaken: r.phoneTaken ?? null,
      setupPhoneTaken: r.setupPhoneTaken ?? null,
      iceConverted: list(r.iceConverted).map((x) => ({ ...x, convertedAt: isoOrNull(x.convertedAt) })),
      emailOnAccount: r.emailOnAccount === true,
      siblings: list(r.siblings).map((x) => ({ ...x, createdAt: iso(x.createdAt) })),
    });
  });

  app.post('/admin/v1/demo-requests/export', { config: exportLimit }, async (req, reply) => {
    const th = tokenHashOf(req);
    const b = parse(AdminDemoExportBody, req.body);
    const rows = await staffCall(pool, th, (c) =>
      c.query<DemoRow>(
        `SELECT created_at, first_name, last_name, email, company_size, company_name, ice, job_role, heard_from
           FROM staff.demo_export_once($1, $2, $3, $4)`,
        [th, b.clientEventId, b.since, b.reason],
      ),
    );
    return reply
      .header('content-type', 'text/csv; charset=utf-8')
      .header('content-disposition', `attachment; filename="${exportFileName(now())}"`)
      .header('cache-control', 'no-store')
      .send(toCsv(rows));
  });
}
