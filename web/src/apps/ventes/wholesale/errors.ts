// Plain French for the wholesale refusals (never a code on screen). A code not listed here gets the
// generic sentence; account read-only / blocked keep the plan's own words (ErrorState).
import { ApiFailure } from '../../../api/errors';
import { i18n } from '../../../i18n';

const SAID = [
  'document_linked',
  'code_taken',
  'no_conversion',
  'invalid_event',
  'invalid_date',
  'invalid_amount',
  'duplicate_rule',
  'owner_role_locked',
  'discount_over_limit',
  'not_found',
  'network',
] as const;
type Said = (typeof SAID)[number];

/** The sentence of a refusal of a wholesale write; 403 = "not allowed" (e.g. your own limit). */
export function wholesaleError(e: unknown, invalid?: 'rule_invalid'): string {
  if (e instanceof ApiFailure) {
    if (invalid && e.code === 'invalid_event') return i18n.t(`wholesale.errors.${invalid}`, { ns: 'ventes' });
    if ((SAID as readonly string[]).includes(e.code)) return i18n.t(`wholesale.errors.${e.code as Said}`, { ns: 'ventes' });
    if (e.status === 403) return i18n.t('wholesale.errors.forbidden', { ns: 'ventes' });
  }
  return i18n.t('wholesale.errors.generic', { ns: 'ventes' });
}
