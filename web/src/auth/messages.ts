// Failure -> the message key in auth.json. A code we have no sentence for gets the generic one.
import { ApiFailure } from '../api/errors';

const KNOWN = ['invalid_login', 'weak_pin', 'invalid_code', 'rate_limited', 'pin_not_allowed', 'network'] as const;
export type AuthErrorKey = `error.${(typeof KNOWN)[number]}` | 'error.other';

export function authErrorKey(e: unknown): AuthErrorKey {
  if (e instanceof ApiFailure && (KNOWN as readonly string[]).includes(e.code)) return `error.${e.code as (typeof KNOWN)[number]}`;
  return 'error.other';
}
