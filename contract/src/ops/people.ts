// People and roles (Plan 4 Task 4 + delegated admin users.manage), and the workshop employees.
// Who may call what is decided by the database: people.* for the owner or a users.manage holder
// (never on an owner, never a role or a person holding a code the holder lacks), roles.* editing
// for the owner only. Every change to people or roles asks for the PIN again (stepUp).
import { z } from 'zod';
import { defineOp } from '../op.js';
import { Id, IdAnswer, Name, Ok, PhotoPath } from './common.js';

export const Phone = z.string().regex(/^\+[1-9][0-9]{7,14}$/);

export const peopleList = defineOp({
  name: 'people.list',
  input: z.strictObject({}),
  output: z.array(
    z.strictObject({
      userId: Id,
      displayName: z.string(),
      facePhotoPath: z.string().nullable(),
      isShopAccount: z.boolean(),
      roleId: Id,
      roleName: z.string(),
      isOwner: z.boolean(),
      active: z.boolean(),
      hasPin: z.boolean(),
      locked: z.boolean(),
      phoneTail: z.string().nullable(),
      /** The caller may act on this person. */
      manageable: z.boolean(),
    }),
  ),
});

export const peopleCreate = defineOp({
  name: 'people.create',
  input: z.strictObject({ displayName: Name, phone: Phone, roleId: Id, facePhotoPath: PhotoPath }),
  output: IdAnswer,
  stepUp: true,
});

export const peopleCreateShop = defineOp({
  name: 'people.create_shop',
  input: z.strictObject({ label: z.string().trim().min(1).max(60), roleId: Id }),
  output: IdAnswer,
  stepUp: true,
});

export const peopleSetActive = defineOp({
  name: 'people.set_active',
  input: z.strictObject({ userId: Id, active: z.boolean() }),
  output: Ok,
  stepUp: true,
});

export const peopleSetRole = defineOp({
  name: 'people.set_role',
  input: z.strictObject({ userId: Id, roleId: Id }),
  output: Ok,
  stepUp: true,
});

/**
 * Forget the PIN: sessions end; only the phone `deviceId` (chosen by the admin, the person in front
 * of him: an active phone of that person) may choose a new PIN, within 24 h (0041).
 */
export const peopleResetPin = defineOp({
  name: 'people.reset_pin',
  input: z.strictObject({ userId: Id, deviceId: Id }),
  output: Ok,
  stepUp: true,
});

/** Unlock after too many wrong PINs; the old PIN is forgotten and only the phone `deviceId` may choose a new one (0041). */
export const peopleUnlock = defineOp({
  name: 'people.unlock',
  input: z.strictObject({ userId: Id, deviceId: Id }),
  output: z.strictObject({ wasLocked: z.boolean() }),
  stepUp: true,
});

/**
 * 0106. Correct a person's name (80 characters; the shop phone's label: 60). Same limits as the other
 * people.* ops; never a person who is also in another company (other_company). Same name = nothing.
 */
export const peopleRename = defineOp({
  name: 'people.rename',
  input: z.strictObject({ userId: Id, displayName: z.string().trim().min(1).max(80) }),
  output: Ok,
  stepUp: true,
});

/**
 * 0106. A new face: `file:<id>` of a file uploaded with kind 'face' (POST /v1/files?kind=face), else
 * invalid_event; a shop account has none (invalid_event). Same limits as people.rename.
 */
export const peopleSetFace = defineOp({
  name: 'people.set_face',
  input: z.strictObject({ userId: Id, facePhotoPath: PhotoPath }),
  output: Ok,
  stepUp: true,
});

const RoleRow = {
  id: Id,
  name: z.string(),
  templateKey: z.string().nullable(),
  isOwner: z.boolean(),
  draftOnly: z.boolean(),
  permissions: z.array(z.string()),
};

/** Owner only: every role with its codes and member count (the role editor). */
export const rolesList = defineOp({
  name: 'roles.list',
  input: z.strictObject({}),
  output: z.array(z.strictObject({ ...RoleRow, active: z.boolean(), members: z.number().int() })),
});

/** Roles the caller may give (owner: all active roles). */
export const rolesAssignable = defineOp({
  name: 'roles.assignable',
  input: z.strictObject({}),
  output: z.array(z.strictObject(RoleRow)),
});

export const rolesCreate = defineOp({
  name: 'roles.create',
  input: z.strictObject({ name: Name, copyFrom: Id.nullable().optional(), draftOnly: z.boolean().optional() }),
  output: IdAnswer,
  stepUp: true,
});

export const rolesRename = defineOp({
  name: 'roles.rename',
  input: z.strictObject({ roleId: Id, name: Name }),
  output: Ok,
  stepUp: true,
});

/** Replaces the role's codes; the answer is the final set (with the codes pulled in by `requires`). */
export const rolesSetPermissions = defineOp({
  name: 'roles.set_permissions',
  input: z.strictObject({ roleId: Id, codes: z.array(z.string().max(60)).max(200) }),
  output: z.strictObject({ codes: z.array(z.string()) }),
  stepUp: true,
});

export const rolesSetActive = defineOp({
  name: 'roles.set_active',
  input: z.strictObject({ roleId: Id, active: z.boolean() }),
  output: Ok,
  stepUp: true,
});

// ---- workshop employees (faces on the shop phone; the wage has its own door) ------------------

export const employeesFaces = defineOp({
  name: 'employees.faces',
  input: z.strictObject({}),
  output: z.array(z.strictObject({ id: Id, displayName: z.string(), facePhotoPath: z.string() })),
  shop: true,
});

export const employeesList = defineOp({
  name: 'employees.list',
  input: z.strictObject({}),
  output: z.array(
    z.strictObject({ id: Id, displayName: z.string(), facePhotoPath: z.string(), userId: Id.nullable(), active: z.boolean() }),
  ),
});

export const employeesSave = defineOp({
  name: 'employees.save',
  input: z.strictObject({
    id: Id.optional(),
    displayName: Name.optional(),
    facePhotoPath: PhotoPath.optional(),
    userId: Id.nullable().optional(),
    active: z.boolean().optional(),
  }),
  output: IdAnswer,
});

/** Hourly cost in centimes (wages.edit). */
export const employeesSetWage = defineOp({
  name: 'employees.set_wage',
  input: z.strictObject({ employeeId: Id, hourlyCostCentimes: z.number().int().min(0).max(100_000_000) }),
  output: Ok,
});

/**
 * 0198 "photo à prendre" (Excel imports, Ali 2026-11-19). employees.edit (who may add the photo). ACTIVE
 * employees of the company still on the neutral silhouette (made with workers.save facePhotoPath
 * PHOTO_PLACEHOLDER_FACE): count = all of them, rows = 500 at most, by name. The Accueil tile reads the count.
 */
export const employeesMissingPhoto = defineOp({
  name: 'employees.missing_photo',
  input: z.strictObject({}),
  output: z.strictObject({
    count: z.number().int().min(0),
    rows: z.array(z.strictObject({ id: Id, displayName: z.string(), workerKind: z.enum(['permanent', 'journalier', 'tacheron']), trade: z.string() })),
  }),
});

export const PEOPLE_OPS = [
  peopleList,
  peopleCreate,
  peopleCreateShop,
  peopleSetActive,
  peopleSetRole,
  peopleResetPin,
  peopleUnlock,
  peopleRename,
  peopleSetFace,
  rolesList,
  rolesAssignable,
  rolesCreate,
  rolesRename,
  rolesSetPermissions,
  rolesSetActive,
  employeesFaces,
  employeesList,
  employeesSave,
  employeesSetWage,
  employeesMissingPhoto,
] as const;
