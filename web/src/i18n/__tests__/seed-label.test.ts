// The defaults the database creates in French read in Arabic; a name a person typed never changes; French never changes.
import { afterEach, describe, expect, it } from 'vitest';
import { i18n } from '../index';
import { journalLabel, lostReasonLabel, subFolderLabel, taskStageLabel, tenderPaperLabel, pluralUnit, unitLabel } from '../seed-label';
import { locationLabel } from '../../apps/inventaire/location-label';

afterEach(async () => { await i18n.changeLanguage('fr'); });

describe('seeded names (display only)', () => {
  it('reads the seeded values in Arabic', async () => {
    await i18n.changeLanguage('ar');
    expect(['pièce', 'forfait', 'jour', 'lot', 'm²', 'kg'].map((u) => unitLabel(u))).toEqual(['قطعة', 'جزافي', 'يوم', 'دفعة', 'م²', 'كلغ']);
    expect(locationLabel('Rebut', false)).toBe('التالف');
    expect(locationLabel('Chantier 2026-0001 Résidence des Oliviers')).toBe('ورش \u20662026-0001\u2069 Résidence des Oliviers');
    expect(lostReasonLabel('Trop cher')).toBe('الثمن مرتفع');
    expect(tenderPaperLabel("Acte d'engagement")).toBe('عقد الالتزام');
    expect(subFolderLabel('2 Soumission')).toBe('2 العرض المقدَّم');
    expect(taskStageLabel('En cours')).toBe('قيد الإنجاز');
    expect(journalLabel('Banque')).toBe('البنك');
  });

  it('puts a French unit after a quantity in the plural, and leaves typed units alone', () => {
    expect([unitLabel('pièce', '60.000'), unitLabel('pièce', '1.000'), unitLabel('pièce', '1.5'), unitLabel('Jour', 3), unitLabel('m²', 4), unitLabel('carton', 9)])
      .toEqual(['pièces', 'pièce', 'pièce', 'Jours', 'm²', 'carton']);
    expect(pluralUnit('pièce', null)).toBe('pièce');
  });

  it('keeps what a person typed, and French as stored', async () => {
    await i18n.changeLanguage('ar');
    for (const [f, v] of [[(v: string) => unitLabel(v), 'carton'], [lostReasonLabel, 'Trop cher pour lui'], [tenderPaperLabel, 'Plan de masse'], [subFolderLabel, 'Plans'], [taskStageLabel, 'constructor']] as const) expect(f(v)).toBe(v);
    expect(locationLabel('Chantier Sud')).toBe('Chantier Sud');
    await i18n.changeLanguage('fr');
    expect([unitLabel('pièce'), locationLabel('Rebut'), lostReasonLabel('Trop cher'), journalLabel('Banque')]).toEqual(['pièce', 'Rebut', 'Trop cher', 'Banque']);
  });
});
