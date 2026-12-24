// Admin dashboard (Mosaid staff back office, plan docs/superpowers/plans/2026-11-20-admin-dashboard.md).
// Bodies and answers of the admin program's routes (/admin/v1/*, its own host and process). The
// customer API never imports these routes. The session lives in an httpOnly cookie
// (ADMIN_COOKIE); no body ever carries a token or a password hash. Login = e-mail + password only
// (plan D1-bis, Ali 2026-11-20): no authenticator code, no step-up; every write takes a reason.
import { z } from 'zod';
import { normalizeDigits } from './imports/values.js';
import { TEMP_PASSWORD_DAYS } from './ops/auth.js';
import { CompanyIndustry } from './ops/company-industry.js';
import { PlanAccess, PlanState, PlanTier, SubscriptionNextOption } from './ops/plan.js';
import { Rib } from './rib.js';

/** Header every /admin/v1/* request sends (lower case, as Node sees it), value '1'. */
export const ADMIN_HEADER = 'x-mosaid-admin';

/** The staff session cookie: host-only, Secure, HttpOnly, SameSite=Strict. */
export const ADMIN_COOKIE = '__Host-mo_adm';

/** Staff session: 7 days at most (cookie lifetime), 12 hours idle (both checked by the database). */
export const ADMIN_SESSION_SECONDS = 7 * 24 * 60 * 60;

/** A new password: 12-128 characters after NFKC (D1-bis; the admin program checks it). */
export const STAFF_PASSWORD_MIN = 12;
export const STAFF_PASSWORD_MAX = 128;

export const STAFF_ROLES = ['lecture', 'exploitation', 'admin'] as const;
export const StaffRole = z.enum(STAFF_ROLES);

/** Codes the admin program answers besides the generic ones (invalid_input, not_found, ...). */
export const ADMIN_CODES = [
  'already_activated',
  'already_converted',
  // 1391 / 1392 (paid subscriptions)
  'amount_mismatch',
  'bad_credentials',
  'bad_origin',
  'busy',
  'company_locked',
  'duplicate_payment',
  'forbidden_ip',
  'forbidden_role',
  'invalid_event',
  'invalid_input',
  'invalid_phone',
  'internal',
  // 1380: the activation link needs the program's Brevo settings
  'mail_unavailable',
  'no_plan_choice',
  'no_session',
  'not_found',
  'other_company',
  // 1380: the link would open a seat that is not the requester's (the request says gérant yes / no the other way)
  'owner_link_refused',
  'password_change_required',
  'phone_missing',
  'phone_taken',
  'rate_limited',
  // 1360: an ICE already converted / an e-mail already on an account, and the reason does not say so
  'reason_must_mention',
  'resend_limit',
  'same_phone',
  // 1392: no invoice while RISMA's RC / ICE / IF are not set; no payment on a test company
  'seller_identity_incomplete',
  'test_company',
  // 1393: « Corriger la date payé jusqu'au » on a company that has no payment yet
  'no_payment_yet',
  // 1518 review B: the old monthly formula never gets a new period
  'monthly_closed',
  'too_large',
  // 1480: a sign-up already decided; its ICE, e-mail or phone is already on an account
  'invalid_state',
  'already_exists',
  // 1612: WhatsApp takes an answer only within 24 h of the contact's last message
  'window_closed',
] as const;
export type AdminCode = (typeof ADMIN_CODES)[number];

/** Lower-case, trimmed; a simple shape (the database checks the same). */
export const StaffEmail = z
  .string()
  .trim()
  .toLowerCase()
  .max(254)
  .regex(/^[a-z0-9._%+-]+@[a-z0-9-]+(\.[a-z0-9-]+)+$/);
// Any typed password is compared (the 12-128 rule applies to a new one, after NFKC, in the program).
const TypedPassword = z.string().min(1).max(512);
/** A NUL byte (U+0000) is refused in every free text: Postgres cannot store it (22021). */
export const noNul = (s: string): boolean => !s.includes('\u0000');

/**
 * Characters removed from both ends of a reason: whitespace (tabs, new lines, no-break and wide
 * spaces...) AND invisible marks (zero-width space / joiners, word joiner, BOM, Mongolian vowel
 * separator). The database strips the same set (staff._clean_reason, 0205), so both agree.
 */
export const REASON_EDGE_CLASS =
  '\t\n\u000b\f\r \u0085\u00a0\u1680\u180e\u2000-\u200d\u2028\u2029\u202f\u205f\u2060\u3000\ufeff';
