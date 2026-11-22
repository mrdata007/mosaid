import { expect, it } from 'vitest';
import {
  onboardingHide,
  onboardingSetLater,
  onboardingStatus,
  PLAN_BLOCKED_ALLOW,
  planOnboardingWriteAllowed,
  planReadOnlyWriteAllowed,
} from '../src/index.js';

it('accepts only the guide keys and user decisions in its inputs', () => {
  expect(onboardingStatus.input.safeParse({}).success).toBe(true);
  expect(onboardingStatus.input.safeParse({ companyId: 'forged' }).success).toBe(false);
  expect(onboardingHide.input.safeParse({ reason: 'ignored' }).success).toBe(false);
  expect(onboardingSetLater.input.safeParse({ key: 'data', later: true }).success).toBe(true);
  expect(onboardingSetLater.input.safeParse({ key: 'team', later: false }).success).toBe(true);
  expect(onboardingSetLater.input.safeParse({ key: 'phone', later: true }).success).toBe(false);
  expect(onboardingSetLater.input.safeParse({ key: 'team', later: 'true' }).success).toBe(false);
});

it('limits locked-account onboarding writes to the two flags and welcome claim', () => {
  for (const name of ['onboarding.hide', 'onboarding.set_later', 'onboarding.welcome_once']) {
    expect(PLAN_BLOCKED_ALLOW).toContain(name);
    expect(planOnboardingWriteAllowed(name)).toBe(true);
    expect(planReadOnlyWriteAllowed(name, {})).toBe(true);
  }
  expect(PLAN_BLOCKED_ALLOW).toContain('onboarding.status');
  expect(planReadOnlyWriteAllowed('onboarding.status', {})).toBe(false);
  expect(PLAN_BLOCKED_ALLOW).not.toContain('company.set_onboarding');
  expect(planReadOnlyWriteAllowed('company.set_onboarding', {})).toBe(false);
});
