import { describe, expect, it } from 'vitest';
import { isNotImportedHeader, normHeader, resolveColumns, type HeaderSpec } from '../../src/imports/headers.js';
import type { ImportTargetMeta } from '../../src/imports/fields.js';
import { CUSTOMERS_IMPORT_META, SUPPLIERS_IMPORT_META } from '../../src/imports/meta-partners.js';
import { ITEMS_IMPORT_META } from '../../src/imports/meta-stock.js';

const PARTNER: readonly HeaderSpec[] = [
  { key: 'name', aliases: ['Nom', 'Raison sociale', 'الاسم', 'اسم الزبون'], required: true },
  { key: 'ice', aliases: ['ICE', 'N° ICE', 'Numéro ICE', 'المعرف الموحد للمقاولة', 'التعريف الموحد للمقاولة (ICE)'] },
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

describe('BUG-6 dotted abbreviations and columns Mosaid does not keep', () => {
  it('"I.F." reads as IF, "R.C" as RC, "C.I.N." as CIN; ordinary dots stay word breaks', () => {
    expect(normHeader('I.F.')).toBe('if');
    expect(normHeader('N° I.F.')).toBe('n if');
    expect(normHeader('R.C')).toBe('rc');
    expect(normHeader('C.I.N.')).toBe('cin');
    expect(normHeader('Num. IF')).toBe('num if');
    expect(normHeader('M. Alaoui')).toBe('m alaoui');
    expect(normHeader('e.mail')).toBe('e mail');
  });
  it('isNotImportedHeader: e-mail, fax, web site; not a known field', () => {
    for (const h of ['Adresse e-mail', 'E-mail', 'Courriel', 'FAX', 'Site web', 'البريد الإلكتروني']) expect(isNotImportedHeader(h), h).toBe(true);
    for (const h of ['Nom', 'Adresse', 'Téléphone', '']) expect(isNotImportedHeader(h), h).toBe(false);
  });
  it('2026-12-22: a customers file keeps its e-mail column, however it is titled; suppliers have no field for it', () => {
    const specs = (meta: ImportTargetMeta): HeaderSpec[] => meta.fields.map((f) => ({ key: f.key, aliases: [f.labelFr, ...(f.labelAr ? [f.labelAr] : []), ...f.aliases] }));
    for (const h of ['E-mail', 'email', 'Mail', 'Adresse e-mail', 'Adresse email', 'Adresse mail', 'Adresse électronique', 'Courriel', 'البريد الإلكتروني']) {
      expect(resolveColumns(['Nom', 'Adresse', h], specs(CUSTOMERS_IMPORT_META)), h).toEqual({ index: { name: 0, address: 1, email: 2 }, missing: [], unused: [] });
      expect(resolveColumns(['Nom', 'Adresse', h], specs(SUPPLIERS_IMPORT_META)).unused, h).toEqual([h]);
    }
  });
});

describe('GA-14: Products CSV import auto-maps Mosaid own product headers', () => {
  const itemSpecs: readonly HeaderSpec[] = ITEMS_IMPORT_META.fields.map((f) => ({
    key: f.key,
    aliases: [f.labelFr, ...(f.labelAr ? [f.labelAr] : []), ...f.aliases],
    required: f.required ?? false,
  }));

  it('auto-maps French Mosaid Ventes > Produits headers including Nom du produit', () => {
    const c = resolveColumns(['Référence interne', 'Nom du produit', 'Unité', 'Prix de vente', 'Coût', 'Quantité minimale', 'Suivi par lots'], itemSpecs);
    expect(c.missing).toEqual([]);
    expect(c.unused).toEqual([]);
    expect(c.index).toEqual({ code: 0, name: 1, unit: 2, salePrice: 3, cost: 4, minQty: 5, tracksBatches: 6 });
  });

  it('auto-maps Arabic Mosaid product export headers', () => {
    const c = resolveColumns(['المرجع الداخلي', 'اسم المنتج', 'الوحدة', 'سعر البيع', 'تكلفة الوحدة', 'الكمية الدنيا'], itemSpecs);
    expect(c.missing).toEqual([]);
    expect(c.unused).toEqual([]);
    expect(c.index).toEqual({ code: 0, name: 1, unit: 2, salePrice: 3, cost: 4, minQty: 5 });
  });
});
