// Compile-time test (run by `tsc --noEmit`): a known key compiles, a missing key does not.
// If the second line ever compiles, @ts-expect-error itself becomes an error and tsc fails.
import { i18n } from './index';

export const known: string = i18n.t('states.retry');
// @ts-expect-error unknown key must not compile
export const missing = i18n.t('states.nope');
