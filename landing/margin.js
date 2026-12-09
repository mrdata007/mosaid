// Selling price and margin figures (TVA + marge commerciale) for mosaid.ma/outils/.
// Pure functions, integer centimes (BigInt) through words.js, no DOM, no cookies, no requests.
// Loaded after words.js in the browser (window.MosaidMargin); testable in Node (tools/seo/outils/margin.test.mjs).
//
// Vocabulary (French trade use, same as articles/calcul-marge-commerciale.html):
//   taux de marge  = marge / prix d'achat HT          (rate on cost)
//   taux de marque = marge / prix de vente HT         (rate on selling price), always below 100 %
//   coefficient    = prix de vente HT / prix d'achat HT
(function (root, factory) {
  const api = factory(root.MosaidWords);
  if (typeof module === 'object' && module.exports) module.exports = api;
  else root.MosaidMargin = api;
})(typeof self !== 'undefined' ? self : this, function (W) {
  'use strict';

  const { toCents, toBp, pctOf, divRound, parseScaled } = W;
  const MAX_CENTS = 99999999999999n;
  const clampCents = (v) => (v > MAX_CENTS ? MAX_CENTS : v);

  // a / b rounded half up away from zero (b > 0), for signed values (a margin can be negative).
  const sdiv = (a, b) => (a >= 0n ? divRound(a, b) : -divRound(-a, b));

  // Typed coefficient -> BigInt in ten-thousandths (1,45 -> 14500). Unreadable or negative = 0.
  const toCoef = (raw) => {
    const v = parseScaled(raw, 4);
    return v === null || v < 0n ? 0n : v > 1000000000n ? 1000000000n : v;
  };

  // Everything derived from a purchase price and a selling price HT (both in centimes) and a VAT rate (basis points).
  // Rates and coefficient are null when their denominator is 0.
  const figures = (costC, htC, vatBp) => {
    const tvaC = pctOf(htC, vatBp);
    const marginC = htC - costC;
    return {
      ok: true,
      costCents: Number(costC),
      htCents: Number(htC),
      tvaCents: Number(tvaC),
      ttcCents: Number(htC + tvaC),
      marginCents: Number(marginC),
      // hundredths of a percent (2000 = 20,00 %), rounded half up
      marginRateBp: costC > 0n ? Number(sdiv(marginC * 10000n, costC)) : null,
      markupRateBp: htC > 0n ? Number(sdiv(marginC * 10000n, htC)) : null,
      // ten-thousandths (14500 = 1,4500)
      coefficient4: costC > 0n ? Number(divRound(htC * 10000n, costC)) : null,
    };
  };

  // Selling price from a purchase price HT and ONE target.
  //   mode 'margin' : value = taux de marge in %      PV = PA x (1 + m)
  //   mode 'markup' : value = taux de marque in %     PV = PA / (1 - k)       (k must stay below 100 %)
  //   mode 'coef'   : value = coefficient             PV = PA x c
  // Selling price HT is rounded once, half up, to the centime; VAT is rounded once on it; TTC = HT + TVA.
  const priceFromCost = (input) => {
    const i = input || {};
    const cost = toCents(i.cost);
    const vat = toBp(i.vatPct);
    let ht;
    if (i.mode === 'markup') {
      const k = toBp(i.value);
      if (k >= 10000n) return { ok: false, error: 'markup-100' };
      ht = divRound(cost * 10000n, 10000n - k);
    } else if (i.mode === 'coef') {
      ht = divRound(cost * toCoef(i.value), 10000n);
    } else {
      ht = divRound(cost * (10000n + toBp(i.value)), 10000n);
    }
    return figures(cost, clampCents(ht), vat);
  };

  // Margin figures from a purchase price HT and a selling price HT (the margin may be negative).
  const fromPrices = (input) => {
    const i = input || {};
    return figures(toCents(i.cost), toCents(i.price), toBp(i.vatPct));
  };

  return { priceFromCost, fromPrices, toCoef };
});
