// callOp(): the one way the app calls the API (plan W3; W-D7: the phone outbox slots in here later).
// Input is parsed by the op's schema before sending, the answer by its output schema after.
// 401 no_session -> onSignedOut; 401 pin_required -> ask the PIN (step-up dialog) and retry once.
import type { OpDef, OpInput, OpOutput } from '@erp/contract';
import { ApiFailure, failureFromAnswer } from './errors';
import type { Answer, Transport } from './transport';

export interface ClientHooks {
  /** The session is gone: the session context switches to `signed_out`. */
  onSignedOut?: () => void;
  /** Ask the PIN again; resolves true once the API accepted it, false if the person cancelled. */
  requestStepUp?: () => Promise<boolean>;
}

export interface ApiClient {
  callOp<T extends OpDef>(op: T, input: OpInput<T>): Promise<OpOutput<T>>;
}

export function opPath(op: OpDef): string {
  return `/v1/op/${encodeURIComponent(op.name)}`;
}

export function createClient(transport: Transport, hooks: ClientHooks = {}): ApiClient {
  async function once<T extends OpDef>(op: T, body: unknown): Promise<OpOutput<T>> {
    let answer: Answer;
    try {
      answer = await transport.post(opPath(op), body);
    } catch {
      throw new ApiFailure(0, 'network');
    }
    if (answer.status < 200 || answer.status > 299) throw failureFromAnswer(answer.status, answer.body);
    const envelope = typeof answer.body === 'object' && answer.body !== null ? (answer.body as Record<string, unknown>) : null;
    if (!envelope || !('data' in envelope)) throw new ApiFailure(answer.status, 'bad_answer');
    const parsed = op.output.safeParse(envelope.data);
    if (!parsed.success) throw new ApiFailure(answer.status, 'bad_answer');
    return parsed.data as OpOutput<T>;
  }

  function signedOutIf(e: unknown): void {
    if (e instanceof ApiFailure && e.status === 401 && e.code === 'no_session') hooks.onSignedOut?.();
  }

  return {
    async callOp(op, input) {
      const parsedInput = op.input.safeParse(input);
      if (!parsedInput.success) throw new ApiFailure(0, 'invalid_input');
      const body: unknown = parsedInput.data;
      try {
        return await once(op, body);
      } catch (e) {
        signedOutIf(e);
        if (!(e instanceof ApiFailure && e.status === 401 && e.code === 'pin_required')) throw e;
        const confirmed = hooks.requestStepUp ? await hooks.requestStepUp() : false;
        if (!confirmed) throw e;
        try {
          return await once(op, body);
        } catch (e2) {
          signedOutIf(e2);
          throw e2;
        }
      }
    },
  };
}
