import {
  companyIndustryGet, companySetIndustry, onboardingHide, onboardingSetLater, onboardingStatus,
  type CompanyIndustry, type OnboardingStatus, type OnboardingStep, type OpOutput,
} from '@erp/contract';
import { fixture } from '../api/transport';
import { SESSION_PROOF_HEADER } from './eligibility';

export const GUIDE_TEST_PROOF = 'onboarding-test-proof';

export function guideSteps(state: OnboardingStep['state'] = 'open'): OnboardingStep[] {
  return [
    { key: 'industry', state, destinations: ['industry'] },
    { key: 'company', state, destinations: ['company'] },
    { key: 'data', state, destinations: ['customer', 'supplier', 'item'] },
    { key: 'team', state, destinations: ['team'] },
    { key: 'document', state, destinations: ['quote', 'invoice'] },
    { key: 'phone', state, destinations: ['phone'] },
  ];
}

export function guideServer({ steps = guideSteps(), isOwner = true, hidden: initiallyHidden = false, proof = GUIDE_TEST_PROOF, suggested = null }: {
  steps?: OnboardingStep[]; isOwner?: boolean; hidden?: boolean; proof?: string; suggested?: CompanyIndustry | null;
} = {}) {
  let hidden = initiallyHidden;
  let chosen: OpOutput<typeof companyIndustryGet> = { industries: [], primary: null, detail: null, suggested };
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
    fixture(companyIndustryGet, () => chosen),
    fixture(companySetIndustry, ({ industries, primary, detail }) => {
      chosen = { industries, primary: industries.length ? (primary ?? industries[0]!) : null, detail: detail ?? null, suggested: industries.length ? null : suggested };
      const step = steps.find((s) => s.key === 'industry');
      if (step && step.state !== 'done' && industries.length) step.state = 'done';
      else if (step && !industries.length && step.state === 'done') step.state = 'open';
      return { ok: true as const };
    }),
    fixture(onboardingHide, () => {
      hidden = true;
      return { ok: true as const };
    }),
  ];
}
