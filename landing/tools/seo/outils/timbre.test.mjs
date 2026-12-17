// node --test landing/tools/seo/outils/timbre.test.mjs
// Stamp duty calculator (landing/timbre.js): 0,25 % of the part of an invoice settled in cash (CGI 2026, art. 252-I-B),
// integer centimes, one rounding half up. Cases are the worked example of outils/calculateur-droit-de-timbre-maroc.html
// and of the Excel register (modeles/files/modele-droit-timbre-especes.xlsx).
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import vm from 'node:vm';

const sandbox = { self: {} };
for (const f of ['words.js', 'timbre.js']) vm.runInNewContext(readFileSync(join(import.meta.dirname, '../../../', f), 'utf8'), sandbox);
const { compute, money, render } = sandbox.self.MosaidTimbre;
const run = (total, cash) => {
  const r = compute({ total, cash });
  return { ...r, errors: [...r.errors] };
};

test('worked example: three cash receipts of the month give 12,00 + 3,13 + 15,00 = 30,13 DH', () => {
  const a = run('4 800', '');
  const b = run('1 250', '1250');
  const c = run('18 000,00', '6 000');
  assert.deepEqual([a.duty, b.duty, c.duty], [1200n, 313n, 1500n]);
  assert.equal(money(a.duty + b.duty + c.duty), '30,13');
  assert.equal(a.cash, 480000n); // empty cash field = the whole invoice paid in cash
});

test('half up to the centime, read digit by digit (no float)', () => {
  assert.equal(run('1', '').duty, 0n); // 0,0025 DH
  assert.equal(run('2', '').duty, 1n); // 0,005 -> 0,01
  assert.equal(run('1 234 567,89', '').duty, 308642n); // 3 086,419725 -> 3 086,42
  assert.equal(money(run('1 234 567,89', '').duty), '3 086,42');
  assert.equal(run('100.10', '').duty, 25n); // 0,25025 -> 0,25
});

test('nothing paid in cash: no duty, and the page says why', () => {
  const r = run('5 000', '0');
  assert.equal(r.ok, true);
  assert.equal(r.duty, 0n);
  assert.match(render(compute({ total: '5 000', cash: '0' })), /250-II-2°/);
});

test('errors: missing total, cash above the invoice, unreadable cash, too large', () => {
  assert.deepEqual(run('', '').errors, ['total']);
  assert.deepEqual(run('0', '').errors, ['total']);
  assert.deepEqual(run('1 000', '1 500').errors, ['cash-over']);
  assert.deepEqual(run('1 000', 'abc').errors, ['cash']);
  assert.deepEqual(run('1000000000000', '').errors, ['max']);
  assert.match(render(compute({ total: '1 000', cash: '1 500' })), /ne peut pas dépasser/);
});
