// node --test landing/tools/seo/outils/cost.test.mjs
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import vm from 'node:vm';

const sandbox = { self: {} };
for (const f of ['words.js', 'cost.js']) vm.runInNewContext(readFileSync(join(import.meta.dirname, '../../../', f), 'utf8'), sandbox);
const { compute } = sandbox.self.MosaidCost;

const base = {
  qty: '10',
  materials: [{ qty: '2', price: '100', scrap: '0' }],
  labourQty: '0', labourRate: '0', machine: '0', subcontract: '0', packaging: '0',
  overheadMode: 'pct', overheadValue: '0',
  marginMode: 'markup', marginPct: '0', vatPct: '20',
};
const r = (over) => compute({ ...base, ...over });

test('single material line, no scrap: 2 x 100 DH = 200 DH, 20 DH per unit', () => {
  const x = r({});
  assert.equal(x.materialsCents, 20000);
  assert.equal(x.totalCents, 20000);
  assert.equal(x.unitCostCents, 2000);
});

test('scrap 10 % adds 10 % on the useful quantity', () => {
  const x = r({ materials: [{ qty: '2', price: '100', scrap: '10' }] });
  assert.equal(x.scrapCents, 2000);
  assert.equal(x.materialsCents, 22000);
});

test('scrap on several lines is summed line by line', () => {
  const x = r({ materials: [{ qty: '1', price: '100', scrap: '5' }, { qty: '3', price: '33,33', scrap: '12,5' }] });
  assert.deepEqual(x.materialLines.map((l) => l.totalCents), [10500, 11249]); // 99.99 x 1.125 = 112.48875 -> 112.49
  assert.equal(x.materialsCents, 21749);
});

test('decimal quantity and French decimal comma are read exactly', () => {
  const x = r({ materials: [{ qty: '2,5', price: '1 200,50', scrap: '0' }] });
  assert.equal(x.materialsCents, 300125);
});

test('labour: 8 hours x 45 DH, or 3 days x 320 DH', () => {
  assert.equal(r({ labourQty: '8', labourRate: '45' }).labourCents, 36000);
  assert.equal(r({ labourQty: '3', labourRate: '320' }).labourCents, 96000);
});

test('overhead as % of direct costs (materials + labour + machine + subcontracting + packaging)', () => {
  const x = r({ labourQty: '5', labourRate: '60', machine: '50', subcontract: '100', packaging: '30', overheadMode: 'pct', overheadValue: '10' });
  assert.equal(x.directCents, 20000 + 30000 + 5000 + 10000 + 3000);
  assert.equal(x.overheadCents, 6800);
  assert.equal(x.totalCents, 74800);
});

test('overhead as a fixed amount', () => {
  const x = r({ overheadMode: 'fixed', overheadValue: '75,50' });
  assert.equal(x.overheadCents, 7550);
  assert.equal(x.totalCents, 27550);
});

test('zero quantity: no unit figures, lot totals still computed', () => {
  const x = r({ qty: '0', marginPct: '20' });
  assert.equal(x.hasQty, false);
  assert.equal(x.unitCostCents, null);
  assert.equal(x.unitPriceHtCents, null);
  assert.equal(x.unitPriceTtcCents, null);
  assert.equal(x.totalCents, 20000);
  assert.equal(x.priceHtCents, 24000);
});

test('empty, negative and unreadable inputs count as zero, never NaN', () => {
  const x = compute({ qty: 'abc', materials: [{ qty: '-3', price: 'x', scrap: '' }], labourQty: '', marginPct: '-5' });
  assert.equal(x.totalCents, 0);
  assert.equal(x.priceHtCents, 0);
  assert.ok(Object.values(x).every((v) => typeof v !== 'number' || Number.isFinite(v)));
});

test('markup 25 % on cost 200 DH = 250 DH HT, which is a margin of 20 % on price', () => {
  const x = r({ marginMode: 'markup', marginPct: '25' });
  assert.equal(x.priceHtCents, 25000);
  assert.equal(x.markupRatePct, 25);
  assert.equal(x.marginRatePct, 20);
});

test('margin 25 % on price, cost 200 DH = 266,67 DH HT, which is a markup of 33,34 % on cost', () => {
  const x = r({ marginMode: 'margin', marginPct: '25' });
  assert.equal(x.priceHtCents, 26667);
  assert.equal(x.marginRatePct, 25);
  assert.equal(x.markupRatePct, 33.34);
});

test('the same typed 20 % gives two different prices', () => {
  const x = r({ marginPct: '20' });
  assert.equal(x.markupPriceCents, 24000);
  assert.equal(x.marginPriceCents, 25000);
});

test('margin on price of 100 % or more has no price (guard, no division by zero)', () => {
  for (const p of ['100', '120']) {
    const x = r({ marginMode: 'margin', marginPct: p });
    assert.equal(x.valid, false);
    assert.equal(x.priceHtCents, null);
    assert.equal(x.priceTtcCents, null);
    assert.equal(x.marginPriceCents, null);
  }
  assert.equal(r({ marginMode: 'markup', marginPct: '150' }).priceHtCents, 50000);
});

test('rounding to the centime, half up, and HT + TVA = TTC for every VAT rate', () => {
  for (const vat of [0, 7, 10, 14, 20]) {
    const x = r({ materials: [{ qty: '3', price: '33,33', scrap: '7' }], marginMode: 'margin', marginPct: '17,5', vatPct: String(vat) });
    assert.equal(x.priceHtCents + x.vatCents, x.priceTtcCents, `VAT ${vat}`);
    assert.ok(Number.isInteger(x.priceHtCents) && Number.isInteger(x.priceTtcCents));
  }
  assert.equal(r({ materials: [{ qty: '1', price: '0,005', scrap: '0' }] }).materialsCents, 1); // 0.5 centime -> 1
});

test('VAT rates 20, 14, 10, 7 and 0 on 250 DH HT', () => {
  const want = { 20: 30000, 14: 28500, 10: 27500, 7: 26750, 0: 25000 };
  for (const [vat, ttc] of Object.entries(want)) {
    assert.equal(r({ marginPct: '25', vatPct: vat }).priceTtcCents, ttc, `VAT ${vat}`);
  }
});

test('unit prices: lot price divided by the quantity, rounded to the centime', () => {
  const x = r({ qty: '3', marginPct: '25', vatPct: '20' }); // lot HT 250,00 -> 83,33 per unit; TTC 300,00 -> 100,00
  assert.equal(x.unitPriceHtCents, 8333);
  assert.equal(x.unitPriceTtcCents, 10000);
  assert.equal(x.unitCostCents, 6667);
});

test('worked example of the page (invented figures)', () => {
  const x = compute({
    qty: '12',
    materials: [{ qty: '24', price: '85', scrap: '8' }, { qty: '30', price: '14', scrap: '5' }],
    labourQty: '2', labourRate: '480', machine: '150', subcontract: '300', packaging: '120',
    overheadMode: 'pct', overheadValue: '12', marginMode: 'margin', marginPct: '25', vatPct: '20',
  });
  assert.equal(x.materialsCents, 220320 + 44100);
  assert.equal(x.directCents, 264420 + 96000 + 15000 + 30000 + 12000);
  assert.equal(x.overheadCents, 50090);
  assert.equal(x.totalCents, 467510);
  assert.equal(x.unitCostCents, 38959);
  assert.equal(x.priceHtCents, 623347);
  assert.equal(x.priceTtcCents, 748016);
});
