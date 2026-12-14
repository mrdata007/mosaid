// Paid subscriptions (1390 / 1391, ships after the release). Routes of the admin program:
//   GET  /admin/v1/companies/:id/subscription                       lecture   dates, phase, the plan chosen, the payments
//   POST /admin/v1/companies/:id/plan-choice                        admin     { clientEventId, reason, tier, period }
//   POST /admin/v1/companies/:id/payment                            admin     « Paiement reçu » { receivedOn, amountTtcCentimes, reference }
//   POST /admin/v1/companies/:id/grace                              admin     « Prolonger la grâce » { days }
//   POST /admin/v1/companies/:id/paid-until                         admin     « Corriger la date payé jusqu'au » { paidUntil }
//   POST /admin/v1/companies/:id/payments/:paymentId/invoice        admin     the RISMA invoice of that payment, application/pdf
// Every write goes through one staff.*_once function (session, role, replay, journal: all in the database).
// The invoice is a POST so the journal-free GET walk of the canary tests never meets customer identity: it carries the
// client's legal details as they were when the payment was recorded.
import {
  ADMIN_COOKIE,
  AdminGraceBody,
  AdminPaymentBody,
  AdminPlanChoiceBody,
  AdminSetPaidUntilBody,
  AdminSubscriptionAnswer,
  AdminWriteAnswer,
  type z,
} from '@erp/contract';
import type { FastifyInstance, FastifyRequest } from 'fastify';
import { sha256hex } from '../auth/session.js';
import type { DbPool } from '../db.js';
import { cookieValue } from '../http.js';
import type { AdminConfig } from './config.js';
import { invoiceFileName, renderInvoice, type InvoiceData } from './invoice-pdf.js';
import { invoiceIdentityComplete, RISMA_DEFAULTS, sellerRecord } from './risma.js';
import { AdminError, staffCall } from './tx.js';

export interface AdminBillingDeps {
  pool: DbPool;
  config: AdminConfig;
}

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function parse<S extends z.ZodType>(schema: S, v: unknown): z.output<S> {
  const r = schema.safeParse(v ?? {});
  if (!r.success) throw new AdminError(400, 'invalid_input');
  return r.data;
}

function tokenHashOf(req: FastifyRequest): string {
  const token = cookieValue(req, ADMIN_COOKIE);
  if (!token) throw new AdminError(401, 'no_session');
  return sha256hex(token);
}

function uuidParam(v: string): string {
  if (!UUID_RE.test(v)) throw new AdminError(404, 'not_found');
  return v;
}

const num = (v: unknown): number => Number(v ?? 0);

