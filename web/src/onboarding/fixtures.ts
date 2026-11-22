import { onboardingHide, onboardingSetLater, onboardingStatus, type OnboardingStatus, type OnboardingStep } from '@erp/contract';
import { fixture } from '../api/transport';
import { SESSION_PROOF_HEADER } from './eligibility';

export const GUIDE_TEST_PROOF = 'onboarding-test-proof';

export function guideSteps(state: OnboardingStep['state'] = 'open'): OnboardingStep[] {
  return [
    { key: 'company', state, destinations: ['company'] },
    { key: 'data', state, destinations: ['customer', 'supplier', 'item'] },
    { key: 'team', state, destinations: ['team'] },
    { key: 'document', state, destinations: ['quote', 'invoice'] },
    { key: 'phone', state, destinations: ['phone'] },
  ];
}

export function guideServer({ steps = guideSteps(), isOwner = true, hidden: initiallyHidden = false, proof = GUIDE_TEST_PROOF } = {}) {
  let hidden = initiallyHidden;
  const status = (): OnboardingStatus => ({
    steps,
    isOwner,
    hidden,
    done: steps.filter((step) => step.state === 'done').length,
    total: steps.length,
  });
  return [
    {
      op: onboardingStatus,
      answer: () => ({ ...fixture(onboardingStatus, status()).answer({}), headers: new Headers({ [SESSION_PROOF_HEADER]: proof }) }),
    },
    fixture(onboardingSetLater, ({ key, later }) => {
      const step = steps.find((s) => s.key === key);
      if (step && step.state !== 'done') step.state = later ? 'later' : 'open';
      return { ok: true as const };
    }),
    fixture(onboardingHide, () => {
      hidden = true;
      return { ok: true as const };
    }),
  ];
}
