// Login routes (POST /v1/auth/*) and the owner's phone operations.
// Secrets made on the phone: 32 random bytes, base64url (43 characters). Session tokens: same shape.
import { z } from 'zod';
import { defineOp } from '../op.js';
import { normalizeContact, normalizeDigits } from '../imports/values.js';

export const Secret = z.string().regex(/^[A-Za-z0-9_-]{43}$/);
export const Pin = z.string().regex(/^[0-9]{6}$/);
/** QR code payload (43 characters). QR only for the pilot (DECISIONS 2026-11-17): typed 8-digit codes are refused. */
export const EnrolCode = z.string().regex(/^[A-Za-z0-9_-]{43}$/);
/** 0791: optional 12-digit typed enrolment code (PWA pairing). */
export const ShortEnrolCode = z.string().transform(normalizeDigits).pipe(z.string().regex(/^[0-9]{12}$/));

// ---- route bodies and answers --------------------------------------------------------------

/** POST /v1/auth/enrol — a new phone redeems a code with the secret it just made. */
export const EnrolBody = z.strictObject({ code: EnrolCode, deviceSecret: Secret });
export const EnrolAnswer = z.strictObject({ deviceId: z.uuid(), needsPin: z.boolean() });

/** POST /v1/auth/pin — choose the PIN (only right after an enrolment). */
export const SetPinBody = z.strictObject({ deviceSecret: Secret, pin: Pin });

/** POST /v1/auth/login — personal phone: device secret + PIN. */
export const LoginBody = z.strictObject({ deviceSecret: Secret, pin: Pin });
export const SessionAnswer = z.strictObject({ token: Secret, expiresInSeconds: z.number().int() });
/** The successful phone reply for clients requesting ?welcome=1. */
export const SessionAnswerWithWelcome = SessionAnswer.extend({ welcomePending: z.boolean().optional() });

/** POST /v1/auth/shop — shop phone: device secret only. */
export const ShopBody = z.strictObject({ deviceSecret: Secret });

/** POST /v1/auth/step-up — PIN again on the current session (Bearer). */
export const StepUpBody = z.strictObject({ pin: Pin });

/** POST /v1/auth/enrolments — owner makes a one-time code (step-up). */
export const CreateEnrolmentBody = z.strictObject({
  forUserId: z.uuid(),
  isShop: z.boolean(),
  label: z.string().trim().min(1).max(60),
  withShortCode: z.boolean().optional(),
});
export const CreateEnrolmentAnswer = z.strictObject({
  enrolmentId: z.uuid(),
  code: EnrolCode,
  expiresInSeconds: z.number().int(),
  shortCode: ShortEnrolCode.optional(),
});

export const OkAnswer = z.strictObject({ ok: z.literal(true) });

// ---- browser routes (POST /v1/web/*, GET /v1/web/session), Plan 4b W-D3 -------------------------
// Same origin as the web app. The device secret and the session token live in httpOnly cookies the
// script cannot read; no body here ever carries one. Every cookie-authenticated request sends the
// header WEB_HEADER: '1' (and the browser's Origin), else 403 bad_origin.

/** Header every browser request sends (lower case, as Node sees it). */
export const WEB_HEADER = 'x-mosaid-web';
/** 0792: self-declared display mode header sent by standalone PWA clients (display only, never a security decision). */
export const STANDALONE_HEADER = 'x-mosaid-display';

/** POST /v1/web/enrol — the browser redeems the one-time code read from the link's #c= fragment. */
export const WebEnrolBody = z.strictObject({ code: EnrolCode });
/** 0791: POST /v1/web/enrol/short — the browser/PWA redeems a typed 12-digit enrolment code. */
export const WebEnrolShortBody = z.strictObject({ code: ShortEnrolCode });
export const WebEnrolAnswer = z.strictObject({ needsPin: z.boolean() });

/** POST /v1/web/pin — choose the PIN (device from the cookie). */
export const WebPinBody = z.strictObject({ pin: Pin });

/** POST /v1/web/login — device cookie + PIN -> session cookie. */
export const WebLoginBody = z.strictObject({ pin: Pin });
export const WebLoginAnswer = z.strictObject({ expiresInSeconds: z.number().int() });

