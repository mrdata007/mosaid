// Cost price of a job / lot (prix de revient atelier) for mosaid.ma/outils/.
// Pure function, integer centimes (BigInt) through words.js, no DOM, no cookies, no requests.
// Loaded after words.js in the browser (window.MosaidCost); testable in Node (tools/seo/outils/cost.test.mjs).
(function (root, factory) {
  const api = factory(root.MosaidWords);
  if (typeof module === 'object' && module.exports) module.exports = api;
  else root.MosaidCost = api;
})(typeof self !== 'undefined' ? self : this, function (W) {
  'use strict';

  const { toCents, toBp, pctOf, divRound } = W;
  const n = (v) => Number(v);

  // Every typed value may be a string ("1 234,50") or a number. Money is read to the centime, quantities and
  // percentages to the hundredth. Unreadable or negative = 0.
  //   qty            quantity produced for the lot (units)
  //   materials      [{ qty, price (DH HT per unit), scrap (% extra material bought on top of the useful quantity) }]
  //   labourQty      hours or days; labourRate = loaded cost per hour or per day
  //   machine        machine and energy cost for the whole lot (DH)
  //   overheadMode   'pct' (% of the direct costs: materials + labour + machine + subcontracting + packaging) or 'fixed' (DH)
  //   subcontract, packaging   DH for the whole lot
  //   marginMode     'markup' (rate on cost price) or 'margin' (rate on selling price HT); marginPct = the typed rate
  //   vatPct         VAT rate chosen by the user
  const compute = (input) => {
    const i = input || {};
    const qtyBp = toBp(i.qty); // hundredths of a unit
    const mats = i.materials || [];
    const lines = mats.map((m) => {
      const useful = divRound(toBp(m && m.qty) * toCents(m && m.price), 100n);
      const total = pctOf(useful, 10000n + toBp(m && m.scrap));
      return { usefulCents: n(useful), scrapCents: n(total - useful), totalCents: n(total) };
    });
    const matC = lines.reduce((s, l) => s + BigInt(l.totalCents), 0n);
    const scrapC = lines.reduce((s, l) => s + BigInt(l.scrapCents), 0n);
    const labourC = divRound(toBp(i.labourQty) * toCents(i.labourRate), 100n);
    const machineC = toCents(i.machine);
    const subC = toCents(i.subcontract);
    const packC = toCents(i.packaging);
    const directC = matC + labourC + machineC + subC + packC;
    const overheadC = i.overheadMode === 'fixed' ? toCents(i.overheadValue) : pctOf(directC, toBp(i.overheadValue));
    const totalC = directC + overheadC;

    const hasQty = qtyBp > 0n;
    const unitC = hasQty ? divRound(totalC * 100n, qtyBp) : null;

    // Same typed percentage, read both ways. Markup: price = cost x (1 + m). Margin on price: price = cost / (1 - m).
    const mBp = toBp(i.marginPct);
    const markupPvC = totalC + pctOf(totalC, mBp);
    const marginPvC = mBp < 10000n ? divRound(totalC * 10000n, 10000n - mBp) : null; // 100 % or more has no price
    const pvHtC = i.marginMode === 'margin' ? marginPvC : markupPvC;
    const valid = pvHtC !== null;

    const tvaC = valid ? pctOf(pvHtC, toBp(i.vatPct)) : null;
    const pvTtcC = valid ? pvHtC + tvaC : null;
    const profitC = valid ? pvHtC - totalC : null;
    const per = (c) => (c === null || !hasQty ? null : n(divRound(c * 100n, qtyBp)));
    const rate = (a, b) => (b > 0n ? n(divRound(a * 10000n, b)) / 100 : null);

    return {
      hasQty,
      valid,
      qty: n(qtyBp) / 100,
      materialLines: lines,
      materialsCents: n(matC),
      scrapCents: n(scrapC),
      labourCents: n(labourC),
      machineCents: n(machineC),
      subcontractCents: n(subC),
      packagingCents: n(packC),
      directCents: n(directC),
      overheadCents: n(overheadC),
      totalCents: n(totalC),
      unitCostCents: unitC === null ? null : n(unitC),
      markupPriceCents: n(markupPvC),
      marginPriceCents: marginPvC === null ? null : n(marginPvC),
      priceHtCents: valid ? n(pvHtC) : null,
      vatCents: valid ? n(tvaC) : null,
      priceTtcCents: valid ? n(pvTtcC) : null,
      profitCents: valid ? n(profitC) : null,
      unitPriceHtCents: valid ? per(pvHtC) : null,
      unitPriceTtcCents: valid ? per(pvTtcC) : null,
      markupRatePct: valid ? rate(profitC, totalC) : null, // profit / cost price
      marginRatePct: valid ? rate(profitC, pvHtC) : null, // profit / selling price HT
    };
  };

  return { compute };
});
