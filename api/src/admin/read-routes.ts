// Companies (read), phone reveal and system health (plan §5, slice A4, migration 0206).
// Every route calls one staff.* function with the session token hash; the database checks the
// session and the role (staff._require) and returns fixed metadata columns only (D5).
// Answers go through the contract schemas (strict): a column the database would add is refused,
// never passed on.
import {
  ADMIN_COOKIE,
  AdminCompaniesAnswer,
  AdminCompaniesQuery,
  AdminCompanyAnswer,
  AdminHealthAnswer,
  AdminPaymentAccountAnswer,
  AdminRevealPhoneAnswer,
  AdminRevealPhoneBody,
  type z,
} from '@erp/contract';
import type { FastifyInstance, FastifyRequest } from 'fastify';
import { sha256hex } from '../auth/session.js';
import type { DbPool } from '../db.js';
import { cookieValue } from '../http.js';
import type { AdminConfig } from './config.js';
import { AdminError, staffCall } from './tx.js';

export interface AdminReadDeps {
  pool: DbPool;
  config: AdminConfig;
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

function companyId(req: FastifyRequest<{ Params: { id: string } }>): string {
  if (!UUID_RE.test(req.params.id)) throw new AdminError(404, 'not_found');
  return req.params.id;
}

/** The fields shared by the list row and the company page (jsonb or row, already camelCase). */
function companyCore(c: Record<string, unknown>) {
  return {
    id: c.id,
    name: c.name,
    planState: c.planState,
    access: c.access,
    status: c.status,
    trialEndsOn: c.trialEndsOn ?? null,
    sectors: c.sectors ?? [],
    constructionPack: c.constructionPack,
    createdAt: iso(c.createdAt),
    activeUsers: num(c.activeUsers),
    lastActivityDay: c.lastActivityDay ?? null,
    bytesUsed: num(c.bytesUsed),
    quotaBytes: num(c.quotaBytes),
    // plans
    planTier: c.planTier,
    maxLogins: c.maxLogins === null ? null : num(c.maxLogins),
    activeLogins: num(c.activeLogins),
    monthlyAiDocs: num(c.monthlyAiDocs),
    extraAiDocs: num(c.extraAiDocs),
    usedAiDocs: num(c.usedAiDocs),
    // 1390: paid subscription dates and billing flag
    paidUntil: c.paidUntil ?? null,
    graceUntil: c.graceUntil ?? null,
    billing: c.billing ?? null,
  };
}

export function registerAdminReadRoutes(app: FastifyInstance, deps: AdminReadDeps): void {
  const { pool, config } = deps;
  const readLimit = { rateLimit: { max: config.ipMax, timeWindow: 60_000 } };
  // A reveal shows a person's phone: same per-IP budget as login (plus admin role and a reason).
  const writeLimit = { rateLimit: { max: config.loginIpMax, timeWindow: 60_000 } };

  app.get('/admin/v1/companies', { config: readLimit }, async (req) => {
    const th = tokenHashOf(req);
    const q = parse(AdminCompaniesQuery, req.query);
    const rows = await staffCall(pool, th, (c) =>
      c.query<Record<string, unknown>>(
        `SELECT id::text AS id, name, plan_state AS "planState", access, status, trial_ends_on::text AS "trialEndsOn",
                sectors, construction_pack AS "constructionPack", created_at AS "createdAt", active_users AS "activeUsers",
                last_activity_day::text AS "lastActivityDay", bytes_used::text AS "bytesUsed", quota_bytes::text AS "quotaBytes",
                plan_tier AS "planTier", max_logins AS "maxLogins", active_logins AS "activeLogins",
                monthly_ai_docs AS "monthlyAiDocs", extra_ai_docs AS "extraAiDocs", used_ai_docs AS "usedAiDocs",
                paid_until::text AS "paidUntil", grace_until::text AS "graceUntil", billing,
                total::int AS total
           FROM staff.companies_list($1, $2, $3, $4)`,
        [th, q.search ?? null, q.status ?? null, q.page],
      ),
    );
    return AdminCompaniesAnswer.parse({ total: num(rows[0]?.total), rows: rows.map(companyCore) });
  });

  app.get<{ Params: { id: string } }>('/admin/v1/companies/:id', { config: readLimit }, async (req) => {
    const th = tokenHashOf(req);
    const id = companyId(req);
    const rows = await staffCall(pool, th, (c) => c.query<{ r: Record<string, unknown> }>('SELECT staff.company_get($1, $2) AS r', [th, id]));
    const r = rows[0]?.r;
    if (!r) throw new AdminError(404, 'not_found');
    const events = (r.planEvents as Record<string, unknown>[] | null) ?? [];
    const switches = (r.aiSwitches as Record<string, unknown>[] | null) ?? [];
    const budget = (r.aiBudget as Record<string, unknown> | null) ?? {};
    return AdminCompanyAnswer.parse({
      ...companyCore(r),
      planEvents: events.map((e) => ({
        at: iso(e.at),
        fromState: e.fromState,
        toState: e.toState,
        trialEndsOn: e.trialEndsOn ?? null,
        note: e.note ?? null,
      })),
      industries: r.industries ?? [],
      people: r.people ?? [],
      aiSwitches: switches.map((s) => ({
        docType: s.docType,
        sector: s.sector ?? null,
        enabled: s.enabled,
        model: s.model ?? null,
        packVersion: s.packVersion ?? null,
        setAt: isoOrNull(s.setAt),
      })),
      aiBudget: { limitMicroUsd: num(budget.limitMicroUsd), monthSpentMicroUsd: num(budget.monthSpentMicroUsd) },
    });
  });

  app.post<{ Params: { id: string } }>('/admin/v1/companies/:id/reveal-phone', { config: writeLimit }, async (req) => {
    const th = tokenHashOf(req);
    const b = parse(AdminRevealPhoneBody, req.body);
    const id = companyId(req);
    const rows = await staffCall(pool, th, (c) =>
      c.query<{ r: Record<string, unknown> }>('SELECT staff.reveal_phone_once($1, $2, $3, $4, $5) AS r', [th, b.clientEventId, id, b.userId, b.reason]),
    );
    const r = rows[0]?.r ?? {};
    return AdminRevealPhoneAnswer.parse({ companyId: r.companyId, userId: r.userId, phone: r.phone ?? null });
  });

  // Mosaid's payment account: holder, bank and the last 4 digits of the RIB (admin only, checked in the database).
  app.get('/admin/v1/payment-account', { config: readLimit }, async (req) => {
    const th = tokenHashOf(req);
    const rows = await staffCall(pool, th, (c) => c.query<{ r: Record<string, unknown> | null }>('SELECT staff.payment_account($1) AS r', [th]));
    const r = rows[0]?.r ?? {};
    return AdminPaymentAccountAnswer.parse({ last4: r.last4 ?? null, holder: r.holder ?? '', bank: r.bank ?? null });
  });

  app.get('/admin/v1/health', { config: readLimit }, async (req) => {
    const th = tokenHashOf(req);
    // staff.health (0206) + the demo requests still 'new' (0208 staff.demo_counts), one transaction
    const rows = await staffCall(pool, th, (c) =>
      c.query<{ r: Record<string, unknown>; d: Record<string, unknown> | null }>('SELECT staff.health($1) AS r, staff.demo_counts($1) AS d', [th]),
    );
    const r = rows[0]?.r ?? {};
    const demo = rows[0]?.d ?? {};
    const flags = (r.flags as Record<string, unknown> | null) ?? {};
    const jobs = (r.jobs as Record<string, unknown>[] | null) ?? [];
    const inbox = (r.inbox as Record<string, unknown> | null) ?? {};
    const runs = (r.noticeRuns as Record<string, unknown>[] | null) ?? [];
    return AdminHealthAnswer.parse({
      serverTime: iso(r.serverTime),
      lastMigration: r.lastMigration ?? null,
      databaseBytes: num(r.databaseBytes),
      flags: { sms: flags.sms ?? null, email: flags.email ?? null, aiClient: flags.ai_client ?? null, inboxReader: flags.inbox_reader ?? null },
      flagsAt: isoOrNull(r.flagsAt),
      jobs: jobs.map((j) => ({
        job: j.job,
        state: j.state,
        at: isoOrNull(j.at),
        ok: j.ok ?? null,
        detail: j.detail ?? null,
        lastOkAt: isoOrNull(j.lastOkAt),
      })),
      inbox: { failed: num(inbox.failed), stuckReading: num(inbox.stuckReading) },
      demoRequestsNew: num(demo.new),
      noticeRuns: runs.map((n) => ({
        startedAt: iso(n.startedAt),
        endedAt: isoOrNull(n.endedAt),
        requests: num(n.requests),
        newNotices: num(n.newNotices),
        knownNotices: num(n.knownNotices),
        unreadable: num(n.unreadable),
        stoppedReason: n.stoppedReason ?? null,
      })),
    });
  });
}