export function registerAdminBillingRoutes(app: FastifyInstance, deps: AdminBillingDeps): void {
  const { pool, config } = deps;
  const identity = config.risma ?? { ...RISMA_DEFAULTS };
  const readLimit = { rateLimit: { max: config.ipMax, timeWindow: 60_000 } };
  const writeLimit = { rateLimit: { max: config.ipMax, timeWindow: 60_000 } };
  // An invoice carries a client's identity: the per-IP budget of login and the phone reveal.
  const invoiceLimit = { rateLimit: { max: config.loginIpMax, timeWindow: 60_000 } };

  const run = async (th: string, fn: string, args: unknown[]) => {
    const params = [th, ...args];
    const marks = params.map((_v, i) => `$${i + 1}`).join(', ');
    const rows = await staffCall(pool, th, (c) => c.query<{ r: Record<string, unknown> }>(`SELECT staff.${fn}(${marks}) AS r`, params));
    return AdminWriteAnswer.parse({ data: rows[0]?.r ?? {} });
  };

  type Req = FastifyRequest<{ Params: { id: string } }>;

  app.get<{ Params: { id: string } }>('/admin/v1/companies/:id/subscription', { config: readLimit }, async (req: Req) => {
    const th = tokenHashOf(req);
    const id = uuidParam(req.params.id);
    const rows = await staffCall(pool, th, (c) => c.query<{ r: Record<string, unknown> }>('SELECT staff.subscription_get($1, $2) AS r', [th, id]));
    const r = rows[0]?.r;
    if (!r) throw new AdminError(404, 'not_found');
    const plan = (r.subscription as Record<string, unknown> | null) ?? null;
    const payments = (r.payments as Record<string, unknown>[] | null) ?? [];
    const grid = (r.priceGrid as Record<string, unknown>[] | null) ?? [];
    return AdminSubscriptionAnswer.parse({
      companyId: r.companyId,
      planState: r.planState,
      access: r.access,
      paidUntil: r.paidUntil ?? null,
      graceUntil: r.graceUntil ?? null,
      billing: r.billing ?? null,
      phase: r.phase,
      buyerHasIce: r.buyerHasIce === true,
      testCompany: r.testCompany === true,
      priceGrid: grid.map((g) => ({ planTier: g.planTier, quarterlyHtCentimes: num(g.quarterlyHtCentimes), yearlyHtCentimes: num(g.yearlyHtCentimes), setupHtCentimes: num(g.setupHtCentimes) })),
      setupDue: r.setupDue === true,
      subscription: plan && {
        planTier: plan.planTier,
        planLabel: plan.planLabel,
        period: plan.period,
        status: plan.status,
        listHtCentimes: num(plan.listHtCentimes),
        discountReason: plan.discountReason ?? null,
        amountHtCentimes: num(plan.amountHtCentimes),
        setupHtCentimes: num(plan.setupHtCentimes),
        vatBp: num(plan.vatBp),
        vatCentimes: num(plan.vatCentimes),
        amountTtcCentimes: num(plan.amountTtcCentimes),
        paymentRef: plan.paymentRef,
        chosenAt: new Date(String(plan.chosenAt)).toISOString(),
        // review C of #646: an old monthly choice takes no payment; its next payment is one of these (quarterly, yearly)
        monthlyClosed: plan.monthlyClosed === true,
        nextOptions: Array.isArray(plan.nextOptions)
          ? (plan.nextOptions as Record<string, unknown>[]).map((o) => ({
              period: o.period,
              amountHtCentimes: num(o.amountHtCentimes),
              setupHtCentimes: num(o.setupHtCentimes),
              vatCentimes: num(o.vatCentimes),
              amountTtcCentimes: num(o.amountTtcCentimes),
            }))
          : null,
      },
      payments: payments.map((p) => ({
        id: p.id,
        receivedOn: p.receivedOn,
        reference: p.reference,
        planTier: p.planTier,
        planLabel: p.planLabel,
        period: p.period,
        periodStart: p.periodStart,
        periodEnd: p.periodEnd,
        listHtCentimes: num(p.listHtCentimes),
        discountReason: p.discountReason ?? null,
        setupHtCentimes: num(p.setupHtCentimes),
        htCentimes: num(p.htCentimes),
        vatCentimes: num(p.vatCentimes),
        ttcCentimes: num(p.ttcCentimes),
        invoiceNumber: p.invoiceNumber,
        invoiceDate: p.invoiceDate,
        recordedAt: new Date(String(p.recordedAt)).toISOString(),
      })),
      invoiceIdentityComplete: invoiceIdentityComplete(identity),
    });
  });

  app.post<{ Params: { id: string } }>('/admin/v1/companies/:id/plan-choice', { config: writeLimit }, async (req: Req) => {
    const th = tokenHashOf(req);
    const b = parse(AdminPlanChoiceBody, req.body);
    const id = uuidParam(req.params.id);
    return run(th, 'record_plan_choice_once', [b.clientEventId, id, b.tier, b.period, b.amountHtCentimes, b.discountReason, b.reason]);
  });

  app.post<{ Params: { id: string } }>('/admin/v1/companies/:id/payment', { config: writeLimit }, async (req: Req) => {
    const th = tokenHashOf(req);
    const b = parse(AdminPaymentBody, req.body);
    const id = uuidParam(req.params.id);
    // F3: no invoice (so no payment) while RISMA's RC / ICE / IF are not set; the identity is frozen on the payment
    if (!invoiceIdentityComplete(identity)) throw new AdminError(409, 'seller_identity_incomplete');
    return run(th, 'record_payment_once', [b.clientEventId, id, b.receivedOn, b.amountTtcCentimes, b.reference, JSON.stringify(sellerRecord(identity)), b.reason]);
  });

  app.post<{ Params: { id: string } }>('/admin/v1/companies/:id/grace', { config: writeLimit }, async (req: Req) => {
    const th = tokenHashOf(req);
    const b = parse(AdminGraceBody, req.body);
    const id = uuidParam(req.params.id);
    return run(th, 'extend_grace_once', [b.clientEventId, id, b.days, b.reason]);
  });

  app.post<{ Params: { id: string } }>('/admin/v1/companies/:id/paid-until', { config: writeLimit }, async (req: Req) => {
    const th = tokenHashOf(req);
    const b = parse(AdminSetPaidUntilBody, req.body);
    const id = uuidParam(req.params.id);
    return run(th, 'set_paid_until_once', [b.clientEventId, id, b.paidUntil, b.reason]);
  });

  app.post<{ Params: { id: string; paymentId: string } }>('/admin/v1/companies/:id/payments/:paymentId/invoice', { config: invoiceLimit }, async (req, reply) => {
    const th = tokenHashOf(req);
    const id = uuidParam(req.params.id);
    const paymentId = uuidParam(req.params.paymentId);
    const rows = await staffCall(pool, th, (c) =>
      c.query<{ r: Record<string, unknown> | null }>('SELECT staff.payment_invoice($1, $2, $3) AS r', [th, id, paymentId]),
    );
    const r = rows[0]?.r;
    if (!r) throw new AdminError(404, 'not_found');
    const inv: InvoiceData = {
      invoiceNumber: String(r.invoiceNumber),
      invoiceDate: String(r.invoiceDate),
      receivedOn: String(r.receivedOn),
      reference: String(r.reference),
      planLabel: String(r.planLabel),
      period: r.period as InvoiceData['period'],
      periodStart: String(r.periodStart),
      periodEnd: String(r.periodEnd),
      listHtCentimes: num(r.listHtCentimes),
      discountReason: typeof r.discountReason === 'string' ? r.discountReason : null,
      setupHtCentimes: num(r.setupHtCentimes),
      htCentimes: num(r.htCentimes),
      vatBp: num(r.vatBp),
      vatCentimes: num(r.vatCentimes),
      ttcCentimes: num(r.ttcCentimes),
      buyer: (r.buyer as Record<string, unknown> | null) ?? {},
      // frozen when the payment was recorded: never the current settings
      seller: (r.seller as Record<string, unknown> | null) ?? {},
    };
    const pdf = await renderInvoice(inv);
    return reply
      .header('content-type', 'application/pdf')
      .header('content-disposition', `attachment; filename="${invoiceFileName(inv.invoiceNumber)}"`)
      .header('cache-control', 'no-store')
      .send(pdf);
  });
}
