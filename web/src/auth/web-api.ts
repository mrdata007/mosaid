// The browser login routes (plan W-D3). The device secret and the session token are httpOnly cookies set
// by the server: nothing here ever sees, keeps or sends one. Bodies carry only the link code or the PIN.
// Shapes from the contract (W4: contract/src/ops/auth.ts).
import {
  EnrolCode,
  OkAnswer,
  StepUpBody,
  WebEnrolAnswer,
  WebEnrolBody,
  WebLoginAnswer,
  WebLoginBody,
  WebPinBody,
  WebSessionAnswer,
  z,
} from '@erp/contract';
import { request } from '../api/client';
import { ApiFailure } from '../api/errors';
import type { Transport } from '../api/transport';

export type WebSession = z.output<typeof WebSessionAnswer>;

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
