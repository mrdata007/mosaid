// A line waiting for a value says which one in the input's own words (« Unités par pièce »), never its internal key.
import { describe, expect, it } from 'vitest';
import { i18n } from '../../../i18n';
import '../../../i18n/ns/calc';
import { errorDetailText } from '../logic';

const labels = {
  par_piece: { fr: 'Unités par pièce', ar: 'وحدات لكل قطعة', unit: 'u' },
  heures_piece: { fr: 'Heures par pièce', ar: 'ساعات لكل قطعة', unit: 'h' },
};

describe('errorDetailText', () => {
  it('uses the input label in the screen language', () => {
    expect(errorDetailText('par_piece', labels, 'fr')).toBe('Unités par pièce');
    expect(errorDetailText('heures_piece', labels, 'fr')).toBe('Heures par pièce');
    expect(errorDetailText('par_piece', labels, 'ar')).toBe('وحدات لكل قطعة');
  });

  it('never returns a raw snake_case key, even for an unknown input', () => {
    expect(errorDetailText('par_piece', {}, 'fr')).toBe('par piece');
    expect(errorDetailText('heures_piece', undefined, 'ar')).not.toMatch(/_/);
    expect(errorDetailText('a_b_c', labels, 'fr')).toBe('a b c');
  });

  it('keeps other details (a line name, a formula word) as they are, and empty when there is none', () => {
    expect(errorDetailText('Tôle pliée', labels, 'fr')).toBe('Tôle pliée');
    expect(errorDetailText('largeur', labels, 'fr')).toBe('largeur');
    expect(errorDetailText(null, labels, 'fr')).toBe('');
    expect(errorDetailText('', labels, 'fr')).toBe('');
  });

  it('builds the sentence the person reads, FR and AR (Western digits only)', async () => {
    const fr = i18n.getFixedT('fr', 'calc');
    const ar = i18n.getFixedT('ar', 'calc');
    expect(fr('lineErrors.missing_input', { detail: errorDetailText('par_piece', labels, 'fr') })).toBe('Valeur à saisir : Unités par pièce.');
    const text = ar('lineErrors.missing_input', { detail: errorDetailText('heures_piece', labels, 'ar') });
    expect(text).toContain('ساعات لكل قطعة');
    expect(text).not.toMatch(/_|[٠-٩]/);
  });
});

describe('errorDetailText, keys of the calculation itself', () => {
  const calc = {
    variables: [{ key: 'quantite', labelFr: 'Combien de pièces ?', labelAr: 'كم عدد القطع؟', unit: null, value: null, position: 1 }],
    lines: [{ publishes: 'surface_totale', label: 'Surface à peindre' }],
  } as unknown as NonNullable<Parameters<typeof errorDetailText>[3]>;
  it('names a question by its wording, quoted so its mark stays inside the sentence', () => {
    expect(errorDetailText('quantite', {}, 'fr', calc)).toBe('« Combien de pièces ? »');
    expect(errorDetailText('quantite', {}, 'ar', calc)).toBe('« كم عدد القطع؟ »');
  });
  it('names a published total by its line', () => {
    expect(errorDetailText('surface_totale', {}, 'fr', calc)).toBe('Surface à peindre');
  });
});