/** GET /v1/web/session — which screen to show; tells the holder of the cookies about himself only. */
/** 0155: 'shared' = this browser is the company's shared shop / site device and nobody is signed in on it. */
/** 0193: 'needs_setup' = the browser an access sheet made; e-mail + own password to choose before the PIN. */
export const WebSessionState = z.enum(['no_device', 'needs_pin', 'signed_out', 'signed_in', 'shared', 'needs_setup']);
export const WebSessionAnswer = z.strictObject({
  state: WebSessionState,
  displayName: z.string().optional(),
  faceFileId: z.uuid().optional(),
  /** 0155: true when signed in on the shared device (the web goes back to the faces when nobody uses it). */
  shared: z.boolean().optional(),
  /** 0772: whether the remembered personal device belongs to an active owner (hides owner recovery link for staff). */
  isOwner: z.boolean().optional(),
});

export const WelcomeRole = z.enum(['owner', 'workshop', 'other']);
export const PwaMode = z.enum(['on', 'off', 'kill']);
/** Successful opted-in bootstrap. Older servers omit optional fields. */
export const WebSessionAnswerWithWelcome = WebSessionAnswer.extend({
  welcomePending: z.boolean().optional(),
  welcomeRole: WelcomeRole.optional(),
  pwa: PwaMode.optional(),
});

// ---- shared device: face tiles + the person's own PIN (0155) -----------------------------------
// A picture to pick from, not face recognition. Only a browser enrolled as the company's shop device
// gets the tiles; the photo is GET /v1/shared-faces/:fileId (device cookie, never cached).

/** Session length of a face login on a shared device (seconds); the web also signs out after SHARED_IDLE_MS without use. */
export const SHARED_SESSION_SECONDS = 30 * 60;
export const SHARED_IDLE_MS = 2 * 60 * 1000;

export const FaceTile = z.strictObject({ userId: z.uuid(), displayName: z.string(), faceFileId: z.uuid() });
/** GET /v1/web/shared/faces */
export const WebFacesAnswer = z.strictObject({ faces: z.array(FaceTile) });
/** POST /v1/web/shared/login — device cookie (shared device) + the chosen person + his PIN -> session cookie. */
export const WebFaceLoginBody = z.strictObject({ userId: z.uuid(), pin: Pin });

// ---- owner recovery (0156): a code to the owner's phone or e-mail, no other admin needed ---------
// POST /v1/web/recovery/start { contact } -> always { ok: true } (a known contact or not); the code
// goes to the owner's phone (SMS) or e-mail; the browser gets an httpOnly recovery cookie (10 min).
// POST /v1/web/recovery/finish { code } (same browser) -> this browser becomes a new device of the
// owner that must choose a new PIN ({ needsPin: true }; then POST /v1/web/pin). 401 invalid_code
// otherwise (5 tries per code). 503 recovery_unavailable when the server has no code sender.

/** A phone number (+212..., or a Moroccan 0X... number) or an e-mail address. */
export const RecoveryContact = z.string().transform(normalizeContact).pipe(z.string().trim().min(5).max(254));
export const WebRecoveryStartBody = z.strictObject({ contact: RecoveryContact });
export const RecoveryCode = z.string().transform(normalizeDigits).pipe(z.string().regex(/^[0-9]{6}$/));
export const WebRecoveryFinishBody = z.strictObject({ code: RecoveryCode });
/**
 * POST /v1/web/recovery/channels -> { sms, email } (no cookie): the channels this server can send codes on.
 * E-mail only (no SMS provider): /recovery/start answers 409 recovery_email_only for a contact that is not
 * an e-mail (whatever the number), and the SMS choice of Paramètres is off.
 */
export const WebRecoveryChannelsAnswer = z.strictObject({ sms: z.boolean(), email: z.boolean() });
/** POST /v1/web/recovery/email/finish (signed-in person; owner only before 0194): the code sent to his e-mail. */
export const WebEmailCheckBody = z.strictObject({ code: RecoveryCode });
/** Lifetime of a recovery code (and of the recovery cookie). */
export const RECOVERY_CODE_SECONDS = 10 * 60;

