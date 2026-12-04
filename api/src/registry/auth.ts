// Phones: list, revoke (public ops), and the enrolment code (internal: the API makes the code and
// passes only its hash; POST /v1/auth/enrolments). Owner, or users.manage within its limits (0039).
import { defineOp, devicesList, devicesRevoke, enrolmentsCancel, enrolmentsList, z } from '@erp/contract';
import { registerOp } from '../op-registry.js';
import { bool, str, strOrNull } from '../rows.js';

const iso = (v: unknown): string | null => (v === null || v === undefined ? null : new Date(v as string).toISOString());

export const AUTH_ENTRIES = [
  registerOp(devicesList, {
    sql: `SELECT id::text AS id, label, user_id::text AS user_id, display_name, is_shop, kind, enrolled_at, revoked_at, last_session_at, app_seen_at,
                 $1::boolean AS with_app
            FROM app.list_devices()`,
    params: (i) => [i.withApp === true],
    guard: 'users_admin',
    map: (rows) =>
      rows.map((r) => ({
        id: String(r.id),
        label: String(r.label),
        userId: r.user_id === null ? null : String(r.user_id),
        displayName: r.display_name === null ? null : String(r.display_name),
        isShop: r.is_shop === true,
        kind: r.kind as 'phone' | 'web' | 'shop' | 'connector',
        enrolledAt: iso(r.enrolled_at) ?? '',
        revokedAt: iso(r.revoked_at),
        lastSessionAt: iso(r.last_session_at),
        ...(r.with_app === true ? { appSeenAt: iso(r.app_seen_at) } : {}),
      })),
  }),
  registerOp(devicesRevoke, {
    sql: `SELECT app.revoke_device($1::uuid)`,
    params: (i) => [i.deviceId],
    guard: 'users_admin',
    map: () => ({ ok: true as const }),
  }),
  // 0106: open phone codes (never the code or its hash) and withdrawing one.
  registerOp(enrolmentsList, {
    sql: `SELECT id::text AS id, for_user_id::text AS for_user_id, for_name, is_shop, label, created_by::text AS created_by,
                 created_by_name, created_at, expires_at, manageable
            FROM app.list_enrolments()`,
    params: () => [],
    guard: 'users_admin',
    map: (rows) =>
      rows.map((r) => ({
        id: str(r.id),
        forUserId: str(r.for_user_id),
        forName: str(r.for_name),
        isShop: bool(r.is_shop),
        label: str(r.label),
        createdBy: str(r.created_by),
        createdByName: strOrNull(r.created_by_name),
        createdAt: iso(r.created_at)!,
        expiresAt: iso(r.expires_at)!,
        manageable: bool(r.manageable),
      })),
  }),
  registerOp(enrolmentsCancel, {
    sql: `SELECT app.cancel_enrolment($1::uuid)`,
    params: (i) => [i.enrolmentId],
    guard: 'users_admin',
    map: () => ({ ok: true as const }),
  }),
];

/** Internal only (never in the contract's ALL_OPS, never reachable through /v1/op). */
export const enrolmentsCreate = defineOp({
  name: 'enrolments.create',
  input: z.strictObject({
    forUserId: z.uuid(),
    isShop: z.boolean(),
    label: z.string(),
    codeHash: z.string().regex(/^[0-9a-f]{64}$/),
    shortCodeHash: z.string().regex(/^[0-9a-f]{64}$/).nullable().optional(),
  }),
  output: z.uuid(),
  stepUp: true,
});

/**
 * Internal only (0193): an access sheet. POST /v1/auth/credentials makes the temporary password and
 * passes only its argon2id hash here (never the password). Owner or users.manage within its limits.
 */
export const peopleIssueCredentials = defineOp({
  name: 'people.issue_credentials',
  input: z.strictObject({
    userId: z.uuid(),
    pwHash: z.string().regex(/^argon2id\$[0-9]{5}\$[0-9]{1,2}\$1\$[0-9a-f]{32}\$[0-9a-f]{64}$/),
    days: z.number().int().min(1).max(7),
  }),
  output: z.strictObject({ login: z.string(), expiresAt: z.string() }),
  stepUp: true,
});

/**
 * Internal only (1086, lead 2026-12-03): after a successful owner-transfer request (caller = the owner) or
 * confirm (caller = the new owner), the giving owner's verified e-mail for one security e-mail, once per
 * event. null = nothing to send. The address never leaves the server (api/src/auth/owner-transfer-mail.ts).
 */
export const ownerTransferMailTo = defineOp({
  name: 'company.owner_transfer_mail_to',
  input: z.strictObject({ transferId: z.uuid(), event: z.enum(['requested', 'transferred']) }),
  output: z.string().nullable(),
});

export const AUTH_INTERNAL_ENTRIES = [
  registerOp(ownerTransferMailTo, {
    sql: `SELECT app.owner_transfer_mail_to($1::uuid, $2::text) AS email`,
    params: (i) => [i.transferId, i.event],
    guard: 'member_no_shop',
    map: (rows) => strOrNull(rows[0]?.email),
  }),
  registerOp(enrolmentsCreate, {
    sql: `SELECT app.create_enrolment($1::uuid, $2::boolean, $3::text, $4::text, $5::text)::text AS id`,
    params: (i) => [i.forUserId, i.isShop, i.label, i.codeHash, i.shortCodeHash ?? null],
    guard: 'users_admin',
    map: (rows) => String(rows[0]?.id),
  }),
  registerOp(peopleIssueCredentials, {
    sql: `SELECT * FROM app.issue_credentials($1::uuid, $2::text, $3::integer)`,
    params: (i) => [i.userId, i.pwHash, i.days],
    guard: 'users_admin',
    map: (rows) => ({ login: String(rows[0]?.phone_e164), expiresAt: iso(rows[0]?.expires_at) ?? '' }),
  }),
];
