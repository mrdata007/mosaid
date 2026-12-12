// callOp(): the one way the app calls the API (plan W3; W-D7: the phone outbox slots in here later).
// Input is parsed by the op's schema before sending, the answer by its output schema after.
// 401 no_session -> onSignedOut; 401 pin_required -> ask the PIN (step-up dialog) and retry once.
// 403 account_read_only / account_blocked (the company's plan, 0060) -> onAccountRefused, never retried:
// the shell re-reads plan.status and says it in plain words (toast / red strip / lock page).
import type { OpDef, OpInput, OpOutput, z } from '@erp/contract';
import { ApiFailure, failureFromAnswer } from './errors';
import type { Answer, Transport } from './transport';

export interface ClientHooks {
  /** The session is gone: the session context switches to `signed_out`. */
  onSignedOut?: () => void;
  /** Ask the PIN again; resolves true once the API accepted it, false if the person cancelled. */
  requestStepUp?: () => Promise<boolean>;
  /** The company's plan refused the call (read-only: a write; blocked: anything outside the allow-list). */
  onAccountRefused?: (code: AccountCode) => void;
}

/** The two plan refusals (contract errors.ts, 0060). */
export const ACCOUNT_CODES = ['account_read_only', 'account_blocked'] as const;
export type AccountCode = (typeof ACCOUNT_CODES)[number];

export function isAccountRefusal(e: unknown): e is ApiFailure & { code: AccountCode } {
  return e instanceof ApiFailure && e.status === 403 && (ACCOUNT_CODES as readonly string[]).includes(e.code);
}

export interface ApiClient {
  callOp<T extends OpDef>(op: T, input: OpInput<T>, signal?: AbortSignal): Promise<OpOutput<T>>;
  /**
   * A non-op route (e.g. the import upload / chunks): one request, its answer checked by `answer` (no `{ data }`
   * envelope), with the same hooks as callOp — no_session -> signed out, account refusals -> the shell. The PIN
   * is NOT asked here: the caller decides (a chunk loop asks and sends the same chunk again).
   */
  route<S extends z.ZodType>(send: () => Promise<Answer>, answer: S): Promise<z.output<S>>;
}

export function opPath(op: OpDef): string {
  return `/v1/op/${encodeURIComponent(op.name)}`;
}

/**
 * One request, answer checked: no answer -> `network`, non-2xx -> its code, 2xx parsed by `answer`
 * (failure -> `bad_answer`). `envelope`: ops answer `{ data }`, the login routes answer the body itself.
 */
export async function request<S extends z.ZodType>(
  send: () => Promise<Answer>,
  answer: S,
  envelope: boolean,
): Promise<z.output<S>> {
  let res: Answer;
  try {
    res = await send();
  } catch (e) {
    if (e instanceof ApiFailure && e.code === 'network') throw e;
    throw new ApiFailure(0, 'network');
  }
  if (res.status < 200 || res.status > 299) throw failureFromAnswer(res.status, res.body);
  let payload: unknown = res.body;
  if (envelope) {
    const rec = typeof res.body === 'object' && res.body !== null ? (res.body as Record<string, unknown>) : null;
    if (!rec || !('data' in rec)) throw new ApiFailure(res.status, 'bad_answer');
    payload = rec.data;
  }
  const parsed = answer.safeParse(payload);
  if (!parsed.success) throw new ApiFailure(res.status, 'bad_answer');
  return parsed.data;
}

export function createClient(transport: Transport, hooks: ClientHooks = {}): ApiClient {
  const once = <T extends OpDef>(op: T, body: unknown, signal?: AbortSignal) =>
    request(() => transport.post(opPath(op), body, undefined, signal), op.output, true) as Promise<OpOutput<T>>;

  function signedOutIf(e: unknown): void {
    if (e instanceof ApiFailure && e.status === 401 && e.code === 'no_session') hooks.onSignedOut?.();
    if (isAccountRefusal(e)) hooks.onAccountRefused?.(e.code);
  }

  return {
    async route(send, answer) {
      try {
        return await request(send, answer, false);
      } catch (e) {
        signedOutIf(e);
        throw e;
      }
    },
    async callOp(op, input, signal) {
      const parsedInput = op.input.safeParse(input);
      if (!parsedInput.success) throw new ApiFailure(0, 'invalid_input');
      const body: unknown = parsedInput.data;
      try {
        return await once(op, body, signal);
      } catch (e) {
        signedOutIf(e);
        if (!(e instanceof ApiFailure && e.status === 401 && e.code === 'pin_required')) throw e;
        const confirmed = hooks.requestStepUp ? await hooks.requestStepUp() : false;
        if (!confirmed) throw e;
        try {
          return await once(op, body, signal);
        } catch (e2) {
          signedOutIf(e2);
          throw e2;
        }
      }
    },
  };
}
