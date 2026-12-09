// node --test landing/tools/seo/outils/margin.test.mjs
// TVA + marge commerciale calculator (landing/margin.js): integer centimes, one rounding (half up) per figure.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import vm from 'node:vm';

const sandbox = { self: {} };
for (const f of ['words.js', 'margin.js']) vm.runInNewContext(readFileSync(join(import.meta.dirname, '../../../', f), 'utf8'), sandbox);
const { priceFromCost, fromPrices } = sandbox.self.MosaidMargin;

const price = (cost, mode, value, vatPct = 20) => priceFromCost({ cost, mode, value, vatPct });

test('target taux de marge (on cost): 100 DH + 25 % = 125 DH HT, TVA 25, TTC 150', () => {
  const r = price('100', 'margin', '25');
  assert.deepEqual([r.htCents, r.tvaCents, r.ttcCents, r.marginCents], [12500, 2500, 15000, 2500]);
  assert.equal(r.marginRateBp, 2500);
  assert.equal(r.markupRateBp, 2000); // 25 DH of 125 DH
  assert.equal(r.coefficient4, 12500);
});

test('target taux de marque (on selling price): 100 DH at 25 % = 133,33 DH HT', () => {
  const r = price('100', 'markup', '25');
  assert.equal(r.htCents, 13333);
  assert.equal(r.marginCents, 3333);
  assert.equal(r.markupRateBp, 2500); // 33,33 / 133,33 = 24,9994 % -> 25,00 %
  assert.equal(r.marginRateBp, 3333);
});

test('target coefficient: 100 DH x 1,45 = 145 DH HT; a coefficient with 3 decimals is read exactly', () => {
  const r = price('100', 'coef', '1,45');
  assert.deepEqual([r.htCents, r.marginCents, r.marginRateBp, r.markupRateBp, r.coefficient4], [14500, 4500, 4500, 3103, 14500]);
  assert.equal(price('100', 'coef', '1,255').htCents, 12550);
  assert.equal(price('100', 'coef', '1.255').htCents, 12550);
  assert.equal(price('100', 'coef', '0').htCents, 0);
});

test('the three targets agree when they describe the same price', () => {
  const a = price('80', 'margin', '25'); // 100,00
  const b = price('80', 'markup', '20');
  const c = price('80', 'coef', '1,25');
  assert.equal(a.htCents, 10000);
  assert.equal(b.htCents, 10000);
  assert.equal(c.htCents, 10000);
});

test('rounding: half up to the centime, once', () => {
  assert.equal(price('1.01', 'margin', '50').htCents, 152); // 1,515 -> 1,52
  assert.equal(price('1.00', 'margin', '0,5').htCents, 101); // 1,005 -> 1,01
  assert.equal(price('10.01', 'margin', '33,33').htCents, 1335); // 13,347333
  assert.equal(price('1', 'markup', '33,33').htCents, 150); // 1,49977 -> 1,50
  assert.equal(price('0.01', 'coef', '1,5').htCents, 2); // 0,015 -> 0,02
  assert.equal(price('0.01', 'coef', '1,49').htCents, 1); // 0,0149 -> 0,01
});

test('VAT: 5 rates, HT + TVA = TTC to the centime, 0 % gives TTC = HT', () => {
  const want = { 20: 12000, 14: 11400, 10: 11000, 7: 10700, 0: 10000 };
  for (const [rate, ttc] of Object.entries(want)) {
    const r = price('80', 'margin', '25', rate);
    assert.equal(r.ttcCents, ttc, rate);
    assert.equal(r.htCents + r.tvaCents, r.ttcCents);
  }
  assert.equal(price('80', 'margin', '25', '0').tvaCents, 0);
  // VAT is rounded once on the HT price: 0,05 DH at 20 % = 0,01 DH, 0,02 DH at 20 % = 0,00 DH
  assert.equal(price('0.05', 'margin', '0', '20').tvaCents, 1);
  assert.equal(price('0.02', 'margin', '0', '20').tvaCents, 0);
});

