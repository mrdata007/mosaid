// The browser login routes (plan W-D3). The device secret and the session token are httpOnly cookies set
// by the server: nothing here ever sees, keeps or sends one. Bodies carry only the link code or the PIN.
// Shapes from the contract (W4: contract/src/ops/auth.ts); heavy Zod schemas load lazily for rare auth flows.
import type {
  PasswordProblem,
  WebFacesAnswer,
  WebSessionAnswerWithWelcome,
  z,
} from '@erp/contract';
import { request } from '../api/client';
import { ApiFailure } from '../api/errors';
import { apiBase, type Answer, type Transport } from '../api/transport';
import { takeBootSession } from './session-boot';

export const SESSION_PROOF_HEADER = 'x-mosaid-session-proof';
export type WebSession = z.output<typeof WebSessionAnswerWithWelcome> & { sessionProof: string | null };
export type FaceTile = z.output<typeof WebFacesAnswer>['faces'][number];

/** 0193: 400 weak_password from POST /v1/web/setup, with the rule the new password broke. */
export class WeakPasswordFailure extends ApiFailure {
  constructor(readonly reason: z.output<typeof PasswordProblem>) {
    super(400, 'weak_password');
  }
}

const SESSION_STATES = new Set(['no_device', 'needs_pin', 'signed_out', 'signed_in', 'shared', 'needs_setup']);
const WELCOME_ROLES = new Set(['owner', 'workshop', 'other']);
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const SESSION_KEYS = {
  state: true, displayName: true, faceFileId: true, shared: true, isOwner: true, welcomePending: true, welcomeRole: true, pwa: true,
} satisfies Record<keyof z.output<typeof WebSessionAnswerWithWelcome>, true>;

function parseSessionPayload(payload: unknown): { success: true; data: z.output<typeof WebSessionAnswerWithWelcome> } | { success: false } {
  if (typeof payload !== 'object' || payload === null || Array.isArray(payload)) return { success: false };
  const r = payload as Record<string, unknown>;
  for (const key of Object.keys(r)) if (!Object.hasOwn(SESSION_KEYS, key)) return { success: false };
  if (typeof r.state !== 'string' || !SESSION_STATES.has(r.state)) return { success: false };
  if (r.displayName !== undefined && typeof r.displayName !== 'string') return { success: false };
  if (r.faceFileId !== undefined && (typeof r.faceFileId !== 'string' || !UUID_RE.test(r.faceFileId))) return { success: false };
  if (r.pwa !== undefined && r.pwa !== 'on' && r.pwa !== 'off' && r.pwa !== 'kill') return { success: false };
  if (r.shared !== undefined && typeof r.shared !== 'boolean') return { success: false };
  if (r.isOwner !== undefined && typeof r.isOwner !== 'boolean') return { success: false };
  if (r.welcomePending !== undefined && typeof r.welcomePending !== 'boolean') return { success: false };
  if (r.welcomeRole !== undefined && (typeof r.welcomeRole !== 'string' || !WELCOME_ROLES.has(r.welcomeRole))) return { success: false };
  return { success: true, data: r as z.output<typeof WebSessionAnswerWithWelcome> };
}

const PIN_RE = /^[0-9]{6}$/;
const ENROL_CODE_RE = /^[A-Za-z0-9_-]{43}$/;

const webLoginAnswerValidator = {
  safeParse(payload: unknown): { success: true; data: { expiresInSeconds: number } } | { success: false } {
    if (typeof payload !== 'object' || payload === null || Array.isArray(payload)) return { success: false };
    const r = payload as Record<string, unknown>;
    const keys = Object.keys(r);
    if (keys.length !== 1 || keys[0] !== 'expiresInSeconds' || typeof r.expiresInSeconds !== 'number' || !Number.isInteger(r.expiresInSeconds)) {
      return { success: false };
    }
    return { success: true, data: { expiresInSeconds: r.expiresInSeconds } };
  },
};

const sessionValidator = { safeParse: parseSessionPayload } as unknown as typeof WebSessionAnswerWithWelcome;

/** Body checked before it leaves the browser (a malformed PIN is never sent). */
function body<S extends z.ZodType>(schema: S, value: unknown): z.output<S> {
  const r = schema.safeParse(value);
  if (!r.success) throw new ApiFailure(0, 'invalid_input');
  return r.data;
}

