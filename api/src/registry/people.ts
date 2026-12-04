// People and roles (owner / users.manage, 0039), workshop employees.
import {
  employeesFaces,
  employeesList,
  employeesMissingPhoto,
  employeesSave,
  employeesSetWage,
  peopleCreate,
  peopleCreateShop,
  peopleList,
  peopleRename,
  peopleResetPin,
  peopleSetFace,
  peopleSetActive,
  peopleSetRole,
  ownerTransferGet,
  ownerTransferRequest,
  ownerTransferConfirm,
  ownerTransferCancel,
  peopleUnlock,
  peopleUnlockNow,
  peopleUnlockPassword,
  noticesMine,
  noticesRead,
  noticesOwnerAdmins,
  noticesOwnerNotActivated,
  accountGet,
  NoticeKind,
  recoveryGet,
  recoverySetEmail,
  recoverySetChannel,
  rolesAssignable,
  rolesCreate,
  rolesList,
  rolesRename,
  rolesSetActive,
  rolesSetPermissions,
  type z,
} from '@erp/contract';
import { registerOp } from '../op-registry.js';
import { bool, idOf, int, iso, jsonOf, ok, str, strArray, strOrNull } from '../rows.js';

const roleRow = (r: Record<string, unknown>) => ({
  id: str(r.id),
  name: str(r.name),
  templateKey: strOrNull(r.template_key),
  isOwner: bool(r.is_owner),
  draftOnly: bool(r.draft_only),
  permissions: strArray(r.permissions),
});

