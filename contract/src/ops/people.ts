// People and roles (Plan 4 Task 4 + delegated admin users.manage), and the workshop employees.
// Who may call what is decided by the database: people.* for the owner or a users.manage holder
// (never on an owner, never a role or a person holding a code the holder lacks), roles.* editing
// for the owner only. Changes to people or roles ask for the PIN again (stepUp),
// except renaming a person or a role (no PIN since the 2026-12-04 PIN reduction).
import { z } from 'zod';
import { defineOp } from '../op.js';
import { normalizeDigits } from '../imports/values.js';
import { Id, IdAnswer, Name, Ok, PhotoPath } from './common.js';

export const Phone = z.string().transform(normalizeDigits).pipe(z.string().regex(/^\+[1-9][0-9]{7,14}$/));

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
      /** 0156: a timed lock still running: whole minutes left (people.unlock_now ends it). Null otherwise. */
      lockMinutesLeft: z.number().int().positive().nullable(),
      /** 0193: has a password of his own (set-up done). */
      hasPassword: z.boolean(),
      /** 0193: an access sheet not used yet: its end (ISO). Null otherwise. */
      invitedUntil: z.string().nullable(),
      /** 0210: a password lock still running: whole minutes left (people.unlock_password ends it). Null otherwise. */
      pwLockMinutesLeft: z.number().int().positive().nullable(),
    }),
  ),
});