const REASON_EDGE_RE = new RegExp(`^[${REASON_EDGE_CLASS}]+|[${REASON_EDGE_CLASS}]+$`, 'gu');
export const REASON_MIN = 10;
export const REASON_MAX = 500;
/** The reason as stored: edges cleaned. */
export const cleanReason = (s: string): string => s.replace(REASON_EDGE_RE, '');
/** Characters (code points, as Postgres length() counts them). */
export const reasonLength = (s: string): number => [...cleanReason(s)].length;

/** White space and invisible marks anywhere in a text (the database's staff._visible_length set, 0205). */
const INVISIBLE_RE = new RegExp('[\u0009-\u000D\u0020\u0085\u00A0\u00AD\u034F\u061C\u115F\u1160\u1680\u17B4\u17B5\u180B-\u180F\u2000-\u200F\u2028-\u202F\u205F-\u206F\u3000\u3164\uFE00-\uFE0F\uFEFF\uFFA0]', 'gu');
const BIDI_RE = new RegExp('[\u061C\u200E\u200F\u202A-\u202E\u2066-\u2069]', 'u');
/** Visible characters (QA STOP 5 N5-1): a reason needs 10, a name at least one. */
export const visibleLength = (s: string): number => [...s.replace(INVISIBLE_RE, '')].length;
/** A name: one visible character at least, no direction mark or override (the database's staff._name_ok). */
export const nameOk = (s: string): boolean => visibleLength(s) > 0 && !BIDI_RE.test(s);

const Reason = z
  .string()
  .max(4 * REASON_MAX)
  .refine(noNul)
  .transform(cleanReason)
  .refine((s) => {
    const n = [...s].length;
    return n >= REASON_MIN && n <= REASON_MAX && visibleLength(s) >= REASON_MIN;
  });

/** POST /admin/v1/login — e-mail + password; any failure answers bad_credentials. */
export const AdminLoginBody = z.strictObject({ email: StaffEmail, password: TypedPassword });
export const AdminLoginAnswer = z.strictObject({ mustChangePassword: z.boolean(), expiresInSeconds: z.number().int() });

/** POST /admin/v1/password — the current password and a new one (forced after a temporary password). */
export const AdminPasswordBody = z.strictObject({ current: TypedPassword, next: TypedPassword });

/** GET /admin/v1/session */
export const AdminSessionAnswer = z.strictObject({
  staffId: z.uuid(),
  email: z.string(),
  displayName: z.string(),
  role: StaffRole,
  mustChangePassword: z.boolean(),
  expiresAt: z.string(),
  /** The program can make access sheets (PIN_PEPPER set, slice A8); the buttons show for admin only. */
  onboarding: z.boolean(),
  /** 1380: the program can send the activation link (the Brevo settings are there): the "Envoyer le lien" choice shows then. */
  activationMail: z.boolean().optional(),
});

/** GET /admin/v1/audit?action=&staffId=&companyId=&since=&until=&page= */
export const AdminAuditQuery = z.strictObject({
  action: z.string().regex(/^[a-z_]+(\.[a-z_]+)*$/).max(60).optional(),
  staffId: z.uuid().optional(),
  companyId: z.uuid().optional(),
  since: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
  until: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
  page: z.coerce.number().int().min(1).max(10_000).default(1),
});

export const AdminAuditRow = z.strictObject({
  id: z.string(),
  at: z.string(),
  actor: z.enum(['staff', 'cli']),
  staffId: z.string().nullable(),
  staffEmail: z.string().nullable(),
  action: z.string(),
  companyId: z.string().nullable(),
  target: z.string().nullable(),
  reason: z.string(),
  before: z.unknown(),
  after: z.unknown(),
  clientEventId: z.string().nullable(),
  ip: z.string().nullable(),
  result: z.string(),
});
export const AdminAuditAnswer = z.strictObject({ rows: z.array(AdminAuditRow), total: z.number().int() });

export const AdminStaffRow = z.strictObject({
  id: z.uuid(),
  email: z.string(),
  displayName: z.string(),
  role: StaffRole,
  active: z.boolean(),
  locked: z.boolean(),
  mustChangePassword: z.boolean(),
  createdAt: z.string(),
  lastLoginAt: z.string().nullable(),
});
export const AdminStaffAnswer = z.strictObject({ rows: z.array(AdminStaffRow) });

/** Every admin write carries a client event id (replay-safe) and a reason (10-500 characters). */
export const AdminWriteBase = z.strictObject({ clientEventId: z.uuid(), reason: Reason });

/** POST /admin/v1/staff/:id/disable — admin, reason. */
export const AdminStaffDisableBody = AdminWriteBase;

// ---------------------------------------------------------------------------------------------
// Companies (read) and system health — slice A4 (0206). Metadata only (plan D5): never an invoice,
// a customer, an employee, a document or an inbox note. Phones are masked; the full phone needs
// POST /companies/:id/reveal-phone (admin, reason, journal).
// ---------------------------------------------------------------------------------------------

