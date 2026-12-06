// node --test landing/tools/seo/outils/centimes.test.mjs
// Round 2 (#452-#454): one centime rule (integer centimes, rounded once, half up) for every money figure on the site.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import vm from 'node:vm';

const sandbox = { self: {} };
vm.runInNewContext(readFileSync(join(import.meta.dirname, '../../../words.js'), 'utf8'), sandbox);
const { vatSplit, toCents, toBp } = sandbox.self.MosaidWords;

test('centime parsing reads the typed text exactly, half up (#452)', () => {
  const cases = [
    ['1.005', 101n], ['1,005', 101n], ['1.015', 102n], ['10.075', 1008n], ['0.145', 15n], ['0.144', 14n], ['0.1449999', 14n],
    ['100.05', 10005n], ['1 234,565', 123457n], ['0', 0n], ['', 0n], ['abc', 0n], ['-5', 0n], ['.5', 50n], ['5.', 500n],
    ['999999999999.995', 99999999999999n], ['1e3', 0n],
  ];
  for (const [raw, want] of cases) assert.equal(toCents(raw), want, raw);
  assert.equal(toCents(1.005), 101n); // a number is read through its decimal text too, not through float x 100
  assert.equal(toBp('5.5'), 550n);
  assert.equal(toBp('20'), 2000n);
});

test('VAT converter: the exact Codex cases of #452, all five rates, both directions', () => {
  const a = vatSplit('1.005', 20, 'ttc');
  assert.deepEqual([a.ht, a.tva, a.ttc], [0.84, 0.17, 1.01]);
  const b = vatSplit('1.005', 20, 'ht');
  assert.deepEqual([b.ht, b.tva, b.ttc], [1.01, 0.2, 1.21]);
  for (const typed of ['1.005', '1.015', '10.075', '0.145']) {
    const want = toCents(typed);
    for (const rate of [20, 14, 10, 7, 0]) {
      for (const mode of ['ht', 'ttc']) {
        const r = vatSplit(typed, rate, mode);
        assert.equal(BigInt(r[mode === 'ht' ? 'htCents' : 'ttcCents']), want, `${typed} ${rate} ${mode}`);
        assert.equal(r.htCents + r.tvaCents, r.ttcCents);
      }
    }
  }
});

test('VAT sweep: 80 000 typed amounts incl. every half-centime, 5 rates, both directions', () => {
  const rates = [20, 14, 10, 7, 0];
  let n = 0;
  for (let c = 0; c < 4000; c++) {
    const base = `${Math.floor(c / 100)}.${String(c % 100).padStart(2, '0')}`;
    for (const typed of [base, `${base}5`]) {
      const want = toCents(typed);
      for (const rate of rates) {
        for (const mode of ['ht', 'ttc']) {
          const r = vatSplit(typed, rate, mode);
          assert.equal(r.htCents + r.tvaCents, r.ttcCents, `${typed} ${rate} ${mode}`);
          assert.equal(BigInt(r[mode === 'ht' ? 'htCents' : 'ttcCents']), want, `${typed} ${rate} ${mode}`);
          n++;
        }
      }
    }
  }
  assert.equal(n, 80000);
});

// Run the real outils.js against a tiny fake page, so the figures shown on screen are the ones tested.
function runTool(ids, rowValues = []) {
  const els = {};
  for (const [id, v] of Object.entries(ids)) els[id] = { id, value: v, innerHTML: '', addEventListener() {}, querySelectorAll: () => [] };
  const rows = rowValues.map((v) => ({ value: v, addEventListener() {} }));
  if (els['rg-rows']) els['rg-rows'].querySelectorAll = (sel) => (sel === 'input[data-rg-row]' || sel === 'input' ? rows : []);
  const doc = { getElementById: (id) => els[id] ?? null, createElement: () => ({}) };
  vm.runInNewContext(readFileSync(join(import.meta.dirname, '../../../outils.js'), 'utf8'), {
    window: { MosaidWords: sandbox.self.MosaidWords }, document: doc, Intl, Number, Math, BigInt, String,
  });
  return els;
}
const toC = (s) => Math.round(Number(s.replace(/[^\d,]/g, '').replace(',', '.')) * 100);
const kpi = (html, label) => toC(new RegExp(`${label}</span><span class="calc__kpi-val">([^<]+) DH</span>`).exec(html)[1]);
const tvaRow = (html) => toC(/TVA \(\d+ %\)<\/td><td class="num">([^<]+) DH/.exec(html)[1]);

const devisIds = (o = {}) => ({
  'calc-devis': '', 'dv-mat': '100.05', 'dv-chutes': '0', 'dv-heures': '0', 'dv-tauxh': '0', 'dv-fraisch': '0', 'dv-fg': '0',
  'dv-marge': '0', 'dv-tva': '10', 'dv-out': '', ...o,
});

