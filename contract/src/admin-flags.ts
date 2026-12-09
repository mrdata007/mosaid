// Admin dashboard: the staff PIN (step-up) and the per-company module switches (migration 1494).
// Bodies and answers of /admin/v1/pin/* and /admin/v1/companies/:id/modules, /admin/v1/modules.
// Western digits only: a PIN is six ASCII digits (never Arabic-Indic digits, never a space).
import { z } from 'zod';
import { AdminWriteBase } from './admin.js';

/** One sitting of the PIN lasts 60 minutes after the last gated action (sliding). */
export const STAFF_PIN_WINDOW_MINUTES = 60;
/** Wrong tries in a row before the PIN is locked. */
export const STAFF_PIN_MAX_TRIES = 5;

/** Codes the PIN step-up answers (besides the generic admin codes). */
export const STAFF_PIN_CODES = ['pin_required', 'pin_not_set', 'pin_locked', 'bad_pin', 'weak_pin'] as const;
export type StaffPinCode = (typeof STAFF_PIN_CODES)[number];

export const StaffPinDigits = z.string().regex(/^[0-9]{6}$/);

/** POST /admin/v1/pin/verify */
export const AdminPinVerifyBody = z.strictObject({ pin: StaffPinDigits });
/** POST /admin/v1/pin/set — the current password proves who is asking (a stolen open session cannot choose a PIN). */
export const AdminPinSetBody = z.strictObject({ pin: StaffPinDigits, password: z.string().min(1).max(512) });

/** GET /admin/v1/pin/status */
export const AdminPinStatusAnswer = z.strictObject({
  hasPin: z.boolean(),
  /** The sitting's end (60 minutes after the last gated action); null when no PIN was typed in this session. */
  verifiedUntil: z.string().nullable(),
  lockedUntil: z.string().nullable(),
  attemptsLeft: z.number().int().min(0).max(STAFF_PIN_MAX_TRIES),
});

/** The five switchable modules. */
export const ADMIN_MODULES = ['btp', 'marches', 'ubl', 'paie', 'depots'] as const;
export const AdminModule = z.enum(ADMIN_MODULES);
export type AdminModuleKey = (typeof ADMIN_MODULES)[number];

const ModuleMap = z.strictObject({ btp: z.boolean(), marches: z.boolean(), ubl: z.boolean(), paie: z.boolean(), depots: z.boolean() });

/** GET /admin/v1/companies/:id/modules */
export const AdminCompanyModulesAnswer = z.strictObject({ companyId: z.uuid(), modules: ModuleMap });

/** POST /admin/v1/companies/:id/modules — exploitation; OFF needs the PIN. */
export const AdminSetModuleBody = AdminWriteBase.extend({ module: AdminModule, enabled: z.boolean() });
export const AdminSetModuleAnswer = z.strictObject({ data: AdminCompanyModulesAnswer.extend({ module: AdminModule, enabled: z.boolean() }) });

/** GET /admin/v1/modules?search=&page= — every company x every module (50 a page, by name). */
export const AdminModulesQuery = z.strictObject({
  search: z.string().trim().max(100).optional(),
  page: z.coerce.number().int().min(1).max(10_000).default(1),
});
export const AdminModulesMatrixAnswer = z.strictObject({
  total: z.number().int().min(0),
  rows: z.array(z.strictObject({ id: z.uuid(), name: z.string(), modules: ModuleMap })),
});
