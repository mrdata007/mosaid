// node --test landing/tools/seo/outils/calc.test.mjs
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import vm from 'node:vm';

const sandbox = { self: {} };
vm.runInNewContext(readFileSync(join(import.meta.dirname, '../../../words.js'), 'utf8'), sandbox);
const { vatSplit, parseFrNumber, parseBids } = sandbox.self.MosaidWords;

test('VAT: HT + TVA = TTC to the centime on 600 random amounts, both directions', () => {
  let seed = 12345;
  const rnd = () => ((seed = (seed * 1664525 + 1013904223) % 4294967296) / 4294967296);
  const rates = [0, 7, 10, 14, 20];
  for (let i = 0; i < 600; i++) {
    const cents = Math.floor(rnd() * 100000000);
    const rate = rates[i % rates.length];
    for (const mode of ['ht', 'ttc']) {
      const r = vatSplit(cents / 100, rate, mode);
      assert.equal(r.htCents + r.tvaCents, r.ttcCents, `${mode} ${cents / 100} @ ${rate}`);
      assert.equal(r[mode === 'ht' ? 'htCents' : 'ttcCents'], cents);
    }
  }
});

test('VAT: the amounts of issue #437', () => {
  const a = vatSplit(100.05, 20, 'ttc');
  assert.deepEqual([a.ht, a.tva, a.ttc], [83.38, 16.67, 100.05]);
  const b = vatSplit(100.05, 10, 'ht');
  assert.deepEqual([b.ht, b.tva, b.ttc], [100.05, 10.01, 110.06]);
});

test('French numbers', () => {
  const cases = [
    ['90000,75', 90000.75], ['1 234,56', 1234.56], ['1 234,56', 1234.56], ['1 234,56', 1234.56],
    ['1234.56', 1234.56], ['1.234,56', 1234.56], ['1,234.56', 1234.56], ['1 234 567,8', 1234567.8],
    ['1.234.567', 1234567], ['100000', 100000], [' 0,5 ', 0.5],
  ];
  for (const [raw, want] of cases) assert.equal(parseFrNumber(raw), want, raw);
  for (const bad of ['', 'abc', '12abc', null]) assert.ok(Number.isNaN(parseFrNumber(bad)), String(bad));
});

test('bids: decimal comma stays one bid (issue #438)', () => {
  assert.deepEqual([...parseBids('90000,75\n110000,25')], [90000.75, 110000.25]);
  assert.deepEqual([...parseBids('1 234,56\n2 000,00')], [1234.56, 2000]);
  assert.deepEqual([...parseBids('90000; 110000')], [90000, 110000]);
  assert.deepEqual([...parseBids('90000, 110000')], [90000, 110000]);
  assert.deepEqual([...parseBids('90000.75\n\n0\nx')], [90000.75]);
});
