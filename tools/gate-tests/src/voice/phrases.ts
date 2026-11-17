/**
 * Phrases for the Darija voice test (design spec §5.1).
 *
 * Pass mark (spec §5.1, verbatim): "all 5 owners correctly repeat back
 * 10 spoken amounts and 5 alerts."
 *
 * The Darija text lives ONLY in `darija_draft`. It was written without a
 * native speaker and must be checked before any audio is recorded.
 * Decided by Ali (2026-11-17): owners count in dirhams, so amounts are
 * spoken in dirhams (not "ryal").
 * Checked by Ali (native speaker) 2026-11-17: numbers as digits, مليون, عود الهيتر.
 */
export interface Phrase {
  id: string;
  kind: 'amount' | 'alert';
  french: string;
  darija_draft: string;
  expected_answer: string;
}

export const DRAFT_MARK = 'DRAFT — check with a native Darija speaker';

export const PHRASES: Phrase[] = [
  { id: 'A01', kind: 'amount', french: 'Quatre cent cinquante dirhams', darija_draft: '450 درهم', expected_answer: '450 MAD' },
  { id: 'A02', kind: 'amount', french: 'Mille deux cent cinquante dirhams', darija_draft: '1 250 درهم', expected_answer: '1 250 MAD' },
  { id: 'A03', kind: 'amount', french: 'Douze mille quatre cents dirhams', darija_draft: '12 400 درهم', expected_answer: '12 400 MAD' },
  { id: 'A04', kind: 'amount', french: 'Cent quatre-vingt-deux mille dirhams', darija_draft: '182 000 درهم', expected_answer: '182 000 MAD' },
  { id: 'A05', kind: 'amount', french: 'Trois millions cinq cent mille dirhams', darija_draft: '3 500 000 درهم', expected_answer: '3 500 000 MAD' },
  { id: 'A06', kind: 'amount', french: 'Soixante-quinze dirhams', darija_draft: '75 درهم', expected_answer: '75 MAD' },
  { id: 'A07', kind: 'amount', french: 'Deux mille huit cents dirhams', darija_draft: '2 800 درهم', expected_answer: '2 800 MAD' },
  { id: 'A08', kind: 'amount', french: 'Quarante-cinq mille dirhams', darija_draft: '45 000 درهم', expected_answer: '45 000 MAD' },
  { id: 'A09', kind: 'amount', french: 'Six cent cinquante mille dirhams', darija_draft: '650 000 درهم', expected_answer: '650 000 MAD' },
  { id: 'A10', kind: 'amount', french: 'Quatre-vingt-dix-neuf dirhams et cinquante centimes', darija_draft: '99 درهم و 50 سنتيم', expected_answer: '99,50 MAD' },
  {
    id: 'L01',
    kind: 'alert',
    french: 'Le client Benali est en retard de paiement : 12 400 dirhams depuis 30 jours.',
    darija_draft: 'الكليان بنعلي تعطل فالخلاص: 12 400 درهم، هادي 30 يوم.',
    expected_answer: 'Client Benali en retard de paiement, 12 400 MAD, 30 jours',
  },
  {
    id: 'L02',
    kind: 'alert',
    french: 'Le stock de planches de hêtre est presque fini : il reste 3 pièces.',
    darija_draft: 'السطوك ديال عود الهيتر قرب يسالي: بقاو غير 3.',
    expected_answer: 'Planches de hêtre presque finies, reste 3 pièces',
  },
  {
    id: 'L03',
    kind: 'alert',
    french: 'Une facture de 8 600 dirhams attend votre vérification.',
    darija_draft: 'كاينة فاكتورة ديال 8 600 درهم كتسناك تشوفها.',
    expected_answer: 'Facture de 8 600 MAD à vérifier',
  },
  {
    id: 'L04',
    kind: 'alert',
    french: 'Un chèque de 45 000 dirhams arrive à échéance demain.',
    darija_draft: 'كاين شيك ديال 45 000 درهم خاصو يتخلص غدا.',
    expected_answer: 'Chèque de 45 000 MAD à payer demain',
  },
  {
    id: 'L05',
    kind: 'alert',
    french: "Le projet Hôtel Atlas perd de l'argent : moins 18 000 dirhams.",
    darija_draft: 'المشروع ديال أوطيل أطلس راه خاسر: ناقص 18 000 درهم.',
    expected_answer: 'Projet Hôtel Atlas en perte, -18 000 MAD',
  },
];