export const PEOPLE_ENTRIES = [
  registerOp(peopleList, {
    sql: `SELECT user_id::text AS user_id, display_name, face_photo_path, is_shop_account, role_id::text AS role_id, role_name,
                 is_owner, active, has_pin, locked, phone_tail, manageable, lock_minutes_left, has_password, invited_until,
                 pw_lock_minutes_left
            FROM app.list_members()`,
    params: () => [],
    guard: 'users_admin',
    map: (rows) =>
      rows.map((r) => ({
        userId: str(r.user_id),
        displayName: str(r.display_name),
        facePhotoPath: strOrNull(r.face_photo_path),
        isShopAccount: bool(r.is_shop_account),
        roleId: str(r.role_id),
        roleName: str(r.role_name),
        isOwner: bool(r.is_owner),
        active: bool(r.active),
        hasPin: bool(r.has_pin),
        locked: bool(r.locked),
        phoneTail: strOrNull(r.phone_tail),
        manageable: bool(r.manageable),
        lockMinutesLeft: r.lock_minutes_left == null ? null : int(r.lock_minutes_left),
        hasPassword: bool(r.has_password),
        invitedUntil: r.invited_until == null ? null : iso(r.invited_until),
        pwLockMinutesLeft: r.pw_lock_minutes_left == null ? null : int(r.pw_lock_minutes_left),
      })),
  }),
  registerOp(peopleCreate, {
    sql: `SELECT app.create_member($1::text, $2::text, $3::uuid, $4::text)::text AS id`,
    params: (i) => [i.displayName, i.phone, i.roleId, i.facePhotoPath ?? null],
    guard: 'users_admin',
    map: idOf,
  }),
  registerOp(peopleCreateShop, {
    sql: `SELECT app.create_shop_account($1::text, $2::uuid)::text AS id`,
    params: (i) => [i.label, i.roleId],
    guard: 'users_admin',
    map: idOf,
  }),
  registerOp(peopleSetActive, {
    sql: `SELECT app.set_member_active($1::uuid, $2::boolean)`,
    params: (i) => [i.userId, i.active],
    guard: 'users_admin',
    map: ok,
  }),
  registerOp(peopleSetRole, {
    sql: `SELECT app.set_member_role($1::uuid, $2::uuid)`,
    params: (i) => [i.userId, i.roleId],
    guard: 'users_admin',
    map: ok,
  }),
  // 1086: owner transfer (PIN + new-owner confirmation)
  registerOp(ownerTransferGet, {
    sql: `SELECT id::text AS id, from_user_id::text AS from_user_id, from_name, to_user_id::text AS to_user_id, to_name,
                 demote_role_id::text AS demote_role_id, demote_role_name, created_at, expires_at, can_confirm, can_cancel
            FROM app.get_owner_transfer()`,
    params: () => [],
    guard: 'member_no_shop',
    map: (rows) => {
      const r = rows[0];
      if (!r) return null;
      return {
        id: str(r.id),
        fromUserId: str(r.from_user_id),
        fromName: str(r.from_name),
        toUserId: str(r.to_user_id),
        toName: str(r.to_name),
        demoteRoleId: str(r.demote_role_id),
        demoteRoleName: str(r.demote_role_name),
        createdAt: iso(r.created_at),
        expiresAt: iso(r.expires_at),
        canConfirm: bool(r.can_confirm),
        canCancel: bool(r.can_cancel),
      };
    },
  }),
  registerOp(ownerTransferRequest, {
    sql: `SELECT app.request_owner_transfer($1::uuid, $2::uuid)::text AS id`,
    params: (i) => [i.toUserId, i.demoteRoleId],
    guard: 'owner',
    map: idOf,
  }),
  registerOp(ownerTransferConfirm, {
    sql: `SELECT app.confirm_owner_transfer($1::uuid)`,
    params: (i) => [i.transferId],
    guard: 'member_no_shop',
    map: ok,
  }),
  registerOp(ownerTransferCancel, {
    sql: `SELECT app.cancel_owner_transfer($1::uuid)`,
    params: (i) => [i.transferId],
    guard: 'owner',
    map: ok,
  }),
  registerOp(peopleResetPin, {
    sql: `SELECT app.reset_pin($1::uuid, $2::uuid)`,
    params: (i) => [i.userId, i.deviceId],
    guard: 'users_admin',
    map: ok,
  }),
  registerOp(peopleUnlock, {
    sql: `SELECT app.unlock_member($1::uuid, $2::uuid) AS was_locked`,
    params: (i) => [i.userId, i.deviceId],
    guard: 'users_admin',
    map: (rows) => ({ wasLocked: bool(rows[0]?.was_locked) }),
  }),
  // 0156: early end of a timed lock (the PIN is kept).
  registerOp(peopleUnlockNow, {
    sql: `SELECT app.unlock_member_now($1::uuid) AS was_locked`,
    params: (i) => [i.userId],
    guard: 'users_admin',
    map: (rows) => ({ wasLocked: bool(rows[0]?.was_locked) }),
  }),
  // 0210: early end of a password lock (password, PIN and devices kept).
  registerOp(peopleUnlockPassword, {
    sql: `SELECT app.unlock_password_now($1::uuid) AS was_locked`,
    params: (i) => [i.userId],
    guard: 'users_admin',
    map: (rows) => ({ wasLocked: bool(rows[0]?.was_locked) }),
  }),
  // 0156: the caller's own notices; the database answers only his (an owner / admin ever has any).
  registerOp(noticesMine, {
    sql: `SELECT id::text AS id, kind, subject_user_id::text AS subject_user_id, subject_name, lock_minutes, created_at, is_read
            FROM app.my_notices()`,
    params: () => [],
    guard: 'member_no_shop',
    map: (rows) =>
      rows.map((r) => ({
        id: str(r.id),
        kind: str(r.kind) as z.output<typeof NoticeKind>,
        subjectUserId: str(r.subject_user_id),
        subjectName: str(r.subject_name),
        lockMinutes: r.lock_minutes == null ? null : int(r.lock_minutes),
        createdAt: iso(r.created_at),
        read: bool(r.is_read),
      })),
  }),
  registerOp(noticesRead, {
    sql: `SELECT app.read_notices($1::uuid[]) AS n`,
    params: (i) => [i.ids ?? null],
    guard: 'member_no_shop',
    map: (rows) => ({ count: int(rows[0]?.n) }),
  }),
  // 0194: the owner's first-connection notice (the other admins, since when) and the sleeping-owner
  // reminder; the database answers nothing to anyone else.
  registerOp(noticesOwnerAdmins, {
    sql: `SELECT user_id::text AS user_id, display_name, role_name, is_owner, since FROM app.owner_admins_notice()`,
    params: () => [],
    guard: 'member_no_shop',
    map: (rows) =>
      rows.map((r) => ({ userId: str(r.user_id), displayName: str(r.display_name), roleName: str(r.role_name), isOwner: bool(r.is_owner), since: iso(r.since) })),
  }),
  registerOp(noticesOwnerNotActivated, {
    sql: `SELECT owner_user_id::text AS owner_user_id, owner_name, member_since FROM app.owner_not_activated()`,
    params: () => [],
    guard: 'member_no_shop',
    map: (rows) => rows.map((r) => ({ ownerUserId: str(r.owner_user_id), ownerName: str(r.owner_name), memberSince: iso(r.member_since) })),
  }),
  // 0194: the caller's own account (e-mail, claim, password).
  registerOp(accountGet, {
    sql: `SELECT email, email_verified, email_claim, has_password FROM app.my_account()`,
    params: () => [],
    guard: 'member_no_shop',
    map: (rows) => ({
      email: strOrNull(rows[0]?.email),
      emailVerified: bool(rows[0]?.email_verified),
      emailClaim: strOrNull(rows[0]?.email_claim),
      hasPassword: bool(rows[0]?.has_password),
    }),
  }),
  // 0156: the owner's own recovery contacts.
  registerOp(recoveryGet, {
    sql: `SELECT phone_tail, email, email_verified, channel FROM app.my_recovery()`,
    params: () => [],
    guard: 'owner',
    map: (rows) => ({ phoneTail: strOrNull(rows[0]?.phone_tail), email: strOrNull(rows[0]?.email), emailVerified: bool(rows[0]?.email_verified), channel: rows[0]?.channel === 'email' ? ('email' as const) : ('sms' as const) }),
  }),
  registerOp(recoverySetEmail, {
    sql: `SELECT app.set_recovery_email($1::text)`,
    params: (i) => [i.email],
    guard: 'owner',
    map: ok,
  }),
  // 0157: the owner picks SMS or e-mail for his recovery code.
  registerOp(recoverySetChannel, {
    sql: `SELECT app.set_recovery_channel($1::text)`,
    params: (i) => [i.channel],
    guard: 'owner',
    map: ok,
  }),
  // 0106: name and face of a person (same limits as the other people.* ops).
  registerOp(peopleRename, {
    sql: `SELECT app.rename_member($1::uuid, $2::text)`,
    params: (i) => [i.userId, i.displayName],
    guard: 'users_admin',
    map: ok,
  }),
  registerOp(peopleSetFace, {
    sql: `SELECT app.set_member_face($1::uuid, $2::text)`,
    params: (i) => [i.userId, i.facePhotoPath],
    guard: 'users_admin',
    map: ok,
  }),
  registerOp(rolesList, {
    sql: `SELECT id::text AS id, name, template_key, is_owner, draft_only, active, permissions, members FROM app.list_roles()`,
    params: () => [],
    guard: 'owner',
    map: (rows) => rows.map((r) => ({ ...roleRow(r), active: bool(r.active), members: int(r.members) })),
  }),
  registerOp(rolesAssignable, {
    sql: `SELECT id::text AS id, name, template_key, is_owner, draft_only, permissions FROM app.list_assignable_roles()`,
    params: () => [],
    guard: 'users_admin',
    map: (rows) => rows.map(roleRow),
  }),
  registerOp(rolesCreate, {
    sql: `SELECT app.create_role($1::text, $2::uuid, $3::boolean)::text AS id`,
    params: (i) => [i.name, i.copyFrom ?? null, i.draftOnly ?? false],
    guard: 'owner',
    map: idOf,
  }),
  registerOp(rolesRename, {
    sql: `SELECT app.rename_role($1::uuid, $2::text)`,
    params: (i) => [i.roleId, i.name],
    guard: 'owner',
    map: ok,
  }),
  registerOp(rolesSetPermissions, {
    sql: `SELECT app.set_role_permissions($1::uuid, $2::text[]) AS codes`,
    params: (i) => [i.roleId, i.codes],
    guard: 'owner',
    map: (rows) => ({ codes: strArray(rows[0]?.codes) }),
  }),
  registerOp(rolesSetActive, {
    sql: `SELECT app.set_role_active($1::uuid, $2::boolean)`,
    params: (i) => [i.roleId, i.active],
    guard: 'owner',
    map: ok,
  }),
  registerOp(employeesFaces, {
    sql: `SELECT f.id::text AS id, f.display_name, f.face_photo_path, (f.id = app.my_employee_id()) AS is_self FROM app.list_employee_faces() f`,
    params: () => [],
    guard: { anyOf: ['employees.view', 'production.manage', 'attendance.draft', 'production.draft', 'tasks.manage', 'timesheets.log'], allowShop: true },
    map: (rows) => rows.map((r) => ({ id: str(r.id), displayName: str(r.display_name), facePhotoPath: str(r.face_photo_path), isSelf: r.is_self === true })),
  }),
  registerOp(employeesList, {
    sql: `SELECT id::text AS id, display_name, face_photo_path, user_id::text AS user_id, active FROM app.list_employees()`,
    params: () => [],
    guard: { permission: 'employees.view' },
    map: (rows) =>
      rows.map((r) => ({
        id: str(r.id),
        displayName: str(r.display_name),
        facePhotoPath: str(r.face_photo_path),
        userId: strOrNull(r.user_id),
        active: bool(r.active),
      })),
  }),
  registerOp(employeesSave, {
    sql: `SELECT app.save_employee($1::jsonb)::text AS id`,
    params: (i) => [jsonOf(i)],
    guard: { permission: 'employees.edit' },
    map: idOf,
  }),
  registerOp(employeesSetWage, {
    sql: `SELECT app.set_employee_hourly_cost($1::uuid, $2::bigint)`,
    params: (i) => [i.employeeId, i.hourlyCostCentimes],
    guard: { permission: 'wages.edit' },
    map: ok,
  }),
  // 0198 "photo à prendre": active employees still on the company's silhouette (employees.edit).
  registerOp(employeesMissingPhoto, {
    sql: `SELECT app.employees_missing_photo() AS v`,
    params: () => [],
    guard: { permission: 'employees.edit' },
    map: (rows) => rows[0]?.v as never,
  }),
];
