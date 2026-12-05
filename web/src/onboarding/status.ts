import { onboardingHide, onboardingSetLater, onboardingStatus, type OnboardingStatus, type OpInput } from '@erp/contract';
import { opPath, request } from '../api/client';
import type { Transport } from '../api/transport';
import { fetchGuideStatus, isStaleGuide, SESSION_PROOF_HEADER } from './eligibility';

const STEP_KEYS = ['industry', 'company', 'data', 'team', 'document', 'phone'] as const;
const hides = new WeakMap<object, Promise<unknown>>();
const sessionKeys = new WeakMap<object, number>();
let nextSession = 0;

export function guideStatusKey(identity: object | null, permissions: ReadonlySet<string>, observation: 'observe' | 'probe') {
  let session: number | undefined;
  if (identity) {
    session = sessionKeys.get(identity);
    if (session === undefined) {
      session = ++nextSession;
      sessionKeys.set(identity, session);
    }
  }
  return [onboardingStatus.name, session, observation, [...permissions].sort()] as const;
}

export function shouldDismiss(status: OnboardingStatus): boolean {
  return status.isOwner && !status.hidden && status.done === STEP_KEYS.length && status.total === STEP_KEYS.length &&
    status.steps.length === STEP_KEYS.length && STEP_KEYS.every((key) => status.steps.some((step) => step.key === key && step.state === 'done'));
}

/** The server compares the proof to the cookie it actually received, including after a login in another tab. */
export async function hideGuide(transport: Transport, identity: object, observedProof: string, isCurrent: () => boolean): Promise<void> {
  if (!isCurrent()) return;
  if (!hides.has(identity)) {
    const send = () => transport.post(opPath(onboardingHide), {}, { [SESSION_PROOF_HEADER]: observedProof });
    hides.set(identity, request(send, onboardingHide.output, true).catch((error: unknown) => {
      hides.delete(identity);
      throw error;
    }));
  }
  await hides.get(identity);
}

export function setGuideLater(transport: Transport, observedProof: string, input: OpInput<typeof onboardingSetLater>) {
  const send = () => transport.post(opPath(onboardingSetLater), input, { [SESSION_PROOF_HEADER]: observedProof });
  return request(send, onboardingSetLater.output, true);
}

/** Observe fresh server status before making the permanent owner-only dismissal. */
export async function readGuideStatus(
  transport: Transport,
  identity: object,
  expectedProof: string | null,
  isCurrent: () => boolean,
): Promise<OnboardingStatus> {
  const status = await fetchGuideStatus(transport, expectedProof);
  if (!expectedProof || !isCurrent() || !shouldDismiss(status)) return status;
  try {
    await hideGuide(transport, identity, expectedProof, isCurrent);
  } catch (error) {
    // A transient write error leaves the live status usable. The next observation can retry.
    if (isStaleGuide(error)) throw error;
    return status;
  }
  const dismissed = { ...status, hidden: true };
  if (!isCurrent()) return dismissed;
  return fetchGuideStatus(transport, expectedProof).catch((error: unknown) => {
    if (isStaleGuide(error)) throw error;
    return dismissed;
  });
}
