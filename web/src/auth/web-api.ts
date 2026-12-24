// The browser login routes (plan W-D3). The device secret and the session token are httpOnly cookies set
// by the server: nothing here ever sees, keeps or sends one. Bodies carry only the link code or the PIN.
// Shapes from the contract (W4: contract/src/ops/auth.ts).
import {
  ActivationToken,
  EnrolCode,
  OkAnswer,
  StepUpBody,
  WebEnrolAnswer,
  WebEnrolBody,
  WebEnrolShortBody,
  WebFaceLoginBody,
  WebFacesAnswer,
  WebLoginAnswer,
  WebLoginBody,
  WebEmailCheckBody,
  WebPinBody,
  WebRecoveryChannelsAnswer,
  WebRecoveryFinishBody,
  WebRecoveryStartBody,
  WebPreparedLoginAnswer,
  WebActivateBody,
  WebPasswordLoginBody,
  WebSessionAnswerWithWelcome,
  WebSetupAnswer,
  WebSetupBody,
  WeakPasswordAnswer,
  WebAccountEmailAnswer,
  WebAccountEmailBody,
  WebAccountLanguageBody,
  WebAccountPasswordBody,
  WebMailAvailableAnswer,
  WebPasswordResetFinishBody,
  WebPasswordResetStartBody,
  type PasswordProblem,
  z,
} from '@erp/contract';
import { request } from '../api/client';
import { ApiFailure } from '../api/errors';
import { apiBase, type Answer, type Transport } from '../api/transport';

export const SESSION_PROOF_HEADER = 'x-mosaid-session-proof';
/** 1618: an opaque key of the signed-in person, sent only where Mosaid may work without internet (offline/engine.ts). */
export const PERSON_KEY_HEADER = 'x-mosaid-person-key';
export type WebSession = z.output<typeof WebSessionAnswerWithWelcome> & { sessionProof: string | null; personKey: string | null };
export type FaceTile = z.output<typeof WebFacesAnswer>['faces'][number];

/** 0193: 400 weak_password from POST /v1/web/setup, with the rule the new password broke. */
export class WeakPasswordFailure extends ApiFailure {
  constructor(readonly reason: z.output<typeof PasswordProblem>) {
    super(400, 'weak_password');
  }
}

/** Body checked before it leaves the browser (a malformed PIN is never sent). */
function body<S extends z.ZodType>(schema: S, value: unknown): z.output<S> {
  const r = schema.safeParse(value);
  if (!r.success) throw new ApiFailure(0, 'invalid_input');
  return r.data;
}

export interface AuthApi {
  session(): Promise<WebSession>;
  enrol(code: string): Promise<{ needsPin: boolean }>;
  /** 0791: redeem a 12-digit typed enrolment code (Arabic-Indic digits and separators normalised). */
  enrolShort(code: string): Promise<{ needsPin: boolean }>;
  choosePin(pin: string): Promise<void>;
  login(pin: string): Promise<void>;
  logout(): Promise<void>;
  stepUp(pin: string): Promise<void>;
  /** 0155 shared device: the faces of the people who may sign in here. */
  faces(): Promise<FaceTile[]>;
  /** 0155 shared device: the tapped person's own PIN. */
  faceLogin(userId: string, pin: string): Promise<void>;
  /** 0156 owner recovery: a code to the owner's phone or e-mail (same answer for any contact). */
  recoveryStart(contact: string): Promise<void>;
  /** The channels this server can send recovery codes on (e-mail only: no SMS provider). */
  recoveryChannels(): Promise<{ sms: boolean; email: boolean }>;
  /** 0156 owner recovery: the code, in the same browser -> this browser must choose a new PIN. */
  recoveryFinish(code: string): Promise<void>;
  /** 0156 signed-in owner: a code to his new recovery e-mail, then the code typed back (verifies it). */
  emailCheckStart(): Promise<void>;
  emailCheckFinish(code: string): Promise<void>;
  /**
   * 0193: identifier + password -> this browser becomes the person's device; then 'setup' (access sheet) or 'pin'.
   * 0691 'setup_pin': a first activation resumed after a lost browser (password saved, no PIN yet): choose the PIN.
   */
  passwordLogin(login: string, password: string): Promise<{ next: 'prepare' | 'setup' | 'pin' | 'setup_pin' }>;
  activate(login: string, temporary: string, email: string, password: string): Promise<{ needsPin: boolean }>;
  /** 0193 first connection (browser of an access sheet): e-mail + own password. WeakPasswordFailure on a refused password. */
  setup(email: string, password: string): Promise<{ needsPin: boolean }>;
  /** 0194 signed in, PIN fresh (401 pin_required otherwise): his own e-mail. */
  accountEmail(email: string): Promise<{ status: 'recorded' | 'claim' | 'same' }>;
  /** 0194 signed in, PIN fresh: change his password. 403 wrong_password; WeakPasswordFailure. */
  accountPassword(current: string, next: string): Promise<void>;
  accountLanguage(language: 'fr' | 'ar'): Promise<void>;
  /** 0194: whether this server sends e-mail codes (reset, confirmation). Anything but a clear yes = false. */
  mailAvailable(): Promise<boolean>;
  /** 0194 password reset: a code to the CONFIRMED e-mail behind the contact (same answer for any contact). */
  resetStart(contact: string): Promise<void>;
  /** 0194 password reset: the code (same browser) + the new password. WeakPasswordFailure on a refused password. */
  resetFinish(code: string, password: string): Promise<void>;
}