/** Company status from app._plan_access (no stored column): suspended = locked. */
export const COMPANY_STATUSES = ['trial', 'read_only', 'blocked', 'active', 'locked'] as const;
export const CompanyStatus = z.enum(COMPANY_STATUSES);
/** 1390: billing filters of the companies list (a paid company whose paid_until is past, or ends in 10 days or less). */
export const COMPANY_BILLING_FILTERS = ['overdue', 'due_soon'] as const;
export const CompanyBilling = z.enum(COMPANY_BILLING_FILTERS);

const Day = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);

/** GET /admin/v1/companies?search=&status=&page= (50 per page, newest first). */
export const AdminCompaniesQuery = z.strictObject({
  search: z.string().trim().max(100).refine(noNul).optional(),
  status: z.enum([...COMPANY_STATUSES, ...COMPANY_BILLING_FILTERS]).optional(),
  page: z.coerce.number().int().min(1).max(10_000).default(1),
});

export const AdminCompanyRow = z.strictObject({
  id: z.uuid(),
  name: z.string(),
  planState: PlanState,
  access: PlanAccess,
  status: CompanyStatus,
  trialEndsOn: Day.nullable(),
  sectors: z.array(z.string()),
  constructionPack: z.boolean(),
  createdAt: z.string(),
  activeUsers: z.number().int(),
  lastActivityDay: Day.nullable(),
  bytesUsed: z.number().int(),
  quotaBytes: z.number().int(),
  // plans
  planTier: PlanTier,
  maxLogins: z.number().int().nullable(),
  activeLogins: z.number().int(),
  monthlyAiDocs: z.number().int(),
  extraAiDocs: z.number().int(),
  usedAiDocs: z.number().int(),
  // 1390 (paid subscriptions): the last day paid, the last day of full access, and the billing flag. Optional for older answers.
  paidUntil: Day.nullable().optional(),
  graceUntil: Day.nullable().optional(),
  billing: CompanyBilling.nullable().optional(),
});
export const AdminCompaniesAnswer = z.strictObject({ rows: z.array(AdminCompanyRow), total: z.number().int() });

export const AdminPlanEvent = z.strictObject({
  at: z.string(),
  fromState: PlanState,
  toState: PlanState,
  trialEndsOn: Day.nullable(),
  note: z.string().nullable(),
});

/** Owner, or set-up employee (template role "admin"): name and masked phone only. */
export const AdminCompanyPerson = z.strictObject({
  userId: z.uuid(),
  kind: z.enum(['owner', 'setup']),
  name: z.string(),
  phoneMasked: z.string().nullable(),
});

export const AdminAiSwitch = z.strictObject({
  docType: z.string(),
  sector: z.string().nullable(),
  enabled: z.boolean(),
  model: z.string().nullable(),
  packVersion: z.string().nullable(),
  setAt: z.string().nullable(),
});

/** GET /admin/v1/companies/:id */
export const AdminCompanyAnswer = AdminCompanyRow.extend({
  /** 1370: what the owner said the company does (read only, codes; next to the staff sectors that drive packs). */
  industries: z.array(z.strictObject({ industry: CompanyIndustry, primary: z.boolean() })),
  planEvents: z.array(AdminPlanEvent),
  people: z.array(AdminCompanyPerson),
  aiSwitches: z.array(AdminAiSwitch),
  aiBudget: z.strictObject({ limitMicroUsd: z.number().int(), monthSpentMicroUsd: z.number().int() }),
});

/** POST /admin/v1/companies/:id/reveal-phone — admin, reason. */
export const AdminRevealPhoneBody = AdminWriteBase.extend({ userId: z.uuid() });
export const AdminRevealPhoneAnswer = z.strictObject({ companyId: z.uuid(), userId: z.uuid(), phone: z.string().nullable() });

/** Yes / no only (never a key or a value); null = the customer API has not reported since 0206. */
const Flag = z.enum(['yes', 'no']).nullable();

export const OPS_JOBS = ['backup', 'backup_check', 'purge_drive', 'purge_demo_requests', 'import_notices', 'health_beat', 'notice_reader', 'finance_agent'] as const;