const loadSchemas = () => import('./web-api-schemas');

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
      const session = await request(async () => {
        const answer = await (takeBootSession(t) ?? t.get('/v1/web/session?welcome=1&app=1'));
        sessionProof = answer.headers?.get(SESSION_PROOF_HEADER) ?? null;
        return answer;
      }, sessionValidator, false);
      return { ...session, sessionProof };
    },
    enrol: async (code) => {
      const s = await loadSchemas();
      const b = body(s.WebEnrolBody, { code });
      return request(() => t.post('/v1/web/enrol', b), s.WebEnrolAnswer, false);
    },
    enrolShort: async (code) => {
      const s = await loadSchemas();
      const b = body(s.WebEnrolShortBody, { code: normaliseShortCode(code) });
      return request(() => t.post('/v1/web/enrol/short', b), s.WebEnrolAnswer, false);
    },
    choosePin: async (pin) => {
      const s = await loadSchemas();
      const b = body(s.WebPinBody, { pin });
      await request(() => t.post('/v1/web/pin', b), s.OkAnswer, false);
    },
    login: async (pin) => {
      if (typeof pin !== 'string' || !PIN_RE.test(pin)) throw new ApiFailure(0, 'invalid_input');
      await request(() => t.post('/v1/web/login', { pin }), webLoginAnswerValidator as never, false);
    },
    logout: async () => {
      const s = await loadSchemas();
      await request(() => t.post('/v1/web/logout', {}), s.OkAnswer, false);
    },
    stepUp: async (pin) => {
      const s = await loadSchemas();
      const b = body(s.StepUpBody, { pin });
      await request(() => t.post('/v1/auth/step-up', b), s.OkAnswer, false);
    },
    faces: async () => {
      const s = await loadSchemas();
      return (await request(() => t.get('/v1/web/shared/faces'), s.WebFacesAnswer, false)).faces;
    },
    faceLogin: async (userId, pin) => {
      const s = await loadSchemas();
      const b = body(s.WebFaceLoginBody, { userId, pin });
      await request(() => t.post('/v1/web/shared/login', b), s.WebLoginAnswer, false);
    },
    recoveryStart: async (contact) => {
      const s = await loadSchemas();
      const b = body(s.WebRecoveryStartBody, { contact });
      await request(() => t.post('/v1/web/recovery/start', b), s.OkAnswer, false);
    },
    recoveryChannels: async () => {
      const s = await loadSchemas();
      return request(() => t.post('/v1/web/recovery/channels', {}), s.WebRecoveryChannelsAnswer, false);
    },
    recoveryFinish: async (code) => {
      const s = await loadSchemas();
      const b = body(s.WebRecoveryFinishBody, { code });
      await request(() => t.post('/v1/web/recovery/finish', b), s.WebEnrolAnswer, false);
    },
    emailCheckStart: async () => {
      const s = await loadSchemas();
      await request(() => t.post('/v1/web/recovery/email/start', {}), s.OkAnswer, false);
    },
    emailCheckFinish: async (code) => {
      const s = await loadSchemas();
      const b = body(s.WebEmailCheckBody, { code });
      await request(() => t.post('/v1/web/recovery/email/finish', b), s.OkAnswer, false);
    },
    passwordLogin: async (login, password) => {
      const s = await loadSchemas();
      const b = body(s.WebPasswordLoginBody, { login, password });
      return request(() => t.post('/v1/web/password/login', b, { 'x-mosaid-setup': 'prepare' }), s.WebPreparedLoginAnswer, false);
    },
    activate: async (login, temporary, email, password) => {
      const s = await loadSchemas();
      return withWeak(t, '/v1/web/password/login', body(s.WebActivateBody, { login, password: temporary, setup: { email, password } }), s.WebSetupAnswer, { 'x-mosaid-setup': 'complete' });
    },
    setup: async (email, password) => {
      const s = await loadSchemas();
      return withWeak(t, '/v1/web/setup', body(s.WebSetupBody, { email, password }), s.WebSetupAnswer);
    },
    accountEmail: async (email) => {
      const s = await loadSchemas();
      const b = body(s.WebAccountEmailBody, { email });
      return request(() => t.post('/v1/web/account/email', b), s.WebAccountEmailAnswer, false);
    },
    accountPassword: async (current, next) => {
      const s = await loadSchemas();
      await withWeak(t, '/v1/web/account/password', body(s.WebAccountPasswordBody, { current, next }), s.OkAnswer);
    },
    accountLanguage: async (language) => {
      const s = await loadSchemas();
      const b = body(s.WebAccountLanguageBody, { language });
      await request(() => t.post('/v1/web/account/language', b), s.OkAnswer, false);
    },
    mailAvailable: async () => {
      try {
        const s = await loadSchemas();
        return (await request(() => t.post('/v1/web/password/reset/available', {}), s.WebMailAvailableAnswer, false)).available === true;
      } catch {
        return false; // fail safe: the links stay hidden
      }
    },
    resetStart: async (contact) => {
      const s = await loadSchemas();
      const b = body(s.WebPasswordResetStartBody, { contact });
      await request(() => t.post('/v1/web/password/reset/start', b), s.OkAnswer, false);
    },
    resetFinish: async (code, password) => {
      const s = await loadSchemas();
      await withWeak(t, '/v1/web/password/reset/finish', body(s.WebPasswordResetFinishBody, { code, password }), s.OkAnswer);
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
    const s = await loadSchemas();
    const weak = last.answer?.status === 400 ? s.WeakPasswordAnswer.safeParse(last.answer.body) : null;
    if (weak?.success) throw new WeakPasswordFailure(weak.data.reason);
    throw e;
  }
}

/** Reads `#c=<code>` from the link the admin made (the code never reaches a server log or a Referer). */
export function enrolCodeFromHash(hash: string): string | null {
  const c = new URLSearchParams(hash.replace(/^#/, '')).get('c');
  return c && ENROL_CODE_RE.test(c) ? c : null;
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
