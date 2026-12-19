// 1580 Paramètres › Utilisateurs › "Débloquer maintenant": the database's two new refusals (other_company, quota_exceeded:
// already 3 early unlocks of this person in 24 h) are said in a plain sentence, in French and in Arabic.
import { describe, expect, it } from 'vitest';
import { i18n } from '../../../i18n';
import { demoPeople, PERSON } from '../fixtures';
import { personActions } from '../users';

describe('1580 Débloquer maintenant: refusals in plain words', () => {
  const locked = { ...demoPeople().find((p) => p.userId === PERSON.locked)!, lockMinutesLeft: 12 };

  it('maps other_company and quota_exceeded to their own sentences (FR and AR), owner_transfer_pending kept', async () => {
    const a = personActions(locked).find((x) => x.id === 'unlockNow');
    expect(a).toBeDefined();
    const keys = a!.errorKeys!;
    expect(keys.owner_transfer_pending).toBe('parametres:users.errors.ownerTransferPending');
    expect(keys.other_company).toBe('parametres:users.errors.otherCompany');
    const limitKey = 'parametres:users.errors.unlockNowLimit';
    expect(keys.quota_exceeded).toBe(limitKey);
    for (const lng of ['fr', 'ar'] as const) {
      const text = i18n.t(limitKey, { lng });
      expect(text, lng).not.toBe('users.errors.unlockNowLimit');
      expect(text, lng).toContain('3');
      expect(text, lng).toContain('24');
    }
    expect(i18n.t(limitKey, { lng: 'fr' })).toMatch(/24 heures/);
    // The PIN reset is hidden while the timed lock runs: the sentence does not send the admin there.
    expect(i18n.t(limitKey, { lng: 'fr' })).not.toMatch(/PIN/);
    expect(i18n.t(limitKey, { lng: 'ar' })).not.toMatch(/PIN/);
  });
});
