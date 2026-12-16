// Admin dashboard: tenants and billing operations (migration 1492). Directory, command-palette search, renewals,
// one company overview, executive KPIs, and the one-click manual transfer activation. Metadata only (plan D5):
// an owner e-mail is always masked, an ICE is a yes / no. Amounts in centimes.
// Not yet re-exported by index.ts (see the PR): import it by path until the line `export * from './admin-tenants.js';` is added.
import { z } from 'zod';
import { PAYMENT_REFERENCE_RE, SubscriptionPeriod } from './admin.js';
import { PlanAccess, PlanState, PlanTier, SubscriptionNextOption } from './ops/plan.js';

const Day = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);
const noNul = (s: string): boolean => !s.includes('\u0000');

/** Status told to staff: suspended = locked, expired = read-only or blocked after the trial or the grace. */
export const TENANT_STATUSES = ['trial', 'active', 'expired', 'suspended'] as const;
export const TenantStatus = z.enum(TENANT_STATUSES);
/** The directory's status filter also knows « dormant »: no login for 30 days (never suspended companies). */
export const TENANT_STATUS_FILTERS = [...TENANT_STATUSES, 'dormant'] as const;
export const TENANT_SORTS = ['name', 'plan', 'status', 'paid_until', 'users', 'activity', 'created'] as const;
export const TENANT_SECTORS = ['btp', 'amenagement', 'negoce', 'fabrication'] as const;
export const TENANT_PAGE_SIZE = 50;

const Text100 = z.string().trim().max(100).refine(noNul);

/** GET /admin/v1/tenants */
export const AdminTenantsQuery = z.strictObject({
  search: Text100.optional(),
  plan: PlanTier.optional(),
  status: z.enum(TENANT_STATUS_FILTERS).optional(),
  sector: z.enum(TENANT_SECTORS).optional(),
  city: Text100.optional(),
  sort: z.enum(TENANT_SORTS).default('created'),
  dir: z.enum(['asc', 'desc']).default('desc'),
  page: z.coerce.number().int().min(1).max(10_000).default(1),
});

export const AdminTenantRow = z.strictObject({
  id: z.uuid(),
  name: z.string(),
  planState: PlanState,
  planTier: PlanTier,
  status: TenantStatus,
  access: PlanAccess,
  trialEndsOn: Day.nullable(),
  paidUntil: Day.nullable(),
  graceUntil: Day.nullable(),
  billing: z.enum(['overdue', 'due_soon']).nullable(),
  sectors: z.array(z.string()),
  city: z.string().nullable(),
  hasIce: z.boolean(),
  ownerName: z.string().nullable(),
  ownerEmailMasked: z.string().nullable(),
  activeUsers: z.number().int(),
  maxLogins: z.number().int().nullable(),
  activeLogins: z.number().int(),
  lastActivityDay: Day.nullable(),
  createdAt: z.string(),
  testCompany: z.boolean(),
  dormant: z.boolean(),
});
export const AdminTenantsAnswer = z.strictObject({ rows: z.array(AdminTenantRow), total: z.number().int() });

/** GET /admin/v1/tenants/filters */
export const AdminTenantFiltersAnswer = z.strictObject({ cities: z.array(z.string()) });

/** GET /admin/v1/tenants/search?q= : at most 8 hits for the command palette. */
export const AdminTenantSearchQuery = z.strictObject({ q: Text100.default('') });
export const AdminTenantSearchHit = z.strictObject({
  id: z.uuid(),
  name: z.string(),
  city: z.string().nullable(),
  status: TenantStatus,
  matched: z.enum(['name', 'ice', 'email', 'city']),
  ownerEmailMasked: z.string().nullable(),
});
export const AdminTenantSearchAnswer = z.strictObject({ rows: z.array(AdminTenantSearchHit) });

/** GET /admin/v1/renewals?days= (default 14): an active account whose paid-until is near or past, a trial that ends near or ended. */
export const AdminRenewalsQuery = z.strictObject({ days: z.coerce.number().int().min(1).max(90).default(14) });
export const AdminRenewalRow = z.strictObject({
  companyId: z.uuid(),
  name: z.string(),
  kind: z.enum(['paid', 'trial']),
  dueOn: Day,
  /** Negative = overdue by that many days. */
  daysLeft: z.number().int(),
  graceUntil: Day.nullable(),
  status: TenantStatus,
  planTier: PlanTier,
  city: z.string().nullable(),
  ownerName: z.string().nullable(),
  ownerEmailMasked: z.string().nullable(),
  period: z.string().nullable(),
  /** Review C: on an old monthly row (monthlyClosed) this is the quarter of its tier, and yearlyTtcCentimes the year. */
  amountTtcCentimes: z.number().int().nullable(),
  lastPaymentOn: Day.nullable(),
  monthlyClosed: z.boolean().optional(),
  yearlyTtcCentimes: z.number().int().nullable().optional(),
});
export const AdminRenewalsAnswer = z.strictObject({ rows: z.array(AdminRenewalRow), total: z.number().int() });

