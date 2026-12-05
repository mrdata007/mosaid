// The activation LINK (1380; plan-auto-onboarding-2026-12-05 §1 / §5): e-mailed to the person Ali's review created
// the account for. `https://app.mosaid.ma/activer#t=<token>`: the token is 32 random bytes made in the admin program
// (base64url, 43 characters), only its SHA-256 is stored, it sits after the `#` so no server log ever sees it.
//
// Customer API (the person, no session):
//   POST /v1/web/activate/peek { token }          -> { live, company }   marks "opened", consumes nothing
//   POST /v1/web/activate { token, phone }        -> { email, name }         this browser becomes the person's device
//        401 activation_invalid  unknown / used / revoked / expired / five wrong numbers: ONE answer for all of them
//        401 wrong_phone         the number is not the seat's (counted: five wrong kill the link)
//        403 shared_device       a company's shared device never becomes a person's browser
// Admin program (admin role):
//   POST /admin/v1/companies/:id/activation/resend { clientEventId, reason, userId, email? } -> { data: { activation } }
//   GET  /admin/v1/activation?companies=<id>,<id>  (lecture) -> { rows }   status of each seat's latest link
// The token never appears in an admin answer, a journal row or a log: it exists in the mail only.
import { z } from 'zod';
import { AdminPhone, AdminWriteBase } from './admin.js';
import { SetupEmail } from './ops/auth.js';

/** 32 random bytes as base64url. */
export const ActivationToken = z.string().regex(/^[A-Za-z0-9_-]{43}$/);
/** Days a link lives: the access sheet's rule (ADMIN_SHEET_DAYS), no new rule. */
export const ACTIVATION_DAYS = 7;
/** Manual re-sends per seat per 24 hours. */
export const ACTIVATION_RESENDS_PER_DAY = 5;
/** Wrong phone numbers a link survives (the fifth kills it). */
export const ACTIVATION_PHONE_TRIES = 5;

export const WebActivationPeekBody = z.strictObject({ token: ActivationToken });
/** The company's name only when the link is alive; a dead link says nothing else. */
export const WebActivationPeekAnswer = z.strictObject({ live: z.boolean(), company: z.string().nullable() });
/** The phone as the person types it (06.., +212.., Arabic-Indic digits): normalised to E.164 like the admin seat's. */
export const WebActivationBody = z.strictObject({ token: ActivationToken, phone: AdminPhone });
/** The address the link was mailed to (shown prefilled in the set-up; he may change it) and his name (the greeting). */
export const WebActivationAnswer = z.strictObject({ email: z.string(), name: z.string() });

/** What the admin screens show for a seat's latest link (from our own records, no tracking pixel). */
/** 'queued' = written to the outbox, the sender has not answered yet (a row older than 30 minutes counts as not sent). */
export const ACTIVATION_STATUSES = ['queued', 'not_sent', 'sent', 'opened', 'activated', 'expired', 'sheet'] as const;
export const ActivationStatus = z.enum(ACTIVATION_STATUSES);

export const AdminActivationRow = z.strictObject({
  companyId: z.uuid(),
  userId: z.uuid(),
  personName: z.string(),
  isOwner: z.boolean(),
  kind: z.enum(['first', 'resend', 'r1', 'r2']),
  status: ActivationStatus,
  createdAt: z.string(),
  sentAt: z.string().nullable(),
  openedAt: z.string().nullable(),
  usedAt: z.string().nullable(),
  expiresAt: z.string(),
  /** The mail was refused or never left (the screen says "non envoyé"). */
  sendFailed: z.boolean(),
  /** "k***@exemple.ma": where it went, never the whole address. */
  emailMasked: z.string(),
  /** The person finished his set-up (a PIN or a permanent password exists). */
  setupDone: z.boolean(),
  resendsToday: z.number().int(),
  /** "Renvoyer le lien" is possible (the set-up is not finished and no access sheet is valid). */
  canResend: z.boolean(),
});
export const AdminActivationQuery = z.strictObject({
  companies: z
    .string()
    .max(100 * 37)
    .default('')
    .transform((s) => s.split(',').filter((x) => x !== ''))
    .pipe(z.array(z.uuid()).max(100)),
});
export const AdminActivationAnswer = z.strictObject({ rows: z.array(AdminActivationRow) });

/** The link as the admin program tells the screen about it (never the token or the whole address). */
export const AdminActivationOut = z.strictObject({
  status: ActivationStatus,
  expiresAt: z.string(),
  sentAt: z.string().nullable(),
  emailMasked: z.string(),
  /** The mail did not leave (a re-send or the access sheet is the way on). */
  sendFailed: z.boolean(),
});

/** POST /admin/v1/companies/:id/activation/resend — a new link, the old one dies. email = a corrected address. */
export const AdminResendActivationBody = AdminWriteBase.extend({ userId: z.uuid(), email: SetupEmail.optional() });
export const AdminResendActivationAnswer = z.strictObject({
  data: z.strictObject({ companyId: z.uuid(), userId: z.uuid(), activation: AdminActivationOut.nullable() }),
});