// ---- password login, access sheets, first-login set-up (0193) ------------------------------------
// The password never opens a session: a right password makes this browser a device of the person
// (device cookie); the 6-digit PIN opens the session (POST /v1/web/login, unchanged). An access sheet
// (temporary password, 7 days, works once) leads to the set-up: e-mail + own password, then the PIN.
// Passwords travel only in these route bodies, never in an op input, a log line or a stored row.

/** Own password: 12 to 128 characters after NFKC; any characters; no composition rule (NIST SP 800-63B-4). */
export const PASSWORD_MIN = 12;
export const PASSWORD_MAX = 128;
/** Days an access sheet's temporary password stays valid (single use). */
export const TEMP_PASSWORD_DAYS = 7;
/** Why a new password is refused (400 weak_password + reason). */
export const PASSWORD_PROBLEMS = ['too_short', 'too_long', 'temporary', 'personal', 'common', 'repeated', 'sequence'] as const;
export const PasswordProblem = z.enum(PASSWORD_PROBLEMS);
/** Typed text, bounded; the API normalises (NFKC) and checks the rules. */
export const PasswordInput = z.string().min(1).max(512);
/** The phone number (+212..., 06...) or the e-mail of the account. */
export const LoginIdentifier = z.string().transform(normalizeContact).pipe(z.string().trim().min(5).max(254));
/** Plain addresses only (the 0157 rule): letters, digits and ._%+- . */
export const SetupEmail = z
  .string()
  .trim()
  .toLowerCase()
  .max(254)
  .regex(/^[a-z0-9._%+-]+@[a-z0-9-]+(\.[a-z0-9-]+)*\.[a-z]{2,}$/);
/** The temporary password as shown on the sheet: 12 Crockford characters (no I, L, O, U), 3 groups. */
export const TemporaryPassword = z.string().regex(/^[0-9A-HJKMNP-TV-Z]{4}-[0-9A-HJKMNP-TV-Z]{4}-[0-9A-HJKMNP-TV-Z]{4}$/);

/** POST /v1/web/password/login — 401 invalid_login for any refusal (unknown, wrong, locked, used, expired). */
export const WebPasswordLoginBody = z.strictObject({ login: LoginIdentifier, password: PasswordInput });
// 'setup_pin' (0691, GA-02): a first activation resumed after a lost browser; this browser may only choose the PIN.
export const WebPasswordLoginAnswer = z.strictObject({ next: z.enum(['setup', 'pin', 'setup_pin']) });
/** POST /v1/web/setup — from the browser the sheet made (device cookie). */
export const WebSetupBody = z.strictObject({ email: SetupEmail, password: PasswordInput });
export const WebPreparedLoginAnswer = z.strictObject({ next: z.enum(['prepare', 'setup', 'pin', 'setup_pin']) });
export const WebActivateBody = WebPasswordLoginBody.extend({ setup: WebSetupBody });
export const WebSetupAnswer = z.strictObject({ needsPin: z.boolean() });
export const WeakPasswordAnswer = z.strictObject({ code: z.literal('weak_password'), reason: PasswordProblem });
/** POST /v1/auth/credentials — owner / users.manage, step-up; the password is in this answer only. */
export const IssueCredentialsBody = z.strictObject({ userId: z.uuid() });
export const IssueCredentialsAnswer = z.strictObject({ login: z.string(), temporaryPassword: TemporaryPassword, expiresAt: z.string() });

// ---- 0194 S4: own e-mail, change password, password reset (built; reset off until a provider) ------
/**
 * POST /v1/web/account/password (session cookie + fresh PIN) -> { ok: true }. 403 wrong_password (counted on
 * the password counters, 5 -> locked), 400 weak_password + reason, 401 pin_required. Other devices keep working.
 */
export const WebAccountPasswordBody = z.strictObject({ current: PasswordInput, next: PasswordInput });
/**
 * POST /v1/web/account/email (session cookie + fresh PIN): the caller's own e-mail. 'recorded' = his, not
 * confirmed yet; 'claim' = another account holds it unconfirmed: it becomes his when he confirms it by code
 * (POST /v1/web/recovery/email/start + /finish); 'same' = already his. 409 email_taken (confirmed elsewhere).
 */
export const WebAccountEmailBody = z.strictObject({ email: SetupEmail });
export const WebAccountEmailAnswer = z.strictObject({ status: z.enum(['recorded', 'claim', 'same']) });
/**
 * POST /v1/web/password/reset/available -> { available }: true only when this server can send e-mail codes
 * (the "Mot de passe oublié ?" link and the e-mail confirmation are shown only then). No cookie needed.
 */
