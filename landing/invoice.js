// Invoice maths for the free invoice generator (mosaid.ma/outils/generateur-facture-gratuit.html).
// Pure functions, integer centimes (BigInt) through words.js, no DOM, no cookies, no requests.
// Loaded after words.js in the browser (window.MosaidInvoice); testable in Node (tools/seo/outils/invoice.test.mjs).
(function (root, factory) {
  const api = factory(root.MosaidWords);
  if (typeof module === 'object' && module.exports) module.exports = api;
  else root.MosaidInvoice = api;
})(typeof self !== 'undefined' ? self : this, function (W) {
  'use strict';

  const { toCents, toBp, pctOf, divRound } = W;
  const n = (v) => Number(v);

  // Every typed value may be a string ("1 234,50") or a number. Money is read to the centime, quantities and
  // percentages to the hundredth. Unreadable or negative = 0. A discount above 100 % counts as 100 %.
  //   line = { qty, price (DH HT per unit), discount (% off the line), vat (% rate chosen for the line) }
  // Rounding: each line is rounded once to the centime (quantity x price, then the discount, half up); VAT is
  // computed once per rate on the sum of the lines at that rate, so HT + TVA = TTC exactly.
  const computeLine = (line) => {
    const l = line || {};
    const grossC = divRound(toBp(l.qty) * toCents(l.price), 100n);
    const discBp = toBp(l.discount) > 10000n ? 10000n : toBp(l.discount);
    const discountC = pctOf(grossC, discBp);
    const htC = grossC - discountC;
    return { priceCents: n(toCents(l.price)), discBp: n(discBp), grossCents: n(grossC), discountCents: n(discountC), htCents: n(htC), vatBp: n(toBp(l.vat) > 10000n ? 10000n : toBp(l.vat)) };
  };

  const compute = (input) => {
    const lines = ((input && input.lines) || []).map(computeLine);
    const bases = new Map();
    for (const l of lines) bases.set(l.vatBp, (bases.get(l.vatBp) || 0n) + BigInt(l.htCents));
    const vatGroups = [...bases.entries()]
      .filter(([, base]) => base > 0n)
      .sort((a, b) => b[0] - a[0])
      .map(([rateBp, base]) => ({ rateBp, baseCents: n(base), vatCents: n(pctOf(base, BigInt(rateBp))) }));
    const htC = lines.reduce((s, l) => s + BigInt(l.htCents), 0n);
    const vatC = vatGroups.reduce((s, g) => s + BigInt(g.vatCents), 0n);
    const discountC = lines.reduce((s, l) => s + BigInt(l.discountCents), 0n);
    return { lines, vatGroups, discountCents: n(discountC), htCents: n(htC), vatCents: n(vatC), ttcCents: n(htC + vatC) };
  };

  // ---- Display (Western digits only) ----
  const NBSP = ' ';
  const group = (s) => s.replace(/\B(?=(\d{3})+(?!\d))/g, NBSP);
  // 123456 centimes -> "1 234,56" (no-break spaces), without the unit.
  const fmtCents = (cents) => {
    const c = BigInt(Math.max(0, Math.round(Number(cents) || 0)));
    return `${group(String(c / 100n))},${String(c % 100n).padStart(2, '0')}`;
  };
  const fmtMoney = (cents) => `${fmtCents(cents)}${NBSP}DH`;
  // 2000 basis points -> "20 %", 550 -> "5,5 %".
  const fmtRate = (bp) => {
    const v = Number(bp) / 100;
    const t = Number.isInteger(v) ? String(v) : String(v).replace('.', ',');
    return `${t}${NBSP}%`;
  };

  // "Arrêtée la présente facture à la somme de …": the words come from words.js, first letter lower-cased in the sentence.
  const lcFirst = (s) => s.charAt(0).toLowerCase() + s.slice(1);
  const wordsFr = (cents) => lcFirst(W.toFrenchDirhams(Number(cents) / 100));
  const wordsAr = (cents) => W.toArabicDirhams(Number(cents) / 100);

  // ---- ICE: 15 digits, the last two are the Modulo 97 key (same rule as the checker on the ICE tool page) ----
  // state: 'empty' | 'format' (not 15 digits) | 'key' (15 digits, key does not match) | 'ok'
  const iceCheck = (raw) => {
    const digits = String(raw == null ? '' : raw).replace(/[\s.-]+/g, '');
    if (!digits) return { state: 'empty', digits };
    if (!/^\d{15}$/.test(digits)) return { state: 'format', digits, count: digits.length };
    const expected = String(97n - ((BigInt(digits.slice(0, 13)) * 100n) % 97n)).padStart(2, '0');
    return { state: digits.slice(13) === expected ? 'ok' : 'key', digits, expected };
  };

  // Date typed as YYYY-MM-DD (input type=date) -> "12/10/2026"; anything else is returned as it is.
  const fmtDate = (iso) => {
    const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(iso || ''));
    return m ? `${m[3]}/${m[2]}/${m[1]}` : String(iso || '');
  };

  return { computeLine, compute, fmtCents, fmtMoney, fmtRate, wordsFr, wordsAr, iceCheck, fmtDate };
});
