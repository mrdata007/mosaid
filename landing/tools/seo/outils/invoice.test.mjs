// node --test landing/tools/seo/outils/invoice.test.mjs
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import vm from 'node:vm';

const sandbox = { self: {} };
for (const f of ['words.js', 'invoice.js']) vm.runInNewContext(readFileSync(join(import.meta.dirname, '../../../', f), 'utf8'), sandbox);
const I = sandbox.self.MosaidInvoice;
const NB = ' ';

test('empty invoice and empty lines give zero everywhere', () => {
  for (const input of [undefined, {}, { lines: [] }, { lines: [{}, { qty: '', price: '' }] }]) {
    const r = I.compute(input);
    assert.equal(r.htCents, 0);
    assert.equal(r.vatCents, 0);
    assert.equal(r.ttcCents, 0);
    assert.deepEqual(JSON.parse(JSON.stringify(r.vatGroups)), []);
  }
});

test('one line at 20 %: 40 x 900 DH = 36 000 HT, 7 200 TVA, 43 200 TTC', () => {
  const r = I.compute({ lines: [{ qty: '40', price: '900', discount: '', vat: '20' }] });
  assert.equal(r.htCents, 3600000);
  assert.equal(r.vatCents, 720000);
  assert.equal(r.ttcCents, 4320000);
  assert.deepEqual(JSON.parse(JSON.stringify(r.vatGroups)), [{ rateBp: 2000, baseCents: 3600000, vatCents: 720000 }]);
});

test('mixed rates: one VAT row per rate, highest rate first, TTC = HT + TVA', () => {
  const r = I.compute({
    lines: [
      { qty: '2', price: '100', vat: '20' }, // 200,00
      { qty: '1', price: '50', vat: '7' }, // 50,00
      { qty: '3', price: '10', vat: '20' }, // 30,00
      { qty: '1', price: '80', vat: '0' }, // 80,00
      { qty: '1', price: '100', vat: '14' }, // 100,00
    ],
  });
  assert.equal(r.htCents, 46000);
  assert.deepEqual(JSON.parse(JSON.stringify(r.vatGroups)), [
    { rateBp: 2000, baseCents: 23000, vatCents: 4600 },
    { rateBp: 1400, baseCents: 10000, vatCents: 1400 },
    { rateBp: 700, baseCents: 5000, vatCents: 350 },
    { rateBp: 0, baseCents: 8000, vatCents: 0 },
  ]);
  assert.equal(r.vatCents, 6350);
  assert.equal(r.ttcCents, 52350);
});

test('0 % line still appears in the HT total and gets a 0,00 VAT row', () => {
  const r = I.compute({ lines: [{ qty: '1', price: '1000', vat: '0' }] });
  assert.equal(r.htCents, 100000);
  assert.equal(r.vatCents, 0);
  assert.equal(r.ttcCents, 100000);
  assert.deepEqual(JSON.parse(JSON.stringify(r.vatGroups)), [{ rateBp: 0, baseCents: 100000, vatCents: 0 }]);
});

test('line discount: 10 % off 3 x 99,99 DH', () => {
  const l = I.computeLine({ qty: '3', price: '99,99', discount: '10', vat: '20' });
  assert.equal(l.grossCents, 29997);
  assert.equal(l.discountCents, 3000); // 2999,7 centimes rounded half up
  assert.equal(l.htCents, 26997);
});

test('discount above 100 % is capped, negative or unreadable discount is 0', () => {
  assert.equal(I.computeLine({ qty: '1', price: '100', discount: '150' }).htCents, 0);
  assert.equal(I.computeLine({ qty: '1', price: '100', discount: '-5' }).htCents, 10000);
  assert.equal(I.computeLine({ qty: '1', price: '100', discount: 'abc' }).htCents, 10000);
});

test('rounding to the centime, half up, once per line', () => {
  // 1,5 x 0,01 DH = 0,015 -> 0,02
  assert.equal(I.computeLine({ qty: '1,5', price: '0,01' }).htCents, 2);
  // 1,005 DH typed as text is read exactly: 100,5 centimes -> 101
  assert.equal(I.computeLine({ qty: '1', price: '1,005' }).htCents, 101);
  // 0,33 x 10 = 3,3 DH exactly, no float noise
  assert.equal(I.computeLine({ qty: '10', price: '0,33' }).htCents, 330);
});

test('VAT is rounded once per rate on the sum of lines (not per line)', () => {
  // three lines of 0,03 DH at 20 %: per line 0,006 -> 0,01 each (0,03 total), on the sum 0,09 x 20 % = 0,018 -> 0,02
  const r = I.compute({ lines: Array(3).fill({ qty: '1', price: '0,03', vat: '20' }) });
  assert.equal(r.htCents, 9);
  assert.equal(r.vatCents, 2);
  assert.equal(r.ttcCents, 11);
});

test('typed French numbers: spaces, comma and dot decimals', () => {
  const r = I.compute({ lines: [{ qty: '1', price: '1 234,56', vat: '20' }, { qty: '1', price: '1234.56', vat: '20' }] });
  assert.equal(r.htCents, 246912);
});

test('unreadable, negative or zero quantity makes a zero line', () => {
  for (const qty of ['', 'x', '-3', '0']) assert.equal(I.computeLine({ qty, price: '100', vat: '20' }).htCents, 0);
});

test('total discount is the sum of line discounts', () => {
  const r = I.compute({ lines: [{ qty: '1', price: '100', discount: '10', vat: '20' }, { qty: '2', price: '50', discount: '50', vat: '20' }] });
  assert.equal(r.discountCents, 1000 + 5000);
  assert.equal(r.htCents, 9000 + 5000);
});

test('money display: 1 234,56 DH with Western digits and no-break spaces', () => {
  assert.equal(I.fmtMoney(123456), `1${NB}234,56${NB}DH`);
  assert.equal(I.fmtMoney(0), `0,00${NB}DH`);
  assert.equal(I.fmtMoney(5), `0,05${NB}DH`);
  assert.equal(I.fmtMoney(123456789), `1${NB}234${NB}567,89${NB}DH`);
  assert.match(I.fmtMoney(987654321), /^[0-9 ,]+DH$/);
});

test('rate display', () => {
  assert.equal(I.fmtRate(2000), `20${NB}%`);
  assert.equal(I.fmtRate(550), `5,5${NB}%`);
  assert.equal(I.fmtRate(0), `0${NB}%`);
});

test('amount in words: French sentence part in lower case, Arabic present', () => {
  assert.equal(I.wordsFr(4320000), 'quarante-trois mille deux cents dirhams');
  assert.equal(I.wordsFr(12345), 'cent vingt-trois dirhams et quarante-cinq centimes');
  assert.ok(I.wordsAr(4320000).length > 5);
});

test('ICE check: empty, wrong format, key mismatch, valid', () => {
  assert.equal(I.iceCheck('').state, 'empty');
  assert.equal(I.iceCheck('   ').state, 'empty');
  assert.equal(I.iceCheck('12345').state, 'format');
  assert.equal(I.iceCheck('12345').count, 5);
  assert.equal(I.iceCheck('12345678900001X').state, 'format');
  assert.equal(I.iceCheck('123456789000014').state, 'ok'); // sample number of the ICE tool page
  assert.equal(I.iceCheck('123 456 789 000 014').state, 'ok'); // spaces are ignored
  const bad = I.iceCheck('123456789000015');
  assert.equal(bad.state, 'key');
  assert.equal(bad.expected, '14');
});

test('date display', () => {
  assert.equal(I.fmtDate('2026-10-12'), '12/10/2026');
  assert.equal(I.fmtDate(''), '');
});