export const WebMailAvailableAnswer = z.strictObject({ available: z.boolean() });
/**
 * POST /v1/web/password/reset/start { contact } -> always { ok: true } (the code goes only to a CONFIRMED
 * e-mail; a phone never gets one); the browser gets an httpOnly reset cookie (10 min).
 * POST /v1/web/password/reset/finish { code, password } (same browser) -> { ok: true }: the new password; the
 * PIN and the devices are untouched (then sign in: password + PIN). 401 invalid_code, 400 weak_password.
 * Both: 503 recovery_unavailable when the server has no code sender.
 */
export const WebPasswordResetStartBody = z.strictObject({ contact: RecoveryContact });
export const WebPasswordResetFinishBody = z.strictObject({ code: RecoveryCode, password: PasswordInput });

/** @deprecated 0193 S2: needs_setup is in WebSessionState now; these names stay for the API's import. */
export const WebSessionStateWithSetup = WebSessionState;
/** @deprecated see WebSessionStateWithSetup. */
export const WebSessionAnswerWithSetup = WebSessionAnswer;

// ---- operations (POST /v1/op/:name) --------------------------------------------------------

export const devicesList = defineOp({
  name: 'devices.list',
  input: z.strictObject({ withApp: z.boolean().optional() }),
  output: z.array(
    z.strictObject({
      id: z.uuid(),
      label: z.string(),
      userId: z.uuid().nullable(),
      displayName: z.string().nullable(),
      isShop: z.boolean(),
      /** 0098: phone | web (browser enrolled from 0098 on; older browsers show 'phone') | shop | connector (an AI assistant's connection). */
      kind: z.enum(['phone', 'web', 'shop', 'connector']),
      enrolledAt: z.string(),
      revokedAt: z.string().nullable(),
      lastSessionAt: z.string().nullable(),
      appSeenAt: z.string().nullable().optional(),
    }),
  ),
});

export const devicesRevoke = defineOp({
  name: 'devices.revoke',
  input: z.strictObject({ deviceId: z.uuid() }),
  output: z.strictObject({ ok: z.literal(true) }),
  stepUp: true,
});

/**
 * 0106, owner / users.manage. Phone codes still usable (not used, not expired, not cancelled). Never the
 * code or anything derived from it. manageable = the caller may cancel it.
 */
export const enrolmentsList = defineOp({
  name: 'enrolments.list',
  input: z.strictObject({}),
  output: z.array(
    z.strictObject({
      id: z.uuid(),
      forUserId: z.uuid(),
      forName: z.string(),
      isShop: z.boolean(),
      label: z.string(),
      createdBy: z.uuid(),
      createdByName: z.string().nullable(),
      createdAt: z.string(),
      expiresAt: z.string(),
      manageable: z.boolean(),
    }),
  ),
});

/**
 * 0106, owner / users.manage covering the person. Withdraws an unused code at once. Already cancelled
 * or expired -> ok (nothing done); already used -> invalid_transition; another company's -> not_found.
 */
export const enrolmentsCancel = defineOp({
  name: 'enrolments.cancel',
  input: z.strictObject({ enrolmentId: z.uuid() }),
  output: z.strictObject({ ok: z.literal(true) }),
});

/** 0790: installable web app (PWA) company switch status. Any member, shop device included. */
export const installAppStatus = defineOp({
  name: 'install_app.status',
  input: z.strictObject({}),
  output: z.strictObject({ available: z.boolean(), on: z.boolean(), isOwner: z.boolean() }),
  shop: true,
});

/** 0790: owner-only toggle for the company's installable web app switch (no step-up PIN). */
export const companySetInstallApp = defineOp({
  name: 'company.set_install_app',
  input: z.strictObject({ on: z.boolean() }),
  output: OkAnswer,
});

export const AUTH_OPS = [devicesList, devicesRevoke, enrolmentsList, enrolmentsCancel, installAppStatus, companySetInstallApp] as const;

// F1: save the signed-in person's language for automatic business emails.
export const WebAccountLanguageBody = z.strictObject({ language: z.enum(['fr', 'ar']) });