/** GET /admin/v1/health */
export const AdminHealthAnswer = z.strictObject({
  serverTime: z.string(),
  lastMigration: z.string().nullable(),
  databaseBytes: z.number().int(),
  flags: z.strictObject({ sms: Flag, email: Flag, aiClient: Flag, inboxReader: Flag }),
  flagsAt: z.string().nullable(),
  jobs: z.array(
    z.strictObject({
      job: z.enum(OPS_JOBS),
      /** unknown = never reported; late = older than twice its period (never a false green). */
      state: z.enum(['ok', 'failed', 'late', 'unknown']),
      at: z.string().nullable(),
      ok: z.boolean().nullable(),
      detail: z.string().nullable(),
      lastOkAt: z.string().nullable(),
    }),
  ),
  inbox: z.strictObject({ failed: z.number().int(), stuckReading: z.number().int() }),
  /** Demo requests still 'new' (0208 staff.demo_counts). */
  demoRequestsNew: z.number().int(),
  noticeRuns: z.array(
    z.strictObject({
      startedAt: z.string(),
      endedAt: z.string().nullable(),
      requests: z.number().int(),
      newNotices: z.number().int(),
      knownNotices: z.number().int(),
      unreadable: z.number().int(),
      stoppedReason: z.string().nullable(),
    }),
  ),
});

// ---------------------------------------------------------------------------------------------
// Company writes — slice A5 (0207). Each body = clientEventId + reason (AdminWriteBase) + the
// change. Role exploitation; a plan move to or from 'locked' (suspend / lift), or leaving 'active', needs admin. The
// answer is { data } with the database's result (company id + the value in force).
// ---------------------------------------------------------------------------------------------

export const ADMIN_PLAN_STATES = ['trial', 'active', 'locked'] as const;
export const ADMIN_COMPANY_SECTORS = ['btp', 'amenagement', 'negoce', 'fabrication'] as const;
export const ADMIN_PACK_SECTORS = ['commun', ...ADMIN_COMPANY_SECTORS] as const;

/** POST /admin/v1/companies/:id/plan — trial (new end = today + trialDays, default 7: migration 1577) / active / locked. */
export const AdminSetPlanBody = AdminWriteBase.extend({
  state: z.enum(ADMIN_PLAN_STATES),
  trialDays: z.number().int().min(1).max(365).nullable().default(null),
});

/** POST /admin/v1/companies/:id/pack — the construction pack on / off (off hides, never deletes). */
export const AdminSetPackBody = AdminWriteBase.extend({ on: z.boolean() });

/** POST /admin/v1/companies/:id/sector — adds one trade sector ('commun' is implicit). */
export const AdminAddSectorBody = AdminWriteBase.extend({ sector: z.enum(ADMIN_COMPANY_SECTORS) });

/** POST /admin/v1/companies/:id/ai-switch — one document type on / off (on needs a model and a pack version, given or kept). */
export const AdminAiSwitchBody = AdminWriteBase.extend({
  docType: z.string().regex(/^[a-z][a-z0-9_]{0,63}$/),
  enabled: z.boolean(),
  model: z.string().trim().min(1).max(100).refine(noNul).nullable().default(null),
  packVersion: z.string().trim().min(1).max(32).refine(noNul).nullable().default(null),
  docSector: z.enum(ADMIN_PACK_SECTORS).nullable().default(null),
  /**
   * Tender agent V1 (0697): turning a tender-agent doc type (marches_veille, …) ON for a company that is not a test
   * company needs this flag; the reason (the staff-journal note, >= 10 characters) is the note. The database refuses
   * otherwise (forbidden_role).
   */
  realCompany: z.boolean().default(false),
});

/** POST /admin/v1/companies/:id/ai-budget — monthly limit in micro-USD; null = back to the default (10 USD). */
export const AdminAiBudgetBody = AdminWriteBase.extend({ limitMicroUsd: z.number().int().min(0).max(1_000_000_000_000).nullable() });

/** POST /admin/v1/companies/:id/storage-quota — bytes (at most 1 TB). */
export const AdminStorageQuotaBody = AdminWriteBase.extend({ quotaBytes: z.number().int().min(0).max(1_099_511_627_776) });

// plans
/** POST /admin/v1/companies/:id/plan-tier — atelier / pro / marches (downgrade hides, never deletes). */
export const AdminSetPlanTierBody = AdminWriteBase.extend({ tier: PlanTier });
/** POST /admin/v1/payment-account — Mosaid's own bank account, the same for every client (platform setting, admin only). */
export const AdminPaymentAccountBody = AdminWriteBase.extend({
  rib: Rib.nullable(),
  holder: z.string().trim().min(2).max(120),
  bank: z.string().trim().min(2).max(80).nullable(),
});
/** GET /admin/v1/payment-account — only the last 4 digits of the RIB are ever sent back. */
export const AdminPaymentAccountAnswer = z.strictObject({
  last4: z.string().regex(/^[0-9]{4}$/).nullable(),
  holder: z.string(),
  bank: z.string().nullable(),
});