test('quote simulator: 100.05 HT at 10 % shows 100.05 + 10.01 = 110.06 (#453)', () => {
  const html = runTool(devisIds())['dv-out'].innerHTML;
  assert.equal(kpi(html, 'Prix de vente HT'), 10005);
  assert.equal(tvaRow(html), 1001);
  assert.equal(kpi(html, 'Prix de vente TTC'), 11006);
});

test('quote simulator sweep: HT + TVA = TTC on screen, TTC = HT + VAT and PV = revient + marge', () => {
  let seed = 7;
  const rnd = (m) => Math.floor(((seed = (seed * 1664525 + 1013904223) % 4294967296) / 4294967296) * m);
  for (let i = 0; i < 500; i++) {
    const ids = devisIds({
      'dv-mat': `${rnd(5000)}.${String(rnd(100)).padStart(2, '0')}${rnd(10)}`, 'dv-chutes': String(rnd(15)), 'dv-heures': `${rnd(300)}.${rnd(100)}`,
      'dv-tauxh': `${rnd(200)}.${rnd(100)}`, 'dv-fraisch': `${rnd(900)}.${rnd(1000)}`, 'dv-fg': String(rnd(25)), 'dv-marge': `${rnd(40)}.5`,
      'dv-tva': String([20, 14, 10, 7, 0][i % 5]),
    });
    const html = runTool(ids)['dv-out'].innerHTML;
    assert.equal(kpi(html, 'Prix de vente HT') + tvaRow(html), kpi(html, 'Prix de vente TTC'), JSON.stringify(ids));
    const lines = [...html.matchAll(/<td class="num">(?:<strong>)?([^<·]+) DH(?:<\/strong>)?<\/td>/g)].map((m) => toC(m[1]));
    // rows: matieres, main-d'oeuvre, frais chantier, frais generaux, marge (+ the TVA row last)
    const debourse = lines[0] + lines[1] + lines[2];
    assert.equal(kpi(html, 'Déboursé sec'), debourse, JSON.stringify(ids));
    assert.equal(kpi(html, 'Prix de revient complet'), debourse + lines[3], JSON.stringify(ids));
    assert.equal(kpi(html, 'Prix de vente HT'), debourse + lines[3] + lines[4], JSON.stringify(ids));
  }
});

const rgIds = (o = {}) => ({ 'calc-rg': '', 'rg-marche': '10000', 'rg-taux': '10', 'rg-plafond': '7', 'rg-tva': '10', 'rg-rows': '', 'rg-add': '', 'rg-out': '', ...o });
const rgRows = (html) =>
  [...html.matchAll(/<tr>\s*<td>Décompte[\s\S]*?<\/tr>/g)].map((m) => [...m[0].matchAll(/<td class="num">(?:<strong>)?([^<]+) DH(?:<\/strong>)?<\/td>/g)].map((x) => toC(x[1])));

test('retention simulator: three 100.05 HT statements total 330.18 TTC and 33.03 retention (#454)', () => {
  const html = runTool(rgIds(), ['100.05', '100.05', '100.05'])['rg-out'].innerHTML;
  assert.equal(kpi(html, 'Travaux cumulés TTC'), 33018);
  assert.equal(kpi(html, 'RG retenue cumulée'), 3303);
  const rows = rgRows(html);
  assert.deepEqual(rows[0].slice(0, 4), [10005, 11006, 1101, 1101]); // HT, TTC, deduction, cumulative deduction
  assert.deepEqual(rows.map((r) => r[2]), [1101, 1101, 1101]);
});

test('retention simulator sweep: every total is the sum of the displayed lines, retention comes from the displayed TTC', () => {
  let seed = 99;
  const rnd = (m) => Math.floor(((seed = (seed * 1664525 + 1013904223) % 4294967296) / 4294967296) * m);
  for (let i = 0; i < 400; i++) {
    const lines = Array.from({ length: 1 + rnd(5) }, () => `${rnd(900)}.${String(rnd(100)).padStart(2, '0')}${rnd(10)}`);
    const taux = [5, 10, 7.5][rnd(3)];
    const ids = rgIds({ 'rg-marche': String(1000 + rnd(50000)), 'rg-taux': String(taux), 'rg-tva': String([20, 14, 10, 7, 0][i % 5]) });
    const html = runTool(ids, lines)['rg-out'].innerHTML;
    const rows = rgRows(html); // [ht, ttc, deduction, cumulative, net]
    const cumTtc = kpi(html, 'Travaux cumulés TTC');
    const cumRg = kpi(html, 'RG retenue cumulée');
    const net = kpi(html, 'Total net à payer');
    const ctx = JSON.stringify({ ids, lines });
    assert.equal(rows.reduce((s, r) => s + r[1], 0), cumTtc, ctx);
    assert.equal(rows.reduce((s, r) => s + r[2], 0), cumRg, ctx);
    assert.equal(rows.reduce((s, r) => s + r[4], 0), net, ctx);
    assert.equal(rows.at(-1)[3], cumRg, ctx);
    rows.forEach((r) => assert.equal(r[1] - r[2], r[4], ctx));
  }
});
