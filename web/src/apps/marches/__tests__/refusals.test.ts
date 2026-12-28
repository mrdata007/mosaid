// A contract window never answers with a sentence written for a tender (round 15, M1): for every code the server can
// send to the window, the sentence it says (its own, else the general one) names no tender, and it says what to do.
import { describe, expect, it } from 'vitest';
import ar from '../../../i18n/ar/marches.json';
import fr from '../../../i18n/fr/marches.json';
import { tenderCode } from '../events';
import { CONTRACT_WINDOWS } from '../refusals';

/** The refusal codes of the operation(s) behind each window (read in api/src and the database functions). */
const SENT: Record<keyof typeof CONTRACT_WINDOWS, string> = {
  create: 'already_decided duplicate_document invalid_amount invalid_date invalid_event invalid_quantity invalid_rate invalid_transition not_found project_closed vat_rate_retired',
  terminate: 'invalid_event invalid_transition not_found vat_rate_retired',
  serviceOrder: 'already_decided invalid_date invalid_event not_found vat_rate_retired',
  reception: 'already_decided invalid_amount invalid_date invalid_event invalid_transition not_found period_locked rule_missing vat_rate_retired year_closed',
  newAttachement: 'already_decided invalid_date invalid_event invalid_quantity not_found',
  attachement: 'already_decided invalid_date invalid_event invalid_quantity not_found',
  newDecompte: 'already_decided invalid_date invalid_event invalid_transition not_found stale terms_incomplete vat_rate_retired',
  decompte: 'already_decided cumulative_decrease invalid_amount invalid_date invalid_event invalid_quantity not_found revision_rate_missing stale terms_incomplete vat_rate_retired',
  approved: 'invalid_amount invalid_date invalid_event invalid_quantity invalid_transition not_found stale terms_incomplete totals_mismatch vat_rate_retired',
  clock: 'already_decided invalid_date invalid_event invalid_transition not_found',
  amendment: 'already_decided invalid_amount invalid_date invalid_event invalid_rate invalid_transition not_found stale terms_incomplete vat_rate_retired',
  guarantee: 'already_decided duplicate_document invalid_amount invalid_date invalid_event invalid_transition not_found stale',
};
const EVERY = ['network', 'pin', 'forbidden', 'forbidden_role', 'account_not_postable', 'number_taken', 'some_new_code'];

const at = (o: unknown, key: string): unknown => key.split('.').reduce<unknown>((v, k) => (v as Record<string, unknown> | undefined)?.[k], o);

describe('the refusals of the contract windows', () => {
  it.each(Object.keys(SENT) as (keyof typeof CONTRACT_WINDOWS)[])('%s: no sentence about a tender', (window) => {
    const keys: Partial<Record<string, string>> = CONTRACT_WINDOWS[window];
    for (const code of [...SENT[window].split(' '), ...EVERY]) {
      const key = (keys[code] ?? keys[tenderCode(code)] ?? `marches:errors.${tenderCode(code)}`).replace('marches:', '');
      const said = [at(fr, key), at(ar, key)];
      expect(said[0], `${window} ${code} fr ${key}`).toEqual(expect.any(String));
      expect(said[1], `${window} ${code} ar ${key}`).toEqual(expect.any(String));
      expect(said[0], `${window} ${code}`).not.toMatch(/\bavis\b|appel d.offres|\boffre\b/i);
      expect(said[1], `${window} ${code}`).not.toMatch(/طلب العروض|طلبات العروض|الإعلان|العرض/);
    }
  });
});