/** POST /admin/v1/companies/:id/ai-doc-pack — adds 1..100 packs of 100 AI documents for the current month. */
export const AdminAddAiDocPackBody = AdminWriteBase.extend({ packs: z.number().int().min(1).max(100) });

export const AdminWriteAnswer = z.strictObject({ data: z.record(z.string(), z.unknown()) });

// ---------------------------------------------------------------------------------------------
// Demo requests and AI usage — slice A6 (0208). Demo requests hold personal data of prospects (law
// 09-08): the list is for staff (lecture and up), the CSV export is admin only and its journal row
// holds the count, never a person. AI usage: numbers only (never a proposal id or a user id).
// ---------------------------------------------------------------------------------------------

export const DEMO_STATUSES = ['new', 'contacted', 'converted', 'rejected'] as const;
export const DemoStatus = z.enum(DEMO_STATUSES);

/** GET /admin/v1/demo-requests?status=&since=&page= (50 per page, newest first). */
/** 1360: the prospect's trade (demo_requests.trade). */
export const DEMO_TRADES = ['negoce', 'btp', 'atelier', 'services', 'autre'] as const;
export const DemoTrade = z.enum(DEMO_TRADES);

/** 1360: a request can be converted without typing anything: a phone, the requester says he is the owner, and the set-up person known. */
export function demoComplete(r: {
  phone: string | null;
  setupSelf: boolean | null;
  setupName: string | null;
  setupPhone: string | null;
  requesterIsOwner: boolean | null;
}): boolean {
  // Fable F2: only a request that SAYS the requester is the owner (gérant) can go through without typing
  if (!r.phone || r.requesterIsOwner !== true) return false;
  return r.setupSelf !== false || (!!r.setupName && !!r.setupPhone);
}

export const AdminDemoQuery = z.strictObject({
  status: DemoStatus.optional(),
  since: Day.optional(),
  page: z.coerce.number().int().min(1).max(10_000).default(1),
});

export const AdminDemoRow = z.strictObject({
  id: z.uuid(),
  createdAt: z.string(),
  firstName: z.string(),
  lastName: z.string(),
  email: z.string(),
  companySize: z.string(),
  companyName: z.string(),
  ice: z.string(),
  jobRole: z.string().nullable(),
  heardFrom: z.string().nullable(),
  status: DemoStatus,
  statusAt: z.string().nullable(),
  statusByName: z.string().nullable(),
  statusNote: z.string().nullable(),
  companyId: z.uuid().nullable(),
  // 1360: the rest of the prospect's file (null on requests sent before it, or by the short site form)
  city: z.string().nullable(),
  trade: DemoTrade.nullable(),
  chargesVat: z.boolean().nullable(),
  phone: z.string().nullable(),
  lang: z.enum(['fr', 'ar']).nullable(),
  startMode: z.enum(['zero', 'import']).nullable(),
  importFrom: z.string().nullable(),
  /** null = not asked: the requester sets Mosaid up himself (the default). */
  setupSelf: z.boolean().nullable(),
  setupName: z.string().nullable(),
  setupPhone: z.string().nullable(),
  /** "Vous êtes le gérant ?" null = not asked (the review screen asks Ali Oui / Non). false = the owner must be typed (call-back rule). */
  requesterIsOwner: z.boolean().nullable(),
  /** Ready to convert without typing: a phone, and the set-up person known (himself, or a second name + phone). */
  complete: z.boolean(),
});
export const AdminDemoCounts = z.strictObject({
  new: z.number().int(),
  contacted: z.number().int(),
  converted: z.number().int(),
  rejected: z.number().int(),
});
export const AdminDemoAnswer = z.strictObject({ rows: z.array(AdminDemoRow), total: z.number().int(), counts: AdminDemoCounts });

/** GET /admin/v1/demo-requests/:id/review (admin, 1360): what the convert screen blocks or warns about. */
const LoginTaken = z.strictObject({ companyName: z.string().nullable(), phoneMasked: z.string().nullable() }).nullable();
export const AdminDemoReviewAnswer = z.strictObject({
  /** The request's phone is already a login (block). */
  phoneTaken: LoginTaken,
  /** The second person's phone is already a login (block when that person is created). */
  setupPhoneTaken: LoginTaken,
  /** Other converted requests with the same ICE (warn: the reason must contain "ICE"). */
  iceConverted: z.array(z.strictObject({ requestId: z.uuid(), companyId: z.uuid(), companyName: z.string(), convertedAt: z.string().nullable() })),
  /** The e-mail is already an account's e-mail (warn: the reason must contain "mail"). */
  emailOnAccount: z.boolean(),
  /** Other requests with the same e-mail, ICE or phone (newest first, 20 at most). */
  siblings: z.array(
    z.strictObject({
      id: z.uuid(),
      createdAt: z.string(),
      status: DemoStatus,
      companyName: z.string(),
      sameEmail: z.boolean(),
      sameIce: z.boolean(),
      samePhone: z.boolean(),
    }),
  ),
});

