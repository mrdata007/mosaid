import { onboardingWelcomeOnce } from '@erp/contract';
import { registerOp } from '../op-registry.js';

export const ONBOARDING_WELCOME_ENTRIES = [
  registerOp(onboardingWelcomeOnce, {
    sql: 'SELECT app.claim_welcome($1::text) AS show',
    prepare: async (_input, { customerSessionHash }) => [customerSessionHash],
    guard: 'member_no_shop',
    map: (rows) => ({ show: rows[0]?.show === true }),
  }),
];