/** A tile's photo on the shared device (device cookie; an <img> loads it, never cached). */
export function sharedFaceUrl(fileId: string): string {
  return `${apiBase()}/v1/shared-faces/${encodeURIComponent(fileId)}`;
}

export function authApi(t: Transport): AuthApi {
  return {
    session: async () => {
      let sessionProof: string | null = null;
      let personKey: string | null = null;
      const session = await request(async () => {
        const answer = await t.get('/v1/web/session?welcome=1&app=1');
        sessionProof = answer.headers?.get(SESSION_PROOF_HEADER) ?? null;
        personKey = answer.headers?.get(PERSON_KEY_HEADER) ?? null;
        return answer;
      }, WebSessionAnswerWithWelcome, false);
      return { ...session, sessionProof, personKey };
    },
    enrol: (code) => {
      const b = body(WebEnrolBody, { code });
      return request(() => t.post('/v1/web/enrol', b), WebEnrolAnswer, false);
    },
    enrolShort: async (code) => {
      const b = body(WebEnrolShortBody, { code: normaliseShortCode(code) });
      return request(() => t.post('/v1/web/enrol/short', b), WebEnrolAnswer, false);
    },
    choosePin: async (pin) => {
      const b = body(WebPinBody, { pin });
      await request(() => t.post('/v1/web/pin', b), OkAnswer, false);
    },
    login: async (pin) => {
      const b = body(WebLoginBody, { pin });
      await request(() => t.post('/v1/web/login', b), WebLoginAnswer, false);
    },
    logout: async () => {
      await request(() => t.post('/v1/web/logout', {}), OkAnswer, false);
    },
    stepUp: async (pin) => {
      const b = body(StepUpBody, { pin });
      await request(() => t.post('/v1/auth/step-up', b), OkAnswer, false);
    },
    faces: async () => (await request(() => t.get('/v1/web/shared/faces'), WebFacesAnswer, false)).faces,
    faceLogin: async (userId, pin) => {
      const b = body(WebFaceLoginBody, { userId, pin });
      await request(() => t.post('/v1/web/shared/login', b), WebLoginAnswer, false);
    },
    recoveryStart: async (contact) => {
      const b = body(WebRecoveryStartBody, { contact });
      await request(() => t.post('/v1/web/recovery/start', b), OkAnswer, false);
    },
    recoveryChannels: () => request(() => t.post('/v1/web/recovery/channels', {}), WebRecoveryChannelsAnswer, false),
    recoveryFinish: async (code) => {
      const b = body(WebRecoveryFinishBody, { code });
      await request(() => t.post('/v1/web/recovery/finish', b), WebEnrolAnswer, false);
    },
    emailCheckStart: async () => {
      await request(() => t.post('/v1/web/recovery/email/start', {}), OkAnswer, false);
    },
    emailCheckFinish: async (code) => {
      const b = body(WebEmailCheckBody, { code });
      await request(() => t.post('/v1/web/recovery/email/finish', b), OkAnswer, false);
    },
    passwordLogin: (login, password) => {
      const b = body(WebPasswordLoginBody, { login, password });
      return request(() => t.post('/v1/web/password/login', b, { 'x-mosaid-setup': 'prepare' }), WebPreparedLoginAnswer, false);
    },
    activate: (login, temporary, email, password) => withWeak(t, '/v1/web/password/login',
      body(WebActivateBody, { login, password: temporary, setup: { email, password } }), WebSetupAnswer, { 'x-mosaid-setup': 'complete' }),
    setup: (email, password) => withWeak(t, '/v1/web/setup', body(WebSetupBody, { email, password }), WebSetupAnswer),
    accountEmail: (email) => {
      const b = body(WebAccountEmailBody, { email });
      return request(() => t.post('/v1/web/account/email', b), WebAccountEmailAnswer, false);
    },
    accountPassword: async (current, next) => {
      await withWeak(t, '/v1/web/account/password', body(WebAccountPasswordBody, { current, next }), OkAnswer);
    },
    accountLanguage: async (language) => {
      const b = body(WebAccountLanguageBody, { language });
      await request(() => t.post('/v1/web/account/language', b), OkAnswer, false);
    },
    mailAvailable: async () => {
      try {
        return (await request(() => t.post('/v1/web/password/reset/available', {}), WebMailAvailableAnswer, false)).available === true;
      } catch {
        return false; // fail safe: the links stay hidden
      }
    },
    resetStart: async (contact) => {
      const b = body(WebPasswordResetStartBody, { contact });
      await request(() => t.post('/v1/web/password/reset/start', b), OkAnswer, false);
    },
    resetFinish: async (code, password) => {
      await withWeak(t, '/v1/web/password/reset/finish', body(WebPasswordResetFinishBody, { code, password }), OkAnswer);
    },
  };
}

