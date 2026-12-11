// UI sweep B (F008): Confirmer on a bill whose verification is already asked says what is missing, with a way to it.
import { describe, expect, it } from 'vitest';
import { checkIsWaiting, verificationPath } from '../bill-check-wait';

const check = (status: string, matchesCurrent = true) => ({ fileCheck: { checkId: '10000000-0000-4000-8000-000000000001', status, matchesCurrent } });

describe('F008 verification already asked', () => {
  it('waiting and about the current content: the dialog tells to approve it', () => {
    expect(checkIsWaiting(check('waiting'))).toBe(true);
  });

  it('no request, a decided one, or one made on older content: nothing more to say (the usual "Demander la vérification" applies)', () => {
    expect(checkIsWaiting({ fileCheck: null })).toBe(false);
    expect(checkIsWaiting(check('approved'))).toBe(false);
    expect(checkIsWaiting(check('rejected'))).toBe(false);
    expect(checkIsWaiting(check('waiting', false))).toBe(false);
  });

  it('the link opens that very request in Vérification', () => {
    expect(verificationPath('10000000-0000-4000-8000-000000000001')).toBe('/a/verification/attente?c=10000000-0000-4000-8000-000000000001');
  });
});
