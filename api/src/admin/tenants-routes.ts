// Tenants and billing operations (migration 1492). Routes of the admin program:
//   GET  /admin/v1/tenants                          lecture      directory: search, filters, sort, 50 a page
//   GET  /admin/v1/tenants/filters                  lecture      the cities seen in the directory
//   GET  /admin/v1/tenants/search?q=                lecture      command palette: top 8
//   GET  /admin/v1/tenants/:id/overview             lecture      profile, seats, modules, billing timeline, price grid
//   GET  /admin/v1/tenants/:id/activation-ref       lecture      1519: references and recorded discount for the activation form
//   POST /admin/v1/tenants/:id/activate-virement    admin        plan choice + payment, one transaction
//   GET  /admin/v1/renewals?days=14                 lecture      expiring soon or overdue, oldest first
//   GET  /admin/v1/executive                        lecture      KPIs with the previous period
// Every route calls one staff.* function with the session token hash: the database checks the session and the role
// (staff._require). The activation goes through staff.activate_virement_once (replay, journal). Answers pass the contract
// schemas (strict): a column the database would add is refused, never passed on.
import { ADMIN_COOKIE, type z } from '@erp/contract';
import type { FastifyInstance, FastifyRequest } from 'fastify';
import {
  AdminActivateVirementAnswer,
  AdminActivateVirementBody,
  AdminExecutiveAnswer,
  AdminTenantActivationRefAnswer,
  AdminRenewalsAnswer,
  AdminRenewalsQuery,
  AdminTenantFiltersAnswer,
  AdminTenantOverviewAnswer,
  AdminTenantSearchAnswer,
  AdminTenantSearchQuery,
  AdminTenantsAnswer,
  AdminTenantsQuery,
} from '@erp/contract';
import { sha256hex } from '../auth/session.js';
import type { DbPool } from '../db.js';
import { cookieValue } from '../http.js';
import type { AdminConfig } from './config.js';
import { invoiceIdentityComplete, RISMA_DEFAULTS, sellerRecord } from './risma.js';
import { AdminError, staffCall } from './tx.js';

