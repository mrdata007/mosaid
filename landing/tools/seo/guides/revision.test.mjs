// node --test landing/tools/seo/guides/revision.test.mjs
// Price revision calculator (landing/revision.js): three hand-checked cases with index values of the official
// barèmes (tools/seo/guides/revision-index-data.mjs), the 4th-decimal rule of article 8, centimes and the checks.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import vm from 'node:vm';
import { valueOf } from './revision-index-data.mjs';

const sandbox = { self: {} };
vm.runInNewContext(readFileSync(join(import.meta.dirname, '../../../words.js'), 'utf8'), sandbox);
vm.runInNewContext(readFileSync(join(import.meta.dirname, '../../../revision.js'), 'utf8'), sandbox);
const { compute, fixed4, money } = sandbox.self.MosaidRevision;
const W = sandbox.self.MosaidWords;
// Arrays made inside the vm context have another prototype: copy them before deepEqual.
const run = (input) => {
  const r = compute(input, W);
  return { ...r, errors: [...r.errors], warnings: [...r.warnings], terms: [...r.terms] };
};

test('case 1 (worked example of the page, definitive values): BAT6 août -> sept. 2026, k = 0,15, a = 0,85, 500 000 DH', () => {
  // 251,9 / 252,1 = 0,99920... -> 0,9992 ; 0,15 + 0,85 x 0,9992 = 0,99932 -> 0,9993 ; 500 000 x 0,9993 = 499 650
  const r = run({ p0: '500 000', k: '0,15', terms: [{ a: '0,85', i0: valueOf('BAT6', '2026-08'), i: valueOf('BAT6', '2026-09') }] });
  assert.equal(r.ok, true, JSON.stringify(r.errors));
  assert.equal(fixed4(r.terms[0].ratio), '0,9992');
  assert.equal(fixed4(r.coef), '0,9993');
  assert.equal(r.revised, 49965000n);
  assert.equal(r.revision, -35000n);
  assert.equal(money(r.revised), '499\u202f650,00');
  assert.equal(money(r.revision), '−350,00');
  // cut gives the same result here
  const c = run({ p0: '500 000', k: '0,15', mode: 'cut', terms: [{ a: '0,85', i0: '252,1', i: '251,9' }] });
  assert.equal(c.revised, 49965000n);
});

test('second case of the page (provisional October): BAT6 août -> oct. 2026, rounded then cut', () => {
  // 253,2 / 252,1 = 1,004363... -> 1,0044 (cut 1,0043) ; 0,15 + 0,85 x 1,0044 = 1,00374 -> 1,0037 (cut: 1,003655 -> 1,0036)
  const r = run({ p0: '500000', k: '0,15', terms: [{ a: '0,85', i0: valueOf('BAT6', '2026-08'), i: valueOf('BAT6', '2026-10') }] });
  assert.deepEqual([fixed4(r.terms[0].ratio), fixed4(r.coef)], ['1,0044', '1,0037']);
  assert.equal(r.revision, 185000n);
  const c = run({ p0: '500000', k: '0,15', mode: 'cut', terms: [{ a: '0,85', i0: '252,1', i: '253,2' }] });
  assert.deepEqual([fixed4(c.terms[0].ratio), fixed4(c.coef)], ['1,0043', '1,0036']);
  assert.equal(c.revision, 180000n);
});

test('case 2: three terms (k 0,15 ; BAT1 0,50 ; BAT3 0,35), 1 234 567,89 DH, centimes half up', () => {
  // 252,9 / 251,9 = 1,003969... -> 1,0040 ; 356,1 / 355,7 = 1,001124... -> 1,0011
  // 0,15 + 0,50 x 1,0040 + 0,35 x 1,0011 = 1,002385 -> 1,0024 ; 1 234 567,89 x 1,0024 = 1 237 530,852936 -> 1 237 530,85
  const r = run({
    p0: '1 234 567,89',
    k: '0.15',
    terms: [
      { a: '0,50', i0: valueOf('BAT1', '2026-09'), i: valueOf('BAT1', '2026-10') },
      { a: '0,35', i0: valueOf('BAT3', '2026-09'), i: valueOf('BAT3', '2026-10') },
      { a: '', i0: '', i: '' },
    ],
  });
  assert.equal(r.ok, true, JSON.stringify(r.errors));
  assert.deepEqual(r.terms.map((t) => fixed4(t.ratio)), ['1,0040', '1,0011']);
  assert.equal(fixed4(r.coef), '1,0024');
  assert.equal(r.revised, 123753085n);
  assert.equal(r.revision, 296296n);
});

test('case 3: BAT6 sept. -> oct. 2026, 500 000 DH: 1,0052 then 1,0044, revision 2 200 DH (cut: 1,0051, 1,0043, 2 150)', () => {
  // 253,2 / 251,9 = 1,00516... -> 1,0052 ; 0,15 + 0,85 x 1,0052 = 1,00442 -> 1,0044 ; 500 000 x 1,0044 = 502 200
  const r = run({ p0: '500000', k: '0,15', terms: [{ a: '0,85', i0: valueOf('BAT6', '2026-09'), i: valueOf('BAT6', '2026-10') }] });
  assert.deepEqual([fixed4(r.terms[0].ratio), fixed4(r.coef)], ['1,0052', '1,0044']);
  assert.equal(r.revised, 50220000n);
  assert.equal(r.revision, 220000n);
  const c = run({ p0: '500000', k: '0,15', mode: 'cut', terms: [{ a: '0,85', i0: '251,9', i: '253,2' }] });
  assert.equal(c.revision, 215000n);
});

test('limits: an amount above the maximum and a coefficient with more than 4 decimals are refused, not changed', () => {
  assert.deepEqual(run({ p0: '1 000 000 000 000', k: '0,15', terms: [{ a: '0,85', i0: '100', i: '110' }] }).errors, ['p0-max']);
  assert.equal(run({ p0: '999 999 999 999,99', k: '0,15', terms: [{ a: '0,85', i0: '100', i: '100' }] }).ok, true);
  assert.deepEqual(run({ p0: '1000', k: '0,15', terms: [{ a: '0,85001', i0: '100', i: '110' }] }).errors, ['adec1']);
  assert.deepEqual(run({ p0: '1000', k: '0,14999', terms: [{ a: '0,85', i0: '100', i: '110' }] }).errors, ['k-dec']);
  // trailing zeros are not extra precision
  assert.equal(run({ p0: '1000', k: '0,150000', terms: [{ a: '0,850', i0: '100', i: '110' }] }).ok, true);
});

test('checks: sum of coefficients, missing values, fixed part under 0,15 (warning only)', () => {
  assert.deepEqual(run({ p0: '1000', k: '0,15', terms: [{ a: '0,80', i0: '100', i: '110' }] }).errors, ['sum']);
  assert.deepEqual(run({ p0: '', k: '0,15', terms: [{ a: '0,85', i0: '100', i: '110' }] }).errors, ['p0']);
  assert.deepEqual(run({ p0: '1000', k: '0,15', terms: [{ a: '0,85', i0: '0', i: '110' }] }).errors, ['i01']);
  assert.deepEqual(run({ p0: '1000', k: '0,15', terms: [] }).errors, ['terms']);
  const low = run({ p0: '1000', k: '0,10', terms: [{ a: '0,90', i0: '100', i: '110' }] });
  assert.equal(low.ok, true);
  assert.deepEqual(low.warnings, ['k-min']);
  // 0,10 + 0,90 x 1,1 = 1,09 -> 1 090,00
  assert.equal(low.revised, 109000n);
});
