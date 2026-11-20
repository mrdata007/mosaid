// The browser login routes (plan W-D3). The device secret and the session token are httpOnly cookies set
// by the server: nothing here ever sees, keeps or sends one. Bodies carry only the link code or the PIN.
// Shapes from the contract (W4: contract/src/ops/auth.ts).
import {
  EnrolCode,
  OkAnswer,
  StepUpBody,
  WebEnrolAnswer,
  WebEnrolBody,
  WebFaceLoginBody,
  WebFacesAnswer,
  WebLoginAnswer,
  WebLoginBody,
  WebEmailCheckBody,
  WebPinBody,
  WebRecoveryFinishBody,
  WebRecoveryStartBody,
  WebSessionAnswer,
  z,
} from '@erp/contract';
import { request } from '../api/client';
import { ApiFailure } from '../api/errors';
import { apiBase, type Transport } from '../api/transport';

export type WebSession = z.output<typeof WebSessionAnswer>;
export type FaceTile = z.output<typeof WebFacesAnswer>['faces'][number];

/** Body checked before it leaves the browser (a malformed PIN is never sent). */
function body<S extends z.ZodType>(schema: S, value: unknown): z.output<S> {
  const r = schema.safeParse(value);
  if (!r.success) throw new ApiFailure(0, 'invalid_input');
  return r.data;
}

export interface AuthApi {
  session(): Promise<WebSession>;
  enrol(code: string): Promise<{ needsPin: boolean }>;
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
  /** 0156 owner recovery: the code, in the same browser -> this browser must choose a new PIN. */
  recoveryFinish(code: string): Promise<void>;
  /** 0156 signed-in owner: a code to his new recovery e-mail, then the code typed back (verifies it). */
  emailCheckStart(): Promise<void>;
  emailCheckFinish(code: string): Promise<void>;
}

/** A tile's photo on the shared device (device cookie; an <img> loads it, never cached). */
export function sharedFaceUrl(fileId: string): string {
  return `${apiBase()}/v1/shared-faces/${encodeURIComponent(fileId)}`;
}

export function authApi(t: Transport): AuthApi {
  return {
    session: () => request(() => t.get('/v1/web/session'), WebSessionAnswer, false),
    enrol: (code) => {
      const b = body(WebEnrolBody, { code });
      return request(() => t.post('/v1/web/enrol', b), WebEnrolAnswer, false);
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
  };
}

/** Reads `#c=<code>` from the link the admin made (the code never reaches a server log or a Referer). */
export function enrolCodeFromHash(hash: string): string | null {
  const c = new URLSearchParams(hash.replace(/^#/, '')).get('c');
  return c && EnrolCode.safeParse(c).success ? c : null;
}

export function hasEnrolHash(hash: string): boolean {
  return new URLSearchParams(hash.replace(/^#/, '')).has('c');
}
