import { z } from 'zod';
import { defineOp } from '../op.js';
import { Ok } from './common.js';

const OnboardingKey = z.enum(['company', 'data', 'team', 'document', 'phone']);

export const OnboardingDestination = z.enum(['company', 'customer', 'supplier', 'item', 'team', 'quote', 'invoice', 'phone']);
export type OnboardingDestination = z.infer<typeof OnboardingDestination>;

export const OnboardingStep = z.strictObject({
  key: OnboardingKey,
  state: z.enum(['done', 'open', 'later']),
  destinations: z.array(OnboardingDestination).min(1).max(3),
});
export type OnboardingStep = z.infer<typeof OnboardingStep>;

export const OnboardingStatus = z.strictObject({
  isOwner: z.boolean(),
  hidden: z.boolean(),
  steps: z.array(OnboardingStep).max(5),
  done: z.number().int().min(0).max(5),
  total: z.number().int().min(0).max(5),
});
export type OnboardingStatus = z.infer<typeof OnboardingStatus>;

export const onboardingStatus = defineOp({
  name: 'onboarding.status',
  input: z.strictObject({}),
  output: OnboardingStatus,
});

export const onboardingSetLater = defineOp({
  name: 'onboarding.set_later',
  input: z.strictObject({ key: z.enum(['data', 'team']), later: z.boolean() }),
  output: Ok,
});

export const onboardingHide = defineOp({
  name: 'onboarding.hide',
  input: z.strictObject({}),
  output: Ok,
});
