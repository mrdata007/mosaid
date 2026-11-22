import { onboardingStatus, type OnboardingStatus } from '@erp/contract';
import { opPath, request } from '../api/client';
import { ApiFailure } from '../api/errors';
import type { Transport } from '../api/transport';
import { SESSION_PROOF_HEADER } from '../auth/web-api';
export { SESSION_PROOF_HEADER } from '../auth/web-api';

export function showsGuideCard(status: OnboardingStatus): boolean {
  return !status.hidden && status.total > 0 && status.done < status.total;
}

/** A read-only probe also verifies the response belongs to the signed-in UI's session. */
export function fetchGuideStatus(transport: Transport, expectedProof: string | null): Promise<OnboardingStatus> {
  return request(async () => {
    const answer = await transport.post(opPath(onboardingStatus), {});
    const responseProof = answer.headers?.get(SESSION_PROOF_HEADER) ?? null;
    if (answer.status >= 200 && answer.status < 300 && responseProof !== expectedProof) {
      return { status: 409, body: { code: 'stale' } };
    }
    return answer;
  }, onboardingStatus.output, true);
}

export function isStaleGuide(error: unknown): boolean {
  return error instanceof ApiFailure && error.code === 'stale';
}
