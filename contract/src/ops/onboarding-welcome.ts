import { z } from 'zod';
import { defineOp } from '../op.js';

/** Claim the welcome reserved for the authenticated human session. */
export const onboardingWelcomeOnce = defineOp({
  name: 'onboarding.welcome_once',
  input: z.strictObject({}),
  output: z.strictObject({ show: z.boolean() }),
});