export interface AdminTenantsDeps {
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
const num = (v: unknown): number => Number(v ?? 0);
const str = (v: unknown): string | null => (v === null || v === undefined ? null : String(v));

function tokenHashOf(req: FastifyRequest): string {
  const token = cookieValue(req, ADMIN_COOKIE);
  if (!token) throw new AdminError(401, 'no_session');
  return sha256hex(token);
}

function uuidParam(v: string): string {
  if (!UUID_RE.test(v)) throw new AdminError(404, 'not_found');
  return v;
}

type Rec = Record<string, unknown>;

export function registerAdminTenantsRoutes(app: FastifyInstance, deps: AdminTenantsDeps): void {
  const { pool, config } = deps;
  const identity = config.risma ?? { ...RISMA_DEFAULTS };
  const readLimit = { rateLimit: { max: config.ipMax, timeWindow: 60_000 } };
  const writeLimit = { rateLimit: { max: config.ipMax, timeWindow: 60_000 } };

  app.get('/admin/v1/tenants', { config: readLimit }, async (req) => {
    const th = tokenHashOf(req);
    const q = parse(AdminTenantsQuery, req.query);
    const rows = await staffCall(pool, th, (c) =>
      c.query<Rec>(
        `SELECT id::text AS id, name, plan_state AS "planState", plan_tier AS "planTier", status, access,
                trial_ends_on::text AS "trialEndsOn", paid_until::text AS "paidUntil", grace_until::text AS "graceUntil", billing,
                sectors, city, has_ice AS "hasIce", owner_name AS "ownerName", owner_email_masked AS "ownerEmailMasked",
                active_users AS "activeUsers", max_logins AS "maxLogins", active_logins AS "activeLogins",
                last_activity_day::text AS "lastActivityDay", created_at AS "createdAt", test_company AS "testCompany", dormant,
                total::int AS total
           FROM staff.tenants_list($1, $2, $3, $4, $5, $6, $7, $8, $9)`,
        [th, q.search || null, q.plan ?? null, q.status ?? null, q.sector ?? null, q.city || null, q.sort, q.dir, q.page],
      ),
    );
    return AdminTenantsAnswer.parse({
      total: num(rows[0]?.total),
      rows: rows.map(({ total: _t, ...r }) => ({ ...r, createdAt: iso(r.createdAt), sectors: r.sectors ?? [] })),
    });
  });

  app.get('/admin/v1/tenants/filters', { config: readLimit }, async (req) => {
    const th = tokenHashOf(req);
    const rows = await staffCall(pool, th, (c) => c.query<{ r: Rec }>('SELECT staff.tenants_filters($1) AS r', [th]));
    return AdminTenantFiltersAnswer.parse({ cities: rows[0]?.r?.cities ?? [] });
  });

  app.get('/admin/v1/tenants/search', { config: readLimit }, async (req) => {
    const th = tokenHashOf(req);
    const q = parse(AdminTenantSearchQuery, req.query);
    const rows = await staffCall(pool, th, (c) =>
      c.query<Rec>(
        `SELECT id::text AS id, name, city, status, matched, owner_email_masked AS "ownerEmailMasked" FROM staff.tenants_search($1, $2)`,
        [th, q.q],
      ),
    );
    return AdminTenantSearchAnswer.parse({ rows });
  });

  app.get<{ Params: { id: string } }>('/admin/v1/tenants/:id/overview', { config: readLimit }, async (req) => {
    const th = tokenHashOf(req);
    const id = uuidParam(req.params.id);
    const rows = await staffCall(pool, th, (c) => c.query<{ r: Rec }>('SELECT staff.tenant_overview($1, $2) AS r', [th, id]));
    const r = rows[0]?.r;
    if (!r) throw new AdminError(404, 'not_found');
    const events = (r.planEvents as Rec[] | null) ?? [];
    return AdminTenantOverviewAnswer.parse({ ...r, createdAt: iso(r.createdAt), planEvents: events.map((e) => ({ ...e, at: iso(e.at), note: e.note ?? null })) });
  });

  // 1519: a separate read (the overview keeps the shape older API versions parse, so an image rollback stays safe)
  app.get<{ Params: { id: string } }>('/admin/v1/tenants/:id/activation-ref', { config: readLimit }, async (req) => {
    const th = tokenHashOf(req);
    const id = uuidParam(req.params.id);
    const rows = await staffCall(pool, th, (c) => c.query<{ r: Rec }>('SELECT staff.activation_ref_get($1, $2) AS r', [th, id]));
    const r = rows[0]?.r;
    if (!r) throw new AdminError(404, 'not_found');
    return AdminTenantActivationRefAnswer.parse(r);
  });

  app.get('/admin/v1/renewals', { config: readLimit }, async (req) => {
    const th = tokenHashOf(req);
    const q = parse(AdminRenewalsQuery, req.query);
    const rows = await staffCall(pool, th, (c) =>
      c.query<Rec>(
        `SELECT id::text AS "companyId", name, kind, due_on::text AS "dueOn", days_left AS "daysLeft", grace_until::text AS "graceUntil",
                status, plan_tier AS "planTier", city, owner_name AS "ownerName", owner_email_masked AS "ownerEmailMasked", period,
                amount_ttc_centimes::text AS "amountTtc", last_payment_on::text AS "lastPaymentOn", total::int AS total,
                monthly_closed AS "monthlyClosed", yearly_ttc_centimes::text AS "yearlyTtc"
           FROM staff.renewals_list($1, $2)`,
        [th, q.days],
      ),
    );
    return AdminRenewalsAnswer.parse({
      total: num(rows[0]?.total),
      rows: rows.map(({ total: _t, amountTtc, yearlyTtc, ...r }) => ({
        ...r,
        amountTtcCentimes: amountTtc === null || amountTtc === undefined ? null : num(amountTtc),
        // review C of #646: an old monthly row states the quarter (amountTtcCentimes) and the year of its tier
        monthlyClosed: r.monthlyClosed === true,
        yearlyTtcCentimes: yearlyTtc === null || yearlyTtc === undefined ? null : num(yearlyTtc),
      })),
    });
  });

  app.get('/admin/v1/executive', { config: readLimit }, async (req) => {
    const th = tokenHashOf(req);
    const rows = await staffCall(pool, th, (c) => c.query<{ r: Rec }>('SELECT staff.executive_kpis($1) AS r', [th]));
    const r = rows[0]?.r ?? {};
    const kpi = (v: unknown, p: unknown) => ({ value: num(v), previous: num(p) });
    return AdminExecutiveAnswer.parse({
      asOf: str(r.asOf),
      mrr: kpi(r.mrrCentimes, r.mrrPrevCentimes),
      paying: kpi(r.payingCompanies, r.payingCompaniesPrev),
      trials: kpi(r.activeTrials, r.activeTrialsPrev),
      expiring: kpi(r.expiring14, r.expiring14Prev),
      weeklyActive: kpi(r.weeklyActiveTenths, r.weeklyActivePrevTenths),
    });
  });

  app.post<{ Params: { id: string } }>('/admin/v1/tenants/:id/activate-virement', { config: writeLimit }, async (req) => {
    const th = tokenHashOf(req);
    const b = parse(AdminActivateVirementBody, req.body);
    const id = uuidParam(req.params.id);
    // no invoice (so no payment) while RISMA's RC / ICE / IF are not set (same rule as the payment route)
    if (!invoiceIdentityComplete(identity)) throw new AdminError(409, 'seller_identity_incomplete');
    const rows = await staffCall(pool, th, (c) =>
      c.query<{ r: Rec }>('SELECT staff.activate_virement_once($1, $2, $3, $4, $5, $6, $7, $8, $9, $10) AS r', [
        th,
        b.clientEventId,
        id,
        b.tier,
        b.period,
        b.receivedOn,
        b.amountTtcCentimes,
        b.reference,
        JSON.stringify(sellerRecord(identity)),
        b.note,
      ]),
    );
    const r = rows[0]?.r ?? {};
    return AdminActivateVirementAnswer.parse({
      data: {
        companyId: r.companyId,
        paymentId: r.paymentId,
        invoiceNumber: r.invoiceNumber,
        planTier: r.planTier,
        period: r.period,
        periodStart: r.periodStart,
        paidUntil: r.paidUntil,
        graceUntil: r.graceUntil,
        ttcCentimes: num(r.ttcCentimes),
        setupHtCentimes: num(r.setupHtCentimes),
        reference: r.reference,
      },
    });
  });
}