/** POST /admin/v1/demo-requests/:id/status — exploitation, reason (the note shown in the list = the reason, 300 characters). */
export const AdminDemoStatusBody = AdminWriteBase.extend({ status: DemoStatus });

/** POST /admin/v1/demo-requests/export — admin, reason; answers text/csv (attachment). since = a Casablanca day or null (all). */
export const AdminDemoExportBody = AdminWriteBase.extend({ since: Day.nullable().default(null) });

const Month = z.string().regex(/^2\d{3}-(0[1-9]|1[0-2])$/);

/** GET /admin/v1/ai/usage?month=YYYY-MM (Casablanca month; none = this month). */
export const AdminAiUsageQuery = z.strictObject({ month: Month.optional() });

export const AdminAiUsageRow = z.strictObject({
  companyId: z.uuid(),
  companyName: z.string(),
  calls: z.number().int(),
  okCalls: z.number().int(),
  failedCalls: z.number().int(),
  inputTokens: z.number().int(),
  outputTokens: z.number().int(),
  cacheWriteTokens: z.number().int(),
  cacheReadTokens: z.number().int(),
  costMicroUsd: z.number().int(),
  limitMicroUsd: z.number().int(),
  /** cost / limit x 100, one decimal; null when the limit is 0. */
  pctUsed: z.number().nullable(),
});
export const AdminAiUsageAnswer = z.strictObject({ month: Month, rows: z.array(AdminAiUsageRow) });

const AiUsageCounts = {
  calls: z.number().int(),
  okCalls: z.number().int(),
  failedCalls: z.number().int(),
  inputTokens: z.number().int(),
  outputTokens: z.number().int(),
  costMicroUsd: z.number().int(),
};

/** GET /admin/v1/ai/usage/:companyId?month= — per task + model, per day (+ task + model). */
export const AdminAiUsageCompanyAnswer = z.strictObject({
  month: Month,
  companyId: z.uuid(),
  companyName: z.string(),
  limitMicroUsd: z.number().int(),
  costMicroUsd: z.number().int(),
  byTaskModel: z.array(
    z.strictObject({ task: z.string(), model: z.string(), ...AiUsageCounts, cacheWriteTokens: z.number().int(), cacheReadTokens: z.number().int() }),
  ),
  byDay: z.array(z.strictObject({ day: Day, task: z.string(), model: z.string(), ...AiUsageCounts })),
});

// ---------------------------------------------------------------------------------------------
// Create a company, access sheets, convert a demo request — slice A8 (0209). Role admin. The answer
// carries the access sheet (identifier, temporary password, its end) ONCE: a replay of the same
// clientEventId answers sheet: null (the password is stored nowhere: "déjà créé — réimprimer une fiche").
// The owner's seat sleeps (no password) until a sheet is made for him after a call-back on his known
// number. Plan §7.
// ---------------------------------------------------------------------------------------------

/** Days an access sheet made by staff stays valid (the credential plan's TEMP_PASSWORD_DAYS). */
export const ADMIN_SHEET_DAYS = TEMP_PASSWORD_DAYS;

/** '06 12 34 56 78', '0612345678', '00212612345678', '+212 612-345-678' -> '+212612345678'; anything else unchanged.
 * Arabic-Indic digits (٠-٩, ۰-۹) count as digits (1360: the Arabic site form). */
export function adminPhone(raw: string): string {
  const s = normalizeDigits(raw)
    .trim()
    .replace(/[\s.()-]/g, '');
  if (/^0[5-7][0-9]{8}$/.test(s)) return `+212${s.slice(1)}`;
  if (/^00[1-9][0-9]{7,14}$/.test(s)) return `+${s.slice(2)}`;
  return s;
}
/** A phone as staff or a prospect types it -> E.164 (the admin seat's rule; also the public demo form, 1360). */
export const AdminPhone = z.string().max(40).transform(adminPhone).pipe(z.string().regex(/^\+[1-9][0-9]{7,14}$/));
// The database refuses a control character in a name (0194); refused here first.
const NO_CONTROL = /^[^\u0000-\u001f\u007f]*$/;
const PersonName = z.string().trim().min(1).max(80).regex(NO_CONTROL).refine(nameOk);
const CompanyName = z.string().trim().min(1).max(120).regex(NO_CONTROL).refine(nameOk);
export const AdminSeat = z.strictObject({ name: PersonName, phone: AdminPhone });

