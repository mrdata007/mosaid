// node --test landing/tools/seo/outils/french-money-input.test.mjs
// Round 3 (#471): French money typing on every site tool. The comma is the decimal mark; space, no-break space (U+00A0)
// and narrow no-break space (U+202F) group thousands; a dot is also read as a decimal; when both a comma and a dot
// appear, the LAST one is the decimal mark. The comma is never dropped. Half-up centime rounding applies once.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import vm from 'node:vm';

const landing = join(import.meta.dirname, '../../..');
const sandbox = { self: {} };
vm.runInNewContext(readFileSync(join(landing, 'words.js'), 'utf8'), sandbox);
const { vatSplit, toCents, toBp, parseFrNumber, parseBids } = sandbox.self.MosaidWords;
const code = readFileSync(join(landing, 'outils.js'), 'utf8');

test('the exact Codex cases of #471 and the other spellings', () => {
  const cases = [
    ['1,005', 101n], ['1 234,565', 123457n], ['1 234,565', 123457n], ['1 234,565', 123457n],
    ['1.005', 101n], ['1 234.565', 123457n], ['1.234,56', 123456n], ['1,234.56', 123456n],
    ['1 234,56', 123456n], ['1 234,56', 123456n], ['1 234 567,89', 123456789n], ['1,234,567.89', 123456789n],
    ['1.234.567,89', 123456789n], ['1234,5', 123450n], ['0,005', 1n], ['0,004', 0n], ['12,', 1200n], [',5', 50n],
  ];
  for (const [raw, want] of cases) assert.equal(toCents(raw), want, JSON.stringify(raw));
  assert.equal(parseFrNumber('1,005'), 1.005);
  assert.equal(parseFrNumber('1 234,565'), 1234.565);
  assert.equal(toBp('5,5'), 550n);
  assert.equal(JSON.stringify(parseBids('1 080 000,50\n1150000,25; 1 210 000')), JSON.stringify([1080000.5, 1150000.25, 1210000]));
});

test('VAT converter: « 1,005 » -> 1.01 HT, 0.20 VAT, 1.21 TTC; « 1 234,565 » -> 1 234.57 HT', () => {
  const a = vatSplit('1,005', '20', 'ht');
  assert.deepEqual([a.ht, a.tva, a.ttc], [1.01, 0.2, 1.21]);
  const b = vatSplit('1 234,565', '20', 'ht');
  assert.equal(b.ht, 1234.57);
  assert.equal(b.htCents + b.tvaCents, b.ttcCents);
  const c = vatSplit('1,005', '20', 'ttc');
  assert.deepEqual([c.ht, c.tva, c.ttc], [0.84, 0.17, 1.01]);
  assert.equal(vatSplit('20,00', '5,5', 'ht').tvaCents, 110);
});

// Run the real outils.js against a tiny fake page.
function runTool(ids, rowValues = []) {
  const els = {};
  for (const [id, v] of Object.entries(ids)) els[id] = { id, value: v, innerHTML: '', textContent: '', addEventListener() {}, setAttribute() {}, querySelectorAll: () => [] };
  const rows = rowValues.map((v) => ({ value: v, addEventListener() {} }));
  if (els['rg-rows']) els['rg-rows'].querySelectorAll = (sel) => (sel === 'input[data-rg-row]' || sel === 'input' ? rows : []);
  const doc = { getElementById: (id) => els[id] ?? null, createElement: () => ({}) };
  vm.runInNewContext(code, { window: { MosaidWords: sandbox.self.MosaidWords }, document: doc, Intl, Number, Math, BigInt, String, Date });
  return els;
}

// Same amount, typed several ways: every tool must show exactly the same figures as for the plain dot-decimal text.
const spell = (int, frac) => {
  const g = int.replace(/\B(?=(\d{3})+(?!\d))/g, ' ');
  return [
    `${int},${frac}`, `${g},${frac}`, `${g.replaceAll(' ', ' ')},${frac}`, `${g.replaceAll(' ', ' ')},${frac}`,
    `${int}.${frac}`, `${g}.${frac}`, `${g.replaceAll(' ', ',')}.${frac}`, `${g.replaceAll(' ', '.')},${frac}`,
  ];
};
const AMOUNTS = [['1234', '565'], ['1', '005'], ['98765', '4325'], ['12345678', '125'], ['100', '05']];

const kit = (o) => ({ 'calc-kit': '', 'kit-amt': '1', 'kit-fr': '', 'kit-ar': '', 'kit-ice': '', 'kit-ice-out': '', 'kit-tva-mode': 'ht', 'kit-tva-amt': '1', 'kit-tva-rate': '20', 'kit-tva-out': '', ...o });
const devis = (o) => ({ 'calc-devis': '', 'dv-mat': '10', 'dv-chutes': '0', 'dv-heures': '0', 'dv-tauxh': '0', 'dv-fraisch': '0', 'dv-fg': '12', 'dv-marge': '20', 'dv-tva': '20', 'dv-out': '', ...o });
const rg = (o) => ({ 'calc-rg': '', 'rg-marche': '100000', 'rg-taux': '10', 'rg-plafond': '7', 'rg-tva': '20', 'rg-rows': '', 'rg-add': '', 'rg-out': '', ...o });
const sal = (o) => ({ 'calc-salaire': '', 'sal-montant-lbl': '', 'sal-montant': '8000', 'sal-anc': '0', 'sal-primes': '0', 'sal-exo': '0', 'sal-pers': '0', 'sal-cimr': '0', 'sal-out': '', ...o });

