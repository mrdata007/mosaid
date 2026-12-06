// node --test landing/tools/seo/outils/words.test.mjs
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import vm from 'node:vm';
import { CASES } from './words.cases.mjs';

// words.js is a plain browser script: run it in a sandbox the way a page does.
const sandbox = { self: {} };
vm.runInNewContext(readFileSync(join(import.meta.dirname, '../../../words.js'), 'utf8'), sandbox);
const { toFrenchDirhams, toArabicDirhams, splitAmount } = sandbox.self.MosaidWords;

test('at least 25 cases', () => assert.ok(CASES.length >= 25));

for (const [amount, fr, ar] of CASES) {
  test(`${amount} in French`, () => assert.equal(toFrenchDirhams(amount), fr));
  test(`${amount} in Arabic`, () => assert.equal(toArabicDirhams(amount), ar));
}

test('rounds to 2 decimals before splitting (never 100 centimes)', () => {
  assert.deepEqual({ ...splitAmount(0.995) }, { whole: 1, cents: 0 });
  assert.deepEqual({ ...splitAmount(12.999) }, { whole: 13, cents: 0 });
  assert.deepEqual({ ...splitAmount(0.994) }, { whole: 0, cents: 99 });
  for (const a of [0.995, 1.995, 99.999, 0.9999]) {
    assert.doesNotMatch(toFrenchDirhams(a), /cent centimes/);
    assert.ok(splitAmount(a).cents < 100);
  }
});

test('no accusative tanwin after round amounts, no digits in the output', () => {
  for (const a of [100, 200, 1000, 1000000]) assert.doesNotMatch(toArabicDirhams(a), /درهماً/);
  for (const [a] of CASES) assert.doesNotMatch(toArabicDirhams(a) + toFrenchDirhams(a), /[0-9٠-٩]/);
});

test('bad input is zero', () => {
  assert.equal(toFrenchDirhams(NaN), 'Zéro dirham');
  assert.equal(toFrenchDirhams(-5), 'Zéro dirham');
});