/** POST /admin/v1/companies — the company, its owner (from the signed order, never the employee's number) and the set-up person. */
export const AdminCreateCompanyBody = AdminWriteBase.extend({
  companyName: CompanyName,
  owner: AdminSeat,
  /** 1360: null = one person — the owner sets Mosaid up himself (one seat, his sheet at once). */
  admin: AdminSeat.nullable(),
  /** 0759: "Hors TVA ?" yes = the company is outside VAT (stock valued TTC); absent / false = it recovers VAT (HT, the default). */
  outsideVat: z.boolean().optional(),
  /**
   * 1380: send the person an activation LINK by e-mail instead of making an access sheet (a demo request only: the
   * link goes to the REQUEST'S address). `to` = the seat that gets it: the owner (he sets up himself, or case B:
   * someone else sets up later from his Paramètres) or the set-up person (case C: the owner sleeps until staff call him).
   */
  activation: z.strictObject({ to: z.enum(['owner', 'admin']) }).optional(),
});
/** POST /admin/v1/demo-requests/:id/convert — the same, and the request becomes converted (same transaction). */
export const AdminConvertDemoBody = AdminCreateCompanyBody;
/** POST /admin/v1/companies/:id/sheet — a new sheet for one person (the owner seat: after a call-back). */
export const AdminIssueSheetBody = AdminWriteBase.extend({ userId: z.uuid() });

export const AdminAccessSheet = z.strictObject({
  /** The customer app's address (WEB_APP_URL). */
  appUrl: z.string(),
  /** The identifier: the person's phone number. */
  login: z.string(),
  temporaryPassword: z.string(),
  expiresAt: z.string(),
});
export const AdminCreateCompanyAnswer = z.strictObject({
  data: z.strictObject({
    companyId: z.uuid(),
    ownerUserId: z.uuid(),
    adminUserId: z.uuid(),
    trialEndsOn: Day.nullable(),
    demoRequestId: z.uuid().nullable(),
    /** null on a replay (the password is stored nowhere) and in the link mode (no sheet is made). */
    sheet: AdminAccessSheet.nullable(),
    /** 1380: the link's state in the link mode (never the token); absent without a link, null on a replay. */
    activation: z
      .strictObject({
        userId: z.uuid(),
        /** Written to the outbox: the customer API sends it (this program never does); the status then reads Envoyé / Non envoyé. */
        status: z.literal('queued'),
        expiresAt: z.string(),
        emailMasked: z.string(),
      })
      .nullable()
      .optional(),
  }),
});
export const AdminIssueSheetAnswer = z.strictObject({
  data: z.strictObject({ companyId: z.uuid(), userId: z.uuid(), sheet: AdminAccessSheet.nullable() }),
});

/** GET /admin/v1/owners-not-activated?days= (lecture): owners who never activated their seat, phone masked. */
export const AdminSleepingOwnersQuery = z.strictObject({ days: z.coerce.number().int().min(0).max(365).default(30) });
export const AdminSleepingOwnersAnswer = z.strictObject({
  rows: z.array(
    z.strictObject({
      companyId: z.uuid(),
      companyName: z.string(),
      ownerUserId: z.uuid(),
      ownerName: z.string(),
      ownerPhoneMasked: z.string().nullable(),
      memberSince: z.string(),
    }),
  ),
});

// ---------------------------------------------------------------------------------------------
// Paid subscriptions — 1390 / 1391 (ships after the release). Role admin writes; any staff reads. Amounts are in
// centimes (HT from the price grid, VAT 20 %, TTC). The invoice is the RISMA invoice of one payment (PDF).
// ---------------------------------------------------------------------------------------------

/** The approved rule: six months in advance, or yearly (12 months for the price of 10). Monthly is not offered. */
export const SUBSCRIPTION_PERIODS = ['semiannual', 'yearly'] as const;
export const SubscriptionPeriod = z.enum(SUBSCRIPTION_PERIODS);
/** Reading only: a period stored before the rule (1391 allowed monthly) stays readable; it can never be chosen again. */
export const SubscriptionPeriodRead = z.enum(['monthly', 'quarterly', 'semiannual', 'yearly']);
export const SUBSCRIPTION_PHASES = ['none', 'pending', 'paid', 'grace', 'read_only', 'blocked'] as const;
export const SubscriptionPhase = z.enum(SUBSCRIPTION_PHASES);

/**
 * POST /admin/v1/companies/:id/plan-choice — admin: the plan tier and the period the company chose. amountHtCentimes null =
 * the price of the grid; a lower agreed price needs discountReason (3-120 characters, printed on the invoice as « Remise »).
 */
