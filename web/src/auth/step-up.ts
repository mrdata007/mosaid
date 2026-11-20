// A non-op call that needs a fresh PIN (0194 account / e-mail check routes): on 401 pin_required, the
// step-up dialog, then the call once more. Cancelled -> the pin_required failure stays.
import { ApiFailure } from '../api/errors';
import type { SessionValue } from './session';

export async function withStepUp<T>(s: Pick<SessionValue, 'requestStepUp'>, call: () => Promise<T>): Promise<T> {
  try {
    return await call();
  } catch (e) {
    if (e instanceof ApiFailure && e.status === 401 && e.code === 'pin_required' && (await s.requestStepUp())) return call();
    throw e;
  }
}