const tools = {
  'VAT converter (HT)': (v) => runTool(kit({ 'kit-tva-amt': v }))['kit-tva-out'].innerHTML,
  'VAT converter (TTC, 14 %)': (v) => runTool(kit({ 'kit-tva-mode': 'ttc', 'kit-tva-amt': v, 'kit-tva-rate': '14' }))['kit-tva-out'].innerHTML,
  'amount in words': (v) => { const e = runTool(kit({ 'kit-amt': v })); return `${e['kit-fr'].textContent}|${e['kit-ar'].textContent}`; },
  'quote & margin (material)': (v) => runTool(devis({ 'dv-mat': v, 'dv-chutes': '8' }))['dv-out'].innerHTML,
  'quote & margin (hourly rate, site costs)': (v) => runTool(devis({ 'dv-heures': '10', 'dv-tauxh': v, 'dv-fraisch': v }))['dv-out'].innerHTML,
  'retention (contract amount)': (v) => runTool(rg({ 'rg-marche': v }), ['1000'])['rg-out'].innerHTML,
  'retention (statement rows)': (v) => runTool(rg(), [v, v])['rg-out'].innerHTML,
  'salary (gross)': (v) => runTool(sal({ 'sal-montant': v }))['sal-out'].innerHTML,
  'salary (bonuses, exempt)': (v) => runTool(sal({ 'sal-primes': v, 'sal-exo': v }))['sal-out'].innerHTML,
  'fines loi 69-21': (v) => runTool({ 'calc-loi6921': '', 'l69-ttc': v, 'l69-emit': '2026-01-01', 'l69-delai': '60', 'l69-pay': '2026-03-20', 'l69-bam': '2,25', 'l69-maj': '0.85', 'l69-out': '' })['l69-out'].innerHTML,
  'reference price (estimate, my offer)': (v) => runTool({ 'calc-prix-ref': '', 'pr-type': 'travaux', 'pr-est': v, 'pr-mine': v, 'pr-bids': '1080000\n1150000', 'pr-out': '' })['pr-out'].innerHTML,
};

test('every site tool reads « 1,005 », « 1 234,565 » and the other spellings exactly like the dot form', () => {
  for (const [name, run] of Object.entries(tools)) {
    for (const [int, frac] of AMOUNTS) {
      const ref = run(`${int}.${frac}`);
      assert.ok(ref.length > 1, `${name}: shows a result`);
      for (const typed of spell(int, frac)) assert.equal(run(typed), ref, `${name}: ${JSON.stringify(typed)}`);
    }
  }
});

test('rates: a typed comma is not lost (7,5 % is 7.5 %, not 75 %)', () => {
  const run = (rate) => runTool(rg({ 'rg-taux': rate, 'rg-plafond': '20' }), ['100000'])['rg-out'].innerHTML;
  assert.equal(run('7,5'), run('7.5'));
  assert.notEqual(run('7,5'), run('75'));
});

test('sweep: 20 000 typed amounts in 4 comma spellings give the same centimes as the dot form', () => {
  let n = 0;
  for (let c = 0; c < 5000; c++) {
    const int = String(Math.floor(c / 100) * 13 + 1000);
    const frac = `${String(c % 100).padStart(2, '0')}${c % 10}`;
    const want = toCents(`${int}.${frac}`);
    const hi = int.slice(0, -3);
    const lo = int.slice(-3);
    for (const typed of [`${int},${frac}`, `${hi} ${lo},${frac}`, `${hi} ${lo},${frac}`, `${hi} ${lo},${frac}`]) {
      assert.equal(toCents(typed), want, JSON.stringify(typed));
      n++;
    }
  }
  assert.equal(n, 20000);
});

test('page markup: no field is type=number (the browser would drop the comma); money fields are text with a decimal keyboard', () => {
  const dir = join(landing, 'outils');
  const files = readdirSync(dir).filter((x) => x.endsWith('.html'));
  const all = files.map((f) => readFileSync(join(dir, f), 'utf8')).join('\n');
  assert.equal(/type="number"/.test(all), false, 'type="number" found in a tool page');
  assert.equal(/type="number"/.test(code), false, 'outils.js: dynamic rows must not be type=number');
  const ids = ['kit-amt', 'kit-tva-amt', 'dv-mat', 'dv-chutes', 'dv-heures', 'dv-tauxh', 'dv-fraisch', 'dv-fg', 'dv-marge', 'rg-marche', 'rg-taux', 'rg-plafond', 'rg-r-1', 'sal-montant', 'sal-primes', 'sal-exo', 'l69-ttc', 'l69-bam', 'l69-maj', 'pr-est', 'pr-mine'];
  for (const id of ids) assert.match(all, new RegExp(`<input id="${id}" type="text" inputmode="decimal"`), id);
});

test('sign-up pages: no inline <style> (site CSP is style-src self), they link signup.css which hides [hidden] (#472)', () => {
  for (const f of ['index.html', 'ar.html']) {
    const html = readFileSync(join(landing, 'inscription', f), 'utf8');
    assert.equal(/<style[\s>]/.test(html), false, `${f}: inline <style>`);
    assert.match(html, /<link rel="stylesheet" href="signup\.css\?v=[0-9a-f]{8}">/, f);
  }
  const css = readFileSync(join(landing, 'inscription', 'signup.css'), 'utf8');
  assert.match(css, /\[hidden\]\s*\{\s*display:\s*none\s*!important/);
});
