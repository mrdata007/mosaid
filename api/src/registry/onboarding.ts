import { onboardingHide, onboardingSetLater, onboardingStatus, type OnboardingStatus } from '@erp/contract';
import { registerOp } from '../op-registry.js';
import { ok } from '../rows.js';

export const ONBOARDING_ENTRIES = [
  registerOp(onboardingStatus, {
    sql: 'SELECT app.onboarding_status() AS status',
    params: () => [],
    guard: 'users_admin',
    map: (rows) => rows[0]?.status as OnboardingStatus,
  }),
  registerOp(onboardingSetLater, {
    sql: 'SELECT app.onboarding_set_later($1::text, $2::boolean)',
    params: (input) => [input.key, input.later],
    guard: 'users_admin',
    map: ok,
  }),
  registerOp(onboardingHide, {
    sql: 'SELECT app.onboarding_hide()',
    params: () => [],
    guard: 'owner',
    map: ok,
  }),
];
