// Admin dashboard (Mosaid staff back office, plan docs/superpowers/plans/2026-11-20-admin-dashboard.md).
// Bodies and answers of the admin program's routes (/admin/v1/*, its own host and process). The
// customer API never imports these routes. The session lives in an httpOnly cookie
// (ADMIN_COOKIE); no body ever carries a token, a passphrase hash or a TOTP secret.
import { z } from 'zod';
import { PlanAccess, PlanState } from './ops/plan.js';

/** Header every /admin/v1/* request sends (lower case, as Node sees it), value '1'. */
export const ADMIN_HEADER = 'x-mosaid-admin';

/** The staff session cookie: host-only, Secure, HttpOnly, SameSite=Strict. */
export const ADMIN_COOKIE = '__Host-mo_adm';

/** Staff session: 8 hours at most, 30 minutes idle (checked by the database). */
export const ADMIN_SESSION_SECONDS = 8 * 60 * 60;

/** A new passphrase: at least 14 characters (D1). */
export const STAFF_PASSPHRASE_MIN = 14;

export const STAFF_ROLES = ['lecture', 'exploitation', 'admin'] as const;
export const StaffRole = z.enum(STAFF_ROLES);

/** Codes the admin program answers besides the generic ones (invalid_input, not_found, ...). */
export const ADMIN_CODES = [
  'bad_credentials',
  'bad_origin',
  'busy',
  'forbidden_ip',
  'forbidden_role',
  'invalid_event',
  'invalid_input',
  'internal',
  'no_session',
  'not_found',
  'password_change_required',
  'rate_limited',
  'step_up_required',
  'too_large',
] as const;
export type AdminCode = (typeof ADMIN_CODES)[number];

const TotpCode = z.string().regex(/^[0-9]{6}$/);
const StaffLogin = z.string().trim().min(2).max(32).regex(/^[A-Za-z0-9][A-Za-z0-9._-]+$/);
// Any typed passphrase is compared (the length rule applies only to a new one).
const TypedPassphrase = z.string().min(1).max(256);
const Reason = z.string().trim().min(10).max(500);

/** POST /admin/v1/login — one request, three things; any failure answers bad_credentials. */
export const AdminLoginBody = z.strictObject({ login: StaffLogin, password: TypedPassphrase, code: TotpCode });
export const AdminLoginAnswer = z.strictObject({ mustChangePassword: z.boolean(), expiresInSeconds: z.number().int() });

/** POST /admin/v1/step-up — single: typed for one high action (60 s, used once). */
export const AdminStepUpBody = z.strictObject({ code: TotpCode, single: z.boolean().optional() });

/** POST /admin/v1/password — forced at first login. */
export const AdminPasswordBody = z
  .strictObject({ current: TypedPassphrase, next: z.string().min(STAFF_PASSPHRASE_MIN).max(256), code: TotpCode })
  .refine((b) => b.next !== b.current);

/** GET /admin/v1/session */
export const AdminSessionAnswer = z.strictObject({
  staffId: z.uuid(),
  login: z.string(),
  displayName: z.string(),
  role: StaffRole,
  mustChangePassword: z.boolean(),
  stepUpFresh: z.boolean(),
  expiresAt: z.string(),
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
  staffLogin: z.string().nullable(),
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
  login: z.string(),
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

/** POST /admin/v1/staff/:id/disable — admin, single step-up. */
export const AdminStaffDisableBody = AdminWriteBase;

// ---------------------------------------------------------------------------------------------
// Companies (read) and system health — slice A4 (0206). Metadata only (plan D5): never an invoice,
// a customer, an employee, a document or an inbox note. Phones are masked; the full phone needs
// POST /companies/:id/reveal-phone (admin, single step-up, reason, journal).
// ---------------------------------------------------------------------------------------------

/** Company status from app._plan_access (no stored column): suspended = locked. */
export const COMPANY_STATUSES = ['trial', 'read_only', 'blocked', 'active', 'locked'] as const;
export const CompanyStatus = z.enum(COMPANY_STATUSES);

const Day = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);

/** GET /admin/v1/companies?search=&status=&page= (50 per page, newest first). */
export const AdminCompaniesQuery = z.strictObject({
  search: z.string().trim().max(100).optional(),
  status: CompanyStatus.optional(),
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
  planEvents: z.array(AdminPlanEvent),
  people: z.array(AdminCompanyPerson),
  aiSwitches: z.array(AdminAiSwitch),
  aiBudget: z.strictObject({ limitMicroUsd: z.number().int(), monthSpentMicroUsd: z.number().int() }),
});

/** POST /admin/v1/companies/:id/reveal-phone — admin, single step-up, reason. */
export const AdminRevealPhoneBody = AdminWriteBase.extend({ userId: z.uuid() });
export const AdminRevealPhoneAnswer = z.strictObject({ companyId: z.uuid(), userId: z.uuid(), phone: z.string().nullable() });

/** Yes / no only (never a key or a value); null = the customer API has not reported since 0206. */
const Flag = z.enum(['yes', 'no']).nullable();

export const OPS_JOBS = ['backup', 'backup_check', 'purge_drive', 'purge_demo_requests', 'import_notices', 'health_beat'] as const;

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
