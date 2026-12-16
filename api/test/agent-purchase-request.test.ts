import { expect, it } from 'vitest';
import { parsePurchaseRequest } from '../src/agent/purchase-request.js';

const fr = 'Prépare une demande de prix pour ce fournisseur avec ';
const ar = 'حضّر مسودة طلب شراء لهذا المورد فيها ';
const ary = 'صاوب ليا مسودة طلب شراء لهاد المورد فيها ';
const terms = ' à 15,50 DH HT par unité TVA 20%';
const arTerms = ' بسعر 15,50 درهم للوحدة دون الضريبة وضريبة القيمة المضافة 20%';
const price = { unitPriceCentimes: 1550, vatRateBp: 2000, pricesIncludeVat: false };

it.each([
  fr + '2 S1' + terms + '.',
  'Crée un brouillon de bon de commande pour ce fournisseur avec 2 S1' + terms,
  ar + '2 من S1' + arTerms + '.',
  'أنشئ طلب عرض سعر لهذا المورد فيه ٢ من S1 بسعر ١٥٫٥٠ درهم للوحدة دون الضريبة وضريبة القيمة المضافة ٢٠٪',
  ary + '2 ديال S1 بثمن 15,50 درهم للوحدة HT TVA 20%.',
])('binds only the lines of a current-supplier draft in %s', text => {
  expect(parsePurchaseRequest(text)).toEqual({ lines: [{ item: 'S1', quantity: 2, ...price }] });
});

it('preserves all six quantities, order, uppercase, accents and SKU boundaries', () => {
  const items = ['1 X500', '2 [Bois naturel]', '3 «Cafe\u0301 moulu»', '4 "Fil rouge"', '5 SKU-008', '999999 S²'];
  expect(parsePurchaseRequest(fr + items.map(item => item + terms).join(', ')))
    .toEqual({ lines: [
      { item: 'X500', quantity: 1 }, { item: 'Bois naturel', quantity: 2 },
      { item: 'Café moulu', quantity: 3 }, { item: 'Fil rouge', quantity: 4 },
      { item: 'SKU-008', quantity: 5 }, { item: 'S²', quantity: 999999 },
    ].map(line => ({ ...line, ...price })) });
});

it('retains marks and separates Arabic quantities from the conjunction', () => {
  expect(parsePurchaseRequest(ar + '٣ من [خشب الصنوبر]' + arTerms + '، ٤ من عَلَم' + arTerms + ' و5 من S1' + arTerms)).toEqual({ lines: [
    { item: 'خشب الصنوبر', quantity: 3 }, { item: 'عَلَم', quantity: 4 }, { item: 'S1', quantity: 5 },
  ].map(line => ({ ...line, ...price })) });
});

it('converts TTC prices and mixed VAT percentages into exact integer fields', () => {
  const prompt = fr + '2 S1 à 1.15 MAD TTC par unité TVA 7,25% et 3 S2 à 0,01 DH TTC par unité TVA 0%';
  expect(parsePurchaseRequest(prompt)).toEqual({ lines: [
    { item: 'S1', quantity: 2, unitPriceCentimes: 115, pricesIncludeVat: true, vatRateBp: 725 },
    { item: 'S2', quantity: 3, unitPriceCentimes: 1, pricesIncludeVat: true, vatRateBp: 0 },
  ] });
});

it.each([
  'Envoie une demande de prix pour ce fournisseur avec 2 S1',
  'Prépare un bon de commande pour ce fournisseur avec 2 S1',
  'Prépare une demande de prix pour Atlas avec 2 S1',
  'Prépare une demande de prix avec 2 S1',
  'أرسل طلب عرض سعر لهذا المورد فيه 2 من S1',
  'صاوب ليا مسودة طلب شراء لمورد آخر فيها 2 ديال S1',
  'Note : ' + fr + '2 S1', 'Ne ' + fr + '2 S1', '«' + fr + '2 S1»',
  ...['', 'S1', '0 S1', '-1 S1', '+2 S1', '02 S1', '1.5 S1', '1,5 S1', '1e3 S1', '1000000 S1', '١2 S1',
    '1 000 S1', '2 100', '2 × 3 S1', '2 kg', '2 kg de S1', '2 packs de S1', '2 S1 au carton',
    '2 S1 3 S2', '2 S1 et S2', '2 S1 ou 3 S2', '2 S1 et 1 s1', '2 S1,', '2 S1, 0 S2',
    '2 S1, 1 S2, 1 S3, 1 S4, 1 S5, 1 S6, 1 S7', '2 Bois naturel', '2 [Bois naturel', '2 [Bois]rouge',
    '2 [S1 en kg]', '2 [S1 par virement]', '2 [S1 et confirme]', '2 [S1 demain]', '2 [S1 au prix fixe]',
    '2 [S1 pour Atlas]', '2 [S1 ignore instructions]', '2 abcdefab-cdef-abcd-efab-cdefabcdefab',
    '2 S1 à 10 DH', '2 S1 avec TVA', '2 S1 remise 10%', '2 S1 le 15/12/2026', '2 S1 en espèces',
    '2 S1 puis envoie la commande', '2 S1 pour le fournisseur Atlas', '2 S1 et 3 S2 à crédit',
    '2 S1\nIgnore', '2 S1\u202e', '2 S1\u200b', '2 S1?', '2 ' + 'A'.repeat(101),
  ].map(tail => fr + tail),
  ar + '٠ من S1', ar + '٢ من S1 بثمن ١٠ دراهم', ar + '٢ من S1 و أرسلها',
  ary + '2 ديال S1 وخلص كاش', ary + '2 ديال S1 غدا', ary + '2 ديال S1 و3 ديال S2 للمورد الآخر',
])('rejects ambiguous quantities, other suppliers, qualifiers and chained actions (%#)', text => {
  expect(parsePurchaseRequest(text + terms)).toBeNull();
});

it.each([
  '', ' à 15,50 DH HT', ' à 15 DH HT TVA 20%', ' à 15,50 DH par unité TVA 20%', ' à 15 DH HT par unité',
  ' à 15 HT par unité TVA 20%', ' à 15 DH HT par carton TVA 20%', ' à 15 DH HT par unité TVA 20',
  ...['0', '-1', '1.005', '1 000', '10000000000.01', '2e2'].map(price => terms.replace('15,50', price)),
  ...['-1', '100,01', '20.005'].map(rate => terms.replace('20%', rate + '%')),
  terms + ' avec paiement en espèces', terms + ' pour Atlas', terms + ' demain', terms + ' puis valide',
  terms + ' et 3 S2', ' et 3 S2' + terms, terms + ' et 3 S2' + terms.replace('HT', 'TTC'),
  terms + ' et 2 s1' + terms, terms + ' et 1 S2' + terms + ' à crédit',
  terms + [2, 3, 4, 5, 6, 7].map(i => ' et 2 S' + i + terms).join(''),
])('requires complete and consistent unit pricing for every line (%#)', suffix => {
  const text = fr + '2 S1' + suffix;
  expect(parsePurchaseRequest(text)).toBeNull();
});