/** GET /admin/v1/tenants/:id/overview */
export const AdminTenantOverviewAnswer = z.strictObject({
  id: z.uuid(),
  name: z.string(),
  status: TenantStatus,
  planState: PlanState,
  access: PlanAccess,
  planTier: PlanTier,
  planLabel: z.string(),
  city: z.string().nullable(),
  hasIce: z.boolean(),
  ownerName: z.string().nullable(),
  ownerEmailMasked: z.string().nullable(),
  createdAt: z.string(),
  lastActivityDay: Day.nullable(),
  testCompany: z.boolean(),
  trialEndsOn: Day.nullable(),
  paidUntil: Day.nullable(),
  graceUntil: Day.nullable(),
  billing: z.enum(['overdue', 'due_soon']).nullable(),
  seats: z.strictObject({
    maxLogins: z.number().int().nullable(),
    activeLogins: z.number().int(),
    activeUsers: z.number().int(),
    totalUsers: z.number().int(),
    byRole: z.array(z.strictObject({ role: z.string(), owner: z.boolean(), active: z.number().int() })),
  }),
  modules: z.strictObject({
    sectors: z.array(z.string()),
    industries: z.array(z.string()),
    constructionPack: z.boolean(),
    extraAiDocs: z.number().int(),
    monthlyAiDocs: z.number().int(),
    usedAiDocs: z.number().int(),
    aiSwitchesOn: z.number().int(),
    aiSwitchesTotal: z.number().int(),
  }),
  subscription: z
    .strictObject({
      planTier: PlanTier,
      period: z.string(),
      status: z.enum(['pending', 'active']),
      paymentRef: z.string(),
      amountHtCentimes: z.number().int(),
      /** 1518: the setup fee still due on the next transfer; amountTtcCentimes includes it. */
      setupHtCentimes: z.number().int().default(0),
      amountTtcCentimes: z.number().int(),
      /** Review C of #646: an old monthly choice (it takes no payment); its next payment is one of nextOptions. */
      monthlyClosed: z.boolean().optional(),
      nextOptions: z.array(SubscriptionNextOption).nullable().optional(),
    })
    .nullable(),
  /** 1518: a first quarterly payment of this company would carry the setup fee. */
  setupDue: z.boolean().default(false),
  priceGrid: z.array(
    z.strictObject({ planTier: PlanTier, label: z.string(), quarterlyHtCentimes: z.number().int(), yearlyHtCentimes: z.number().int(), setupHtCentimes: z.number().int().default(0) }),
  ),
  vatBp: z.number().int(),
  graceDays: z.number().int(),
  payments: z.array(
    z.strictObject({
      id: z.uuid(),
      receivedOn: Day,
      reference: z.string(),
      planTier: PlanTier,
      period: z.string(),
      periodStart: Day,
      periodEnd: Day,
      ttcCentimes: z.number().int(),
      invoiceNumber: z.string(),
    }),
  ),
  planEvents: z.array(z.strictObject({ at: z.string(), fromState: z.string(), toState: z.string(), note: z.string().nullable() })),
});

/**
 * GET /admin/v1/tenants/:id/activation-ref (1519, staff.activation_ref_get): what « Activer un virement » needs beside the overview.
 * paymentRef: the reference an activation keeping the plan and the period records (null: no plan choice yet); nextPaymentRef: the
 * one an activation changing the plan or the period records (a new plan choice first). listHtCentimes / discountReason: the
 * recorded discount. A separate read so the overview keeps the shape older API versions parse (rollback-safe).
 */
export const AdminTenantActivationRefAnswer = z.strictObject({
  companyId: z.uuid(),
  planTier: PlanTier.nullable(),
  period: z.string().nullable(),
  paymentRef: z.string().nullable(),
  nextPaymentRef: z.string(),
  amountHtCentimes: z.number().int().nullable(),
  listHtCentimes: z.number().int().nullable(),
  discountReason: z.string().nullable(),
});

/** One KPI: the figure now and for the previous period. */
const Kpi = z.strictObject({ value: z.number(), previous: z.number() });
/** GET /admin/v1/executive : MRR (centimes HT per month), paying companies, trials, expiring in 14 days, weekly activity (tenths of a percent). */
export const AdminExecutiveAnswer = z.strictObject({
  asOf: Day,
  mrr: Kpi,
  paying: Kpi,
  trials: Kpi,
  expiring: Kpi,
  weeklyActive: Kpi,
});

/**
 * POST /admin/v1/tenants/:id/activate-virement (admin): plan choice + payment + renewal date in one transaction.
 * amountTtcCentimes null = the TTC amount of the plan (a typed amount must equal it); no date can be typed: the period start and
 * end are decided by the database (a correction is POST /companies/:id/paid-until, with a reason);
 * reference null = the one given to the client; note is optional (journal).
 */
export const AdminActivateVirementBody = z.strictObject({
  clientEventId: z.uuid(),
  tier: PlanTier,
  period: SubscriptionPeriod,
  receivedOn: Day,
  amountTtcCentimes: z.number().int().min(1).max(100_000_000).nullable().default(null),
  reference: z.string().trim().regex(PAYMENT_REFERENCE_RE).nullable().default(null),
  note: z.string().trim().max(300).refine(noNul).refine((s) => !/[\u0000-\u001f\u007f]/.test(s)).nullable().default(null),
});
export const AdminActivateVirementAnswer = z.strictObject({
  data: z.strictObject({
    companyId: z.uuid(),
    paymentId: z.uuid(),
    invoiceNumber: z.string(),
    planTier: PlanTier,
    period: z.string(),
    periodStart: Day,
    paidUntil: Day,
    graceUntil: Day,
    ttcCentimes: z.number().int(),
    /** 1518: the setup fee inside the amount (0 unless it is the company's first quarterly payment). */
    setupHtCentimes: z.number().int().default(0),
    reference: z.string(),
  }),
});