export const peopleCreate = defineOp({
  name: 'people.create',
  input: z.strictObject({ displayName: Name, phone: Phone, roleId: Id, facePhotoPath: PhotoPath.nullable().optional().default(null) }),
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
 * 0156. End a running TIMED lock early (a worker after 5 wrong PINs); the PIN is kept. Same limits as
 * people.unlock. A lock until unlocked (owner, admin) is people.unlock. Again = wasLocked false.
 * 1580: + other_company (a person of two companies is Mosaid support's) and quota_exceeded (409: already 3 early
 * unlocks of this person in 24 hours; wait for the lock to end or reset the PIN).
 */
export const peopleUnlockNow = defineOp({
  name: 'people.unlock_now',
  input: z.strictObject({ userId: Id }),
  output: z.strictObject({ wasLocked: z.boolean() }),
  stepUp: true,
});

/**
 * 0210. End a running PASSWORD lock early ("Débloquer le mot de passe": wrong passwords on a new browser,
 * a stranger's tries included). Password, PIN, devices and sessions are kept; the next lock is longer.
 * Same limits as people.unlock + other_company (a person of two companies is Mosaid support's).
 * Again = wasLocked false.
 */
export const peopleUnlockPassword = defineOp({
  name: 'people.unlock_password',
  input: z.strictObject({ userId: Id }),
  output: z.strictObject({ wasLocked: z.boolean() }),
  stepUp: true,
});

// ---- 0156: notices for the owner and the admins (each lock-out, an owner's recovery) ----------------

// 0193: + account_activated (an access sheet used), new_browser (a browser confirmed by its first PIN),
// password_locked (lockMinutes set), password_changed (S4).
// 0194 S4: + email_cleared (the person's own: another account confirmed the address he had typed; he is
// asked for another one). Since 0194 a person also sees the notices about himself.
export const NoticeKind = z.enum([
  'member_locked',
  'owner_recovered',
  'recovery_email_set',
  'recovery_channel_set',
  'account_activated',
  'new_browser',
  'password_locked',
  'password_changed',
  'email_cleared',
  // 0691 GA-02: a first sign-in resumed at the PIN step in a new browser (password saved, no PIN yet)
  'pin_setup_resumed',
  'issued_paper_rejected',
  // 1086: owner transfer initiated (owner tamper alarm), requested (nominee), cancelled, or completed
  'owner_transfer_initiated',
  'owner_transfer_requested',
  'owner_transfer_cancelled',
  'owner_transferred',
]);
/** The caller's own last 30 notices (60 days), newest first. Only owners and admins ever have any. */
export const noticesMine = defineOp({
  name: 'notices.mine',
  input: z.strictObject({}),
  output: z.array(
    z.strictObject({
      id: Id,
      kind: NoticeKind,
      subjectUserId: Id,
      subjectName: z.string(),
      /** member_locked / password_locked: minutes of a timed lock; null = locked until unlocked. */
      lockMinutes: z.number().int().positive().nullable(),
      createdAt: z.string(),
      read: z.boolean(),
    }),
  ),
});
/** Marks the caller's own notices read (all of them when ids is absent). Again = nothing more. */
export const noticesRead = defineOp({
  name: 'notices.read',
  input: z.strictObject({ ids: z.array(Id).max(100).optional() }),
  output: z.strictObject({ count: z.number().int() }),
});
/**
 * 0194 (plan §6): for an OWNER within 30 days of activating his seat (first access sheet used): who else holds
 * an admin role in his company (owner or users.manage) and since when. Anyone else: empty.
 */
export const noticesOwnerAdmins = defineOp({
  name: 'notices.owner_admins',
  input: z.strictObject({}),
  output: z.array(z.strictObject({ userId: Id, displayName: z.string(), roleName: z.string(), isOwner: z.boolean(), since: z.string() })),
});
/**
 * 0194 (plan §6): for the owner / admins of the company: its owners who have not activated their seat 30 days or
 * more after they joined ("le propriétaire n'a pas encore activé son compte"). Anyone else: empty.
 */
export const noticesOwnerNotActivated = defineOp({
  name: 'notices.owner_not_activated',
  input: z.strictObject({}),
  output: z.array(z.strictObject({ ownerUserId: Id, ownerName: z.string(), memberSince: z.string() })),
});

// ---- 0194 S4: the caller's own account -------------------------------------------------------------

/**
 * His own e-mail (null = none), whether it is confirmed, an address he claimed that another account holds
 * unconfirmed (it becomes his once he confirms it by code), and whether he has a password of his own.
 * Changes: POST /v1/web/account/email, /v1/web/account/password (routes, not ops: PIN again, no plan gate).
 */
export const accountGet = defineOp({
  name: 'account.get',
  input: z.strictObject({}),
  output: z.strictObject({ email: z.string().nullable(), emailVerified: z.boolean(), emailClaim: z.string().nullable(), hasPassword: z.boolean() }),
});

// ---- 0156: the owner's recovery contacts (his own) ---------------------------------------------------

/** The owner's own recovery contacts: the phone (last 4 digits) and the e-mail (used only once verified). Owner only (403 forbidden_role). */
export const recoveryGet = defineOp({
  name: 'recovery.get',
  input: z.strictObject({}),
  output: z.strictObject({ phoneTail: z.string().nullable(), email: z.string().nullable(), emailVerified: z.boolean(), channel: z.enum(['sms', 'email']) }),
});
/**
 * 0157. Where the recovery code goes: 'sms' (the account's phone) or 'email' (a verified e-mail only:
 * 409 email_unverified). PIN again. A change is a notice to the other owners and admins.
 */
export const recoverySetChannel = defineOp({
  name: 'recovery.set_channel',
  input: z.strictObject({ channel: z.enum(['sms', 'email']) }),
  output: Ok,
  stepUp: true,
});
export const RecoveryEmail = z
  .string()
  .trim()
  .toLowerCase()
  .max(254)
  .regex(/^[a-z0-9._%+-]+@[a-z0-9-]+(\.[a-z0-9-]+)*\.[a-z]{2,}$/);
/**
 * The owner sets (or clears: null) the e-mail his recovery code may go to. 409 email_taken. A new e-mail is
 * used only after POST /v1/web/recovery/email/start + /finish (a code sent to it, typed back).
 */
export const recoverySetEmail = defineOp({
  name: 'recovery.set_email',
  input: z.strictObject({ email: RecoveryEmail.nullable() }),
  output: Ok,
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

// ---- 1086: owner transfer (PIN + new-owner confirmation) --------------------------------------------

export const OwnerTransferView = z.strictObject({
  id: Id,
  fromUserId: Id,
  fromName: z.string(),
  toUserId: Id,
  toName: z.string(),
  demoteRoleId: Id,
  demoteRoleName: z.string(),
  createdAt: z.string(),
  expiresAt: z.string(),
  canConfirm: z.boolean(),
  canCancel: z.boolean(),
});

/** Current pending owner transfer (only visible to the current owner or the proposed new owner). */
export const ownerTransferGet = defineOp({
  name: 'company.owner_transfer_get',
  input: z.strictObject({}),
  output: OwnerTransferView.nullable(),
});

/** Owner only (fresh PIN): initiate a transfer of ownership to an active non-shop member, naming the owner's new role. */
export const ownerTransferRequest = defineOp({
  name: 'company.owner_transfer_request',
  input: z.strictObject({ toUserId: Id, demoteRoleId: Id }),
  output: IdAnswer,
  stepUp: true,
});

/** Proposed new owner only (fresh PIN): confirm ownership transfer, atomically swapping roles in one statement. */
export const ownerTransferConfirm = defineOp({
  name: 'company.owner_transfer_confirm',
  input: z.strictObject({ transferId: Id }),
  output: Ok,
  stepUp: true,
});

/** Owner only (no PIN since the 2026-12-04 PIN reduction: the safe direction): cancel a pending ownership transfer before the nominee confirms. */
export const ownerTransferCancel = defineOp({
  name: 'company.owner_transfer_cancel',
  input: z.strictObject({ transferId: Id }),
  output: Ok,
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
  output: z.array(z.strictObject({ id: Id, displayName: z.string(), facePhotoPath: z.string(), isSelf: z.boolean().optional() })),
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
  stepUp: true,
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
  peopleUnlockNow,
  peopleUnlockPassword,
  noticesMine,
  noticesRead,
  noticesOwnerAdmins,
  noticesOwnerNotActivated,
  accountGet,
  recoveryGet,
  recoverySetEmail,
  recoverySetChannel,
  peopleRename,
  peopleSetFace,
  ownerTransferGet,
  ownerTransferRequest,
  ownerTransferConfirm,
  ownerTransferCancel,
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
