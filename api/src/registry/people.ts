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
  peopleUnlock,
  rolesAssignable,
  rolesCreate,
  rolesList,
  rolesRename,
  rolesSetActive,
  rolesSetPermissions,
} from '@erp/contract';
import { registerOp } from '../op-registry.js';
import { bool, idOf, int, jsonOf, ok, str, strArray, strOrNull } from '../rows.js';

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
                 is_owner, active, has_pin, locked, phone_tail, manageable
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
      })),
  }),
  registerOp(peopleCreate, {
    sql: `SELECT app.create_member($1::text, $2::text, $3::uuid, $4::text)::text AS id`,
    params: (i) => [i.displayName, i.phone, i.roleId, i.facePhotoPath],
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
    sql: `SELECT id::text AS id, display_name, face_photo_path FROM app.list_employee_faces()`,
    params: () => [],
    guard: 'member',
    map: (rows) => rows.map((r) => ({ id: str(r.id), displayName: str(r.display_name), facePhotoPath: str(r.face_photo_path) })),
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