test('random prices: HT + TVA = TTC, and reading the result back gives the same price', () => {
  let seed = 4242;
  const rnd = () => ((seed = (seed * 1664525 + 1013904223) % 4294967296) / 4294967296);
  const rates = [0, 7, 10, 14, 20];
  for (let i = 0; i < 500; i++) {
    const costC = 1 + Math.floor(rnd() * 5000000);
    const cost = (costC / 100).toFixed(2);
    const mode = ['margin', 'markup', 'coef'][i % 3];
    const value = mode === 'coef' ? (1 + rnd() * 3).toFixed(2) : (rnd() * 90).toFixed(2);
    const r = price(cost, mode, value, rates[i % 5]);
    assert.equal(r.htCents + r.tvaCents, r.ttcCents);
    assert.equal(r.htCents - r.costCents, r.marginCents);
    const back = fromPrices({ cost, price: (r.htCents / 100).toFixed(2), vatPct: rates[i % 5] });
    assert.deepEqual(back, r);
  }
});

test('taux de marque of 100 % or more has no price; just below does', () => {
  const bad = price('100', 'markup', '100');
  assert.deepEqual([bad.ok, bad.error], [false, 'markup-100']);
  assert.equal(price('100', 'markup', '150').ok, false);
  const r = price('100', 'markup', '99,99');
  assert.equal(r.ok, true);
  assert.equal(r.htCents, 100000000); // 100 / 0,0001 = 1 000 000 DH
});

test('0 DH purchase price: price is 0, rates and coefficient are not computed', () => {
  for (const mode of ['margin', 'markup', 'coef']) {
    const r = price('0', mode, '25');
    assert.equal(r.htCents, 0);
    assert.equal(r.marginRateBp, null);
    assert.equal(r.markupRateBp, null);
    assert.equal(r.coefficient4, null);
  }
});

test('reverse: purchase 80 DH, selling 100 DH HT', () => {
  const r = fromPrices({ cost: '80', price: '100', vatPct: '20' });
  assert.deepEqual(
    [r.marginCents, r.marginRateBp, r.markupRateBp, r.coefficient4, r.tvaCents, r.ttcCents],
    [2000, 2500, 2000, 12500, 2000, 12000],
  );
});

test('reverse: selling below cost gives a negative margin, rates and a coefficient under 1', () => {
  const r = fromPrices({ cost: '100', price: '80', vatPct: '0' });
  assert.deepEqual([r.marginCents, r.marginRateBp, r.markupRateBp, r.coefficient4, r.ttcCents], [-2000, -2000, -2500, 8000, 8000]);
});

test('reverse: selling price of 0 has no taux de marque; equal prices give a zero margin', () => {
  const a = fromPrices({ cost: '50', price: '0', vatPct: '20' });
  assert.equal(a.marginCents, -5000);
  assert.equal(a.markupRateBp, null);
  assert.equal(a.marginRateBp, -10000);
  const b = fromPrices({ cost: '50', price: '50', vatPct: '20' });
  assert.deepEqual([b.marginCents, b.marginRateBp, b.markupRateBp, b.coefficient4], [0, 0, 0, 10000]);
});

test('reverse: rate rounding is half up on the hundredth of a percent', () => {
  // margin 1 DH on 3 DH cost = 33,3333 % ; on 4 DH price = 25 %
  const r = fromPrices({ cost: '3', price: '4', vatPct: '20' });
  assert.equal(r.marginRateBp, 3333);
  assert.equal(r.markupRateBp, 2500);
  // 2 DH margin on 3 DH cost = 66,6667 % -> 66,67 %
  assert.equal(fromPrices({ cost: '3', price: '5', vatPct: '20' }).marginRateBp, 6667);
});

test('typed text: French formats, spaces, junk and negatives', () => {
  assert.equal(price('1 234,50', 'margin', '10').htCents, 135795); // 1 357,95
  assert.equal(price('abc', 'margin', '10').htCents, 0);
  assert.equal(price('-100', 'margin', '10').htCents, 0);
  assert.equal(price('100', 'margin', '').htCents, 10000); // no target typed = no margin
  assert.equal(price('100', 'margin', '-10').htCents, 10000); // a negative target is read as 0
});
