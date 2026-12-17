// Guides and articles link to their matching "logiciel" page (product-links.mjs).
//   node --test landing/tools/seo/product-links.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { productOf, withProductLinks } from './product-links.mjs';

test('the product page follows the topic of the page', () => {
  assert.equal(productOf({ file: 'articles/facture-acompte-maroc.html', lang: 'fr', article: true }), 'comptabilite-facturation-maroc.html');
  assert.equal(productOf({ file: 'articles/ar-pointage-ouvriers-chantier.html', lang: 'ar', article: true }), 'ar-awrach-btp.html');
  assert.equal(productOf({ file: 'guides/paie-marocaine-2026-cnss-amo-damancom.html', lang: 'fr', article: true }), 'logiciel-paie-maroc.html');
  // Finance topic: the "logiciel" page is the cheques and LCN module (the sign-up block points to Mosaid Finance).
  assert.equal(productOf({ file: 'articles/plan-tresorerie-pme.html', lang: 'fr', article: true }), 'logiciel-cheques-lcn-maroc.html');
  // Révision des prix: works contracts, so the BTP page.
  assert.equal(productOf({ file: 'guides/revision-prix-marches-btp-index-bat6.html', lang: 'fr', article: true }), 'logiciel-btp-suivi-chantier.html');
  // Unlisted pages fall back to the ERP page.
  assert.equal(productOf({ file: 'articles/some-new-topic.html', lang: 'fr', article: true }), 'logiciel-erp-maroc.html');
});

test('lists, product pages and other sections get no product link', () => {
  assert.equal(productOf({ file: 'articles/index.html', lang: 'fr', article: true }), null);
  assert.equal(productOf({ file: 'articles/ar.html', lang: 'ar', article: true }), null);
  assert.equal(productOf({ file: 'logiciel-erp-maroc.html', lang: 'fr' }), null);
  assert.equal(productOf({ file: 'secteurs/logiciel-btp-second-oeuvre-maroc.html', lang: 'fr', article: true }), null);
  assert.equal(productOf({ file: 'articles/x.html', lang: 'en', article: true }), null);
});

test('withProductLinks appends the missing link once and leaves the rest alone', () => {
  const pages = [
    { file: 'comptabilite-facturation-maroc.html', lang: 'fr' },
    { file: 'logiciel-erp-maroc.html', lang: 'fr' },
    { file: 'articles/facture-acompte-maroc.html', lang: 'fr', article: true, related: ['articles/a.html'] },
    { file: 'articles/devis-travaux-maroc.html', lang: 'fr', article: true, related: ['comptabilite-facturation-maroc.html'] },
  ];
  const out = withProductLinks(pages);
  assert.deepEqual(out[2].related, ['articles/a.html', 'comptabilite-facturation-maroc.html']);
  assert.equal(out[3], pages[3]);
  assert.equal(out[0], pages[0]);
  assert.deepEqual(withProductLinks(out)[2].related, out[2].related);
});

test('a product page that does not exist is an error, not a broken card', () => {
  assert.throws(() => withProductLinks([{ file: 'articles/facture-acompte-maroc.html', lang: 'fr', article: true, related: [] }]), /unknown page/);
});
