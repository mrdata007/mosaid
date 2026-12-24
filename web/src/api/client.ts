// callOp(): the one way the app calls the API (plan W3; W-D7: the saved copies of offline/ answer here when nothing else does).
// Input is parsed by the op's schema before sending, the answer by its output schema after.
// 401 no_session -> onSignedOut; 401 pin_required -> ask the PIN (step-up dialog) and retry once.
// 403 account_read_only / account_blocked (the company's plan, 0060) -> onAccountRefused, never retried:
// the shell re-reads plan.status and says it in plain words (toast / red strip / lock page).
// No answer at all (a dropped connection, live 2026-12-14: one bills request ERR_CONNECTION_CLOSED while the others
// worked) -> asked ONCE more after a short pause, only when asking twice cannot do anything twice (replaySafe):
// a read (contract PLAN_READ_OPS), or a write whose input carries a clientEventId the server de-duplicates.
// Never when the browser says it is offline, nor when the caller cancelled, nor for a read that timed out. The screen's "Pas de connexion"
// card then only shows when the second try fails too, or at once when offline.
import { isPlanReadOp, type OpDef, type OpInput, type OpOutput, type z } from '@erp/contract';
import type { OfflineEngine } from '../offline/slot';
import { ApiFailure, failureFromAnswer } from './errors';
import type { Answer, Transport } from './transport';

export interface ClientHooks {
  /** The session is gone: the session context switches to `signed_out`. */
  onSignedOut?: () => void;
  /** Ask the PIN again; resolves true once the API accepted it, false if the person cancelled. */
  requestStepUp?: () => Promise<boolean>;
  /** The company's plan refused the call (read-only: a write; blocked: anything outside the allow-list). */
  onAccountRefused?: (code: AccountCode) => void;
  /** Work without internet (offline/slot.ts): the saved copy of a read when nothing answers; null = not on here. */
  offline?: () => OfflineEngine | null;
}

export interface ClientOptions {
  /** Pause before the one quiet retry after a dropped request (ms). */
  retryDelayMs?: number;
  /** The browser's own view of the network (navigator.onLine): false = offline, never retried. */
  online?: () => boolean;
}

/** Pause before the one quiet retry: long enough for a dropped keep-alive connection to be replaced. */
export const NETWORK_RETRY_DELAY_MS = 800;

/**
 * Sending this op a second time cannot do anything twice: a read (the contract's explicit list), or a write whose
 * parsed input holds a clientEventId (a replay of the same id is answered with the first result, as the contract
 * states for these ops). Any other write is never sent again by itself.
 */
export function replaySafe(op: OpDef, body: unknown): boolean {
  return isPlanReadOp(op.name) || hasEventId(body);
}

function hasEventId(body: unknown): boolean {
  const id = typeof body === 'object' && body !== null ? (body as Record<string, unknown>).clientEventId : undefined;
  return typeof id === 'string' && id !== '';
}

/**
 * Detail of a network failure that callOp already asked a second time (the quiet retry failed too): nothing above it
 * asks again (query.ts shouldRetry), so the screen's card comes after two tries, not six.
 */
export const RETRIED = 'retried';

/** No HTTP answer came back (not: the caller cancelled). */
function droppedRequest(e: unknown): boolean {
  return e instanceof ApiFailure && e.code === 'network' && e.status === 0 && e.detail !== 'cancelled';
}

function browserOnline(): boolean {
  return typeof navigator === 'undefined' || navigator.onLine !== false;
}

function pause(ms: number, signal?: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) {
      reject(new ApiFailure(0, 'network', undefined, 'cancelled'));
      return;
    }
    const done = () => {
      signal?.removeEventListener('abort', stop);
      resolve();
    };
    const timer = setTimeout(done, ms);
    const stop = () => {
      clearTimeout(timer);
      reject(new ApiFailure(0, 'network', undefined, 'cancelled'));
    };
    signal?.addEventListener('abort', stop, { once: true });
  });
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

export function createClient(transport: Transport, hooks: ClientHooks = {}, options: ClientOptions = {}): ApiClient {
  const delay = options.retryDelayMs ?? NETWORK_RETRY_DELAY_MS;
  const online = options.online ?? browserOnline;
  const send = <T extends OpDef>(op: T, body: unknown, signal?: AbortSignal) =>
    request(() => transport.post(opPath(op), body, undefined, signal), op.output, true) as Promise<OpOutput<T>>;
  async function once<T extends OpDef>(op: T, body: unknown, signal?: AbortSignal): Promise<OpOutput<T>> {
    try {
      return await send(op, body, signal);
    } catch (e) {
      if (!droppedRequest(e) || !online() || !replaySafe(op, body)) throw e;
      // a read that timed out is not asked again: a 30 s wait must not become 61 s on a slow server. A keyed write
      // is (the server answers a replay of its clientEventId with the first result).
      if (isPlanReadOp(op.name) && !hasEventId(body) && e instanceof ApiFailure && e.detail === 'timeout') throw e;
      await pause(delay, signal);
      if (!online()) throw e;
      try {
        return await send(op, body, signal);
      } catch (e2) {
        // Already asked twice: marked 'retried' so the query layer (shouldRetry) does not stack its own retries
        // on top (2 x 3 tries with pauses pushed the "Réessayer" card past 5 s). A timeout keeps its detail.
        if (droppedRequest(e2) && (e2 as ApiFailure).detail === undefined) throw new ApiFailure(0, 'network', undefined, RETRIED);
        throw e2;
      }
    }
  }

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
        const ask = () => once(op, body, signal);
        return await (hooks.offline?.()?.through(op.name, body, ask) ?? ask());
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