/** A POST whose 400 weak_password carries the broken rule beside the code (contract WeakPasswordAnswer). */
async function withWeak<S extends z.ZodType>(t: Transport, path: string, b: unknown, answer: S, headers?: Record<string, string>): Promise<z.output<S>> {
  const last: { answer?: Answer } = {};
  try {
    return await request(async () => (last.answer = await t.post(path, b, headers)), answer, false);
  } catch (e) {
    // the broken rule travels beside the code; anything else stays as it is
    const weak = last.answer?.status === 400 ? WeakPasswordAnswer.safeParse(last.answer.body) : null;
    if (weak?.success) throw new WeakPasswordFailure(weak.data.reason);
    throw e;
  }
}

/** Reads `#c=<code>` from the link the admin made (the code never reaches a server log or a Referer). */
export function enrolCodeFromHash(hash: string): string | null {
  const c = new URLSearchParams(hash.replace(/^#/, '')).get('c');
  return c && EnrolCode.safeParse(c).success ? c : null;
}

/** 1380: the activation token of `#t=<token>` (43 base64url characters), else null. */
export function activationTokenFromHash(hash: string): string | null {
  const t = new URLSearchParams(hash.replace(/^#/, '')).get('t');
  return t && ActivationToken.safeParse(t).success ? t : null;
}

/** 1380: the e-mailed link: the page `/activer` with a `#t=` in its address (any value: a bad one shows "lien expiré"). */
export function hasActivationHash(loc: { pathname: string; hash: string }): boolean {
  return /^\/activer\/?$/.test(loc.pathname) && new URLSearchParams(loc.hash.replace(/^#/, '')).has('t');
}

export function hasEnrolHash(hash: string): boolean {
  return new URLSearchParams(hash.replace(/^#/, '')).has('c');
}

/**
 * Normalises a typed 12-digit enrolment code: converts Arabic-Indic (U+0660–U+0669) and
 * Extended Arabic-Indic (U+06F0–U+06F9) digits to ASCII 0–9 and strips whitespace, hyphens,
 * and directional marks.
 */
export function normaliseShortCode(raw: string): string {
  return raw
    .replace(/[\u0660-\u0669]/g, (d) => String(d.charCodeAt(0) - 0x0660))
    .replace(/[\u06F0-\u06F9]/g, (d) => String(d.charCodeAt(0) - 0x06f0))
    .replace(/[\s\-\u200E\u200F\u202A-\u202E\u2066-\u2069]+/g, '');
}
