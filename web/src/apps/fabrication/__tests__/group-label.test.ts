// Function test 2026-12-11: grouping the runs list by Statut showed the raw key « open (5) » instead of « En cours (5) ».
import { describe, expect, it } from 'vitest';
import { i18n } from '../../../i18n';
import { ORDRES_LIST } from '../ordres';

describe('Ordres de fabrication: the status group header', () => {
  it('says the status in words, not the database key', async () => {
    await i18n.changeLanguage('fr');
    const label = ORDRES_LIST.groupLabel!;
    expect(label('status', 'open', 'open')).toBe('En cours');
    expect(label('status', 'closed', 'closed')).toBe('Terminé');
    expect(label('status', 'cancelled', 'cancelled')).toBe('Annulé');
  });
  it('leaves the other groupings to the server label', () => {
    const label = ORDRES_LIST.groupLabel!;
    expect(label('product', 'p1', 'Table chêne 180')).toBe('Table chêne 180');
    expect(label('status', null, 'Sans statut')).toBe('Sans statut');
  });
});