export const AdminPlanChoiceBody = AdminWriteBase.extend({
  tier: PlanTier,
  period: SubscriptionPeriod,
  amountHtCentimes: z.number().int().min(1).max(100_000_000).nullable().default(null),
  discountReason: z.string().trim().min(3).max(120).refine(noNul).nullable().default(null),
});

/** POST /admin/v1/companies/:id/paid-until — admin: « Corriger la date payé jusqu'au » (the last day paid; the grace restarts at +10 days). */
export const AdminSetPaidUntilBody = AdminWriteBase.extend({ paidUntil: Day });

/** A payment reference as the bank statement shows it: 3-40 characters, letters, digits, space . _ / -. */
export const PAYMENT_REFERENCE_RE = /^[A-Za-z0-9][A-Za-z0-9 ._/-]{2,39}$/;

/** POST /admin/v1/companies/:id/payment — admin: « Paiement reçu ». The amount is the TTC amount of the chosen plan. reference null = the one given to the client. */
export const AdminPaymentBody = AdminWriteBase.extend({
  receivedOn: Day,
  amountTtcCentimes: z.number().int().min(1).max(100_000_000),
  reference: z.string().trim().regex(PAYMENT_REFERENCE_RE).nullable().default(null),
});

/** POST /admin/v1/companies/:id/grace — admin: « Prolonger la grâce » by 1 to 30 days. */
export const AdminGraceBody = AdminWriteBase.extend({ days: z.number().int().min(1).max(30) });

export const AdminSubscriptionPlan = z.strictObject({
  planTier: PlanTier,
  planLabel: z.string(),
  period: SubscriptionPeriodRead,
  status: z.enum(['pending', 'active']),
  /** The price of the grid; amountHtCentimes is what is charged (lower with a discountReason). */
  listHtCentimes: z.number().int(),
  discountReason: z.string().nullable(),
  amountHtCentimes: z.number().int(),
  /** 1518: the setup fee still due on the next transfer (the first quarterly period of a trial company; 0 afterwards). */
  setupHtCentimes: z.number().int().default(0),
  vatBp: z.number().int(),
  /** VAT and TTC of the next transfer: amountHtCentimes + setupHtCentimes, VAT 20 % on the total. */
  vatCentimes: z.number().int(),
  amountTtcCentimes: z.number().int(),
  /** The reference the client writes on his next transfer. */
  paymentRef: z.string(),
  chosenAt: z.string(),
  /** Review C of #646: an old monthly choice (it takes no payment); its next payment is one of nextOptions (quarterly, yearly). */
  monthlyClosed: z.boolean().optional(),
  nextOptions: z.array(SubscriptionNextOption).nullable().optional(),
});
export const AdminSubscriptionPayment = z.strictObject({
  id: z.uuid(),
  receivedOn: Day,
  reference: z.string(),
  planTier: PlanTier,
  planLabel: z.string(),
  period: SubscriptionPeriodRead,
  periodStart: Day,
  periodEnd: Day,
  listHtCentimes: z.number().int(),
  discountReason: z.string().nullable(),
  /** 1518: the setup fee inside htCentimes (its own invoice line); 0 on every payment but a company's first quarterly one. */
  setupHtCentimes: z.number().int().default(0),
  htCentimes: z.number().int(),
  vatCentimes: z.number().int(),
  ttcCentimes: z.number().int(),
  invoiceNumber: z.string(),
  invoiceDate: Day,
  recordedAt: z.string(),
});
/** GET /admin/v1/companies/:id/subscription */
export const AdminSubscriptionAnswer = z.strictObject({
  companyId: z.uuid(),
  planState: PlanState,
  access: PlanAccess,
  paidUntil: Day.nullable(),
  graceUntil: Day.nullable(),
  billing: CompanyBilling.nullable(),
  phase: SubscriptionPhase,
  /** The company has an ICE in its legal details (a business client without one loses its VAT deduction: warn before the payment). */
  buyerHasIce: z.boolean(),
  /** A test copy: no payment can be recorded. */
  testCompany: z.boolean(),
  priceGrid: z.array(z.strictObject({ planTier: PlanTier, quarterlyHtCentimes: z.number().int(), yearlyHtCentimes: z.number().int(), setupHtCentimes: z.number().int().default(0) })),
  /** 1518: a first quarterly payment of this company would carry the setup fee (a trial company that never paid). */
  setupDue: z.boolean().default(false),
  subscription: AdminSubscriptionPlan.nullable(),
  payments: z.array(AdminSubscriptionPayment),
  /** The RISMA identity printed on the invoice is complete (RC, ICE, IF set in the program's environment): no payment can be recorded otherwise. */
  invoiceIdentityComplete: z.boolean(),
});
