// Admin dashboard (Mosaid staff back office, plan docs/superpowers/plans/2026-11-20-admin-dashboard.md).
// Bodies and answers of the admin program's routes (/admin/v1/*, its own host and process). The
// customer API never imports these routes. The session lives in an httpOnly cookie
// (ADMIN_COOKIE); no body ever carries a token, a passphrase hash or a TOTP secret.
import { z } from 'zod';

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
