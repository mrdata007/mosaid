// Login routes (POST /v1/auth/*) and the owner's phone operations.
// Secrets made on the phone: 32 random bytes, base64url (43 characters). Session tokens: same shape.
import { z } from 'zod';
import { defineOp } from '../op.js';

export const Secret = z.string().regex(/^[A-Za-z0-9_-]{43}$/);
export const Pin = z.string().regex(/^[0-9]{6}$/);
/** QR code payload (43 characters) or the 8 digits read over the phone. */
export const EnrolCode = z.string().regex(/^(?:[0-9]{8}|[A-Za-z0-9_-]{43})$/);

// ---- route bodies and answers --------------------------------------------------------------

/** POST /v1/auth/enrol — a new phone redeems a code with the secret it just made. */
export const EnrolBody = z.strictObject({ code: EnrolCode, deviceSecret: Secret });
export const EnrolAnswer = z.strictObject({ deviceId: z.uuid(), needsPin: z.boolean() });

/** POST /v1/auth/pin — choose the PIN (only right after an enrolment). */
export const SetPinBody = z.strictObject({ deviceSecret: Secret, pin: Pin });

/** POST /v1/auth/login — personal phone: device secret + PIN. */
export const LoginBody = z.strictObject({ deviceSecret: Secret, pin: Pin });
export const SessionAnswer = z.strictObject({ token: Secret, expiresInSeconds: z.number().int() });

/** POST /v1/auth/shop — shop phone: device secret only. */
export const ShopBody = z.strictObject({ deviceSecret: Secret });

/** POST /v1/auth/step-up — PIN again on the current session (Bearer). */
export const StepUpBody = z.strictObject({ pin: Pin });

/** POST /v1/auth/enrolments — owner makes a one-time code (step-up). */
export const CreateEnrolmentBody = z.strictObject({
  forUserId: z.uuid(),
  isShop: z.boolean(),
  label: z.string().trim().min(1).max(60),
  /** 8 digits to read over the phone instead of a QR payload. */
  digits: z.boolean().optional(),
});
export const CreateEnrolmentAnswer = z.strictObject({
  enrolmentId: z.uuid(),
  code: EnrolCode,
  expiresInSeconds: z.number().int(),
});

export const OkAnswer = z.strictObject({ ok: z.literal(true) });

// ---- operations (POST /v1/op/:name) --------------------------------------------------------

export const devicesList = defineOp({
  name: 'devices.list',
  input: z.strictObject({}),
  output: z.array(
    z.strictObject({
      id: z.uuid(),
      label: z.string(),
      userId: z.uuid().nullable(),
      displayName: z.string().nullable(),
      isShop: z.boolean(),
      enrolledAt: z.string(),
      revokedAt: z.string().nullable(),
      lastSessionAt: z.string().nullable(),
    }),
  ),
});

export const devicesRevoke = defineOp({
  name: 'devices.revoke',
  input: z.strictObject({ deviceId: z.uuid() }),
  output: z.strictObject({ ok: z.literal(true) }),
  stepUp: true,
});

export const AUTH_OPS = [devicesList, devicesRevoke] as const;
