import { describe, expect, it } from 'vitest';
import { normHeader, resolveColumns, type HeaderSpec } from '../../src/imports/headers.js';

const PARTNER: readonly HeaderSpec[] = [
  { key: 'name', aliases: ['Nom', 'Raison sociale', 'الاسم', 'اسم الزبون'], required: true },
  { key: 'ice', aliases: ['ICE', 'N° ICE', 'Numéro ICE', 'المعرف الموحد للمقاولة'] },
  { key: 'city', aliases: ['Ville', 'المدينة'] },
  { key: 'phone', aliases: ['Téléphone', 'Tél.', 'الهاتف'] },
  { key: 'dueDate', aliases: ["Date d'échéance", 'Échéance', 'تاريخ الاستحقاق'] },
];

describe('normHeader (French)', () => {
  it('drops accents, case and punctuation', () => {
    expect(normHeader("Date d'échéance")).toBe('date d echeance');
    expect(normHeader('  N° TVA ')).toBe('n tva');
    expect(normHeader('partner_id/id')).toBe('partner id/id');
    expect(normHeader('Montant dû')).toBe('montant du');
    expect(normHeader('Cœur')).toBe('coeur');
  });
});

describe('normHeader (Arabic)', () => {
  it('drops short vowels and tatweel', () => {
    expect(normHeader('الْمَدِينَة')).toBe(normHeader('المدينة'));
    expect(normHeader('المـــدينة')).toBe(normHeader('المدينة'));
  });
  it('unifies hamza forms of alef, alef maksura and teh marbuta', () => {
    expect(normHeader('أسم')).toBe(normHeader('اسم'));
    expect(normHeader('إسم')).toBe(normHeader('اسم'));
    expect(normHeader('آخر')).toBe(normHeader('اخر'));
    expect(normHeader('المدينه')).toBe(normHeader('المدينة'));
    expect(normHeader('مبنى')).toBe(normHeader('مبني'));
  });
  it('Arabic-Indic digits become 0-9; punctuation becomes a space', () => {
    expect(normHeader('العنوان ٢')).toBe('العنوان 2');
    expect(normHeader('العنوان ۲')).toBe('العنوان 2');
    expect(normHeader('الهاتف:')).toBe('الهاتف');
    expect(normHeader('الاسم، الكامل')).toBe('الاسم الكامل');
  });
});

describe('resolveColumns', () => {
  it('French with and without accents, upper case', () => {
    for (const h of [
      ['Nom', 'ICE', 'Ville', 'Téléphone', "Date d'échéance"],
      ['NOM', 'N° ICE', 'VILLE', 'TELEPHONE', 'DATE D ECHEANCE'],
      ['nom', 'numero ice', 'ville', 'tel', 'echeance'],
    ]) {
      const c = resolveColumns(h, PARTNER);
      expect(c.missing).toEqual([]);
      expect(c.index).toEqual({ name: 0, ice: 1, city: 2, phone: 3, dueDate: 4 });
    }
  });

  it('Arabic headers, with vowels, tatweel or hamza variants', () => {
    const c = resolveColumns(['الإسم', 'المدينه', 'الهـاتف', 'تَارِيخ الاسْتِحْقَاق'], PARTNER);
    expect(c.missing).toEqual([]);
    expect(c.index).toEqual({ name: 0, city: 1, phone: 2, dueDate: 3 });
  });

  it('a header serves one field only; first alias wins', () => {
    const c = resolveColumns(['Nom', 'Raison sociale'], PARTNER);
    expect(c.index.name).toBe(0);
    expect(c.unused).toEqual(['Raison sociale']);
  });

  it('missing required columns are listed; unknown ones are only reported; blank headers ignored', () => {
    const c = resolveColumns(['Ville', 'Couleur préférée', ''], PARTNER);
    expect(c.missing).toEqual(['name']);
    expect(c.unused).toEqual(['Couleur préférée']);
  });
});
