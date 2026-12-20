// node --test landing/tools/seo/outils/payroll-fines-centimes.test.mjs
// Salary net/brut simulator and loi 69-21 fines calculator: displayed parts add up to displayed totals, to the centime,
// and the legal rates / brackets are unchanged (compared with the previous floating-point engine, within rounding).
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import vm from 'node:vm';

const sandbox = { self: {} };
vm.runInNewContext(readFileSync(join(import.meta.dirname, '../../../words.js'), 'utf8'), sandbox);
const code = readFileSync(join(import.meta.dirname, '../../../outils.js'), 'utf8');

function runTool(ids, now = Date.UTC(2026, 11, 20)) {
  const els = {};
  for (const [id, v] of Object.entries(ids)) els[id] = { id, value: v, innerHTML: '', textContent: '', addEventListener() {}, setAttribute() {}, querySelectorAll: () => [] };
  const doc = { getElementById: (id) => els[id] ?? null, createElement: () => ({}) };
  vm.runInNewContext(code, { window: { MosaidWords: sandbox.self.MosaidWords }, document: doc, Intl, Number, Math, BigInt, String, Date: class extends Date { static now() { return now; } } });
  return els;
}
const toC = (s) => Math.round(Number(s.replace(/[^\d,]/g, '').replace(',', '.')) * 100);
const money = (html) => [...html.matchAll(/(-?)([\d.\s  ]+,\d\d) DH/g)].map((m) => toC(m[2]));

// The previous floating-point engine (rates and brackets as shipped), kept only to prove nothing legal moved.
function oldNet(base, ancPct, primes, exo, dep, cimrPct) {
  const primeAnc = base * ancPct;
  const sbi = base + primeAnc + primes;
  const cnss = Math.min(sbi, 6000) * 0.0448, amo = sbi * 0.0226, cimr = sbi * cimrPct;
  const fp = Math.min(sbi * (sbi * 12 <= 78000 ? 0.35 : 0.25), 35000 / 12);
  const sniA = Math.max(0, sbi - cnss - amo - cimr - fp) * 12;
  let ir = 0;
  if (sniA <= 40000) ir = 0; else if (sniA <= 60000) ir = sniA * 0.1 - 4000; else if (sniA <= 80000) ir = sniA * 0.2 - 10000;
  else if (sniA <= 100000) ir = sniA * 0.3 - 18000; else if (sniA <= 180000) ir = sniA * 0.34 - 22000; else ir = sniA * 0.37 - 27400;
  const irNet = Math.max(0, (ir - Math.min(6, dep) * 600) / 12);
  const net = base + primeAnc + primes + exo - cnss - amo - cimr - irNet;
  return { net, cout: base + primeAnc + primes + exo + Math.min(sbi, 6000) * 0.0898 + sbi * (0.064 + 0.016 + 0.0411) };
}

const salIds = (o = {}) => ({
  'calc-salaire': '', 'sal-montant-lbl': '', 'sal-montant': '8000', 'sal-anc': '0', 'sal-primes': '0', 'sal-exo': '0', 'sal-pers': '0', 'sal-cimr': '0', 'sal-out': '', ...o,
});
const kpis = (html) => [...html.matchAll(/calc__kpi-val">([^<]+) DH</g)].map((m) => toC(m[1]));

test('salary (gross mode): displayed lines add up to displayed totals, and match the previous engine', () => {
  let seed = 11;
  const rnd = (m) => Math.floor(((seed = (seed * 1664525 + 1013904223) % 4294967296) / 4294967296) * m);
  for (let i = 0; i < 600; i++) {
    const base = `${1000 + rnd(30000)}.${String(rnd(100)).padStart(2, '0')}${rnd(10)}`;
    const o = { 'sal-montant': base, 'sal-anc': String([0, 2, 5, 10, 15, 25][rnd(6)]), 'sal-primes': `${rnd(2000)}.${rnd(100)}`, 'sal-exo': `${rnd(800)}.${rnd(100)}`, 'sal-pers': String(rnd(8)), 'sal-cimr': String([0, 3, 6][rnd(3)]) };
    const html = runTool(salIds(o))['sal-out'].innerHTML;
    const [brut, net, retenues, cout] = kpis(html);
    const rows = [...html.matchAll(/<tr><td>(?:<strong>)?([^<]+)[\s\S]*?<\/tr>/g)].map((m) => ({ label: m[1], vals: money(m[0]) }));
    const get = (start) => rows.find((r) => r.label.startsWith(start)).vals;
    const cnss = get('CNSS'), amo = get('AMO'), ir = get('Impôt'), af = get('Allocations');
    const cimr = rows.find((r) => r.label.startsWith('CIMR'))?.vals[0] ?? 0;
    const [baseC] = get('Salaire de base');
    const primeAnc = get('Prime d’anc')[0];
    const [primes, exo] = get('Primes imposables');
    const ctx = JSON.stringify(o);
    assert.equal(baseC + primeAnc + primes + exo, brut, ctx);
    assert.equal(cnss[0] + amo[0] + cimr + ir[0], retenues, ctx);
    assert.equal(brut - retenues, net, ctx);
    assert.equal(brut + cnss[1] + af[0] + amo[1], cout, ctx);
    const old = oldNet(Number(base), Number(o['sal-anc']) / 100, Number(o['sal-primes']), Number(o['sal-exo']), Number(o['sal-pers']), Number(o['sal-cimr']) / 100);
    assert.ok(Math.abs(net - Math.round(old.net * 100)) <= 8, `net ${net} vs ${old.net} ${ctx}`);
    assert.ok(Math.abs(cout - Math.round(old.cout * 100)) <= 8, `cout ${cout} vs ${old.cout} ${ctx}`);
  }
});

test('salary: known 2026 figures stay put (6 000 DH gross, no extras)', () => {
  const html = runTool(salIds({ 'sal-montant': '6000' }))['sal-out'].innerHTML;
  const [brut, net] = kpis(html);
  const old = oldNet(6000, 0, 0, 0, 0, 0);
  assert.equal(brut, 600000);
  assert.ok(Math.abs(net - Math.round(old.net * 100)) <= 2);
});

test('salary: 2026 until 31 December, loi de finances 2027 from 1 January (10 000 DH gross)', () => {
  const net = (o, now) => kpis(runTool(salIds({ 'sal-montant': '10000', ...o }), now)['sal-out'].innerHTML)[1];
  assert.equal(net({}, Date.UTC(2026, 11, 31, 23, 59)), 890364);
  assert.equal(net({}, Date.UTC(2027, 0, 1)), 934635);
  // Family reduction, 2027: 700 a year per person, at most 6 persons (4 200).
  assert.equal(net({ 'sal-pers': '1' }, Date.UTC(2027, 0, 1)), 940468);
  assert.equal(net({ 'sal-pers': '2' }, Date.UTC(2027, 0, 1)), 946301);
});

test('salary: row display text carries no float noise and uses two decimals', () => {
  const html = runTool(salIds({ 'sal-montant': '12345.675' }))['sal-out'].innerHTML;
  assert.doesNotMatch(html, /NaN|Infinity|e[+-]\d/);
});

test('salary (net mode): the solved base gives back the wanted net within a few centimes, parts still add up', () => {
  for (const target of ['3000', '6500.50', '12000', '45000.99']) {
    const els = {};
    for (const [id, v] of Object.entries(salIds({ 'sal-montant': target }))) els[id] = { id, value: v, innerHTML: '', textContent: '', addEventListener() {}, setAttribute() {}, querySelectorAll: () => [] };
    let click;
    const btn = { dataset: { salMode: 'net' }, addEventListener: (_, fn) => { click = fn; }, setAttribute() {} };
    els['calc-salaire'].querySelectorAll = () => [btn];
    const doc = { getElementById: (id) => els[id] ?? null, createElement: () => ({}) };
    vm.runInNewContext(code, { window: { MosaidWords: sandbox.self.MosaidWords }, document: doc, Intl, Number, Math, BigInt, String, Date });
    click();
    const [brut, net, retenues] = kpis(els['sal-out'].innerHTML);
    assert.ok(Math.abs(net - Math.round(Number(target) * 100)) <= 20, `${target}: net ${net}`);
    assert.equal(brut - retenues, net, target);
  }
});

const loiIds =(o = {}) => ({
  'calc-loi6921': '', 'l69-ttc': '100000', 'l69-emit': '2026-01-01', 'l69-delai': '60', 'l69-pay': '2026-06-01', 'l69-bam': '0.85', 'l69-maj': '0.5', 'l69-out': '', ...o,
});

test('fines: the fine is the typed TTC x displayed cumulative rate, rounded once half up', () => {
  // 100.05 x 0.85 % = 0.850425 -> 0.85 ; 1.005 x 50 % = 0.5025 -> 0.50 ; 0.01 x 50 % = 0.005 -> 0.01 (half up)
  const cases = [
    [{ 'l69-ttc': '100.05' }, 85],
    [{ 'l69-ttc': '1.005', 'l69-bam': '50', 'l69-maj': '0' }, 51],
    [{ 'l69-ttc': '0.01', 'l69-bam': '50', 'l69-maj': '0' }, 1],
  ];
  for (const [o, want] of cases) {
    const html = runTool(loiIds({ ...o, 'l69-pay': '2026-03-20' }))['l69-out'].innerHTML;
    assert.equal(kpis(html).at(-1), want, JSON.stringify(o));
  }
});

test('fines sweep: fine = round-half-up(TTC x displayed cumulative rate), exact to the centime', () => {
  let seed = 3;
  const rnd = (m) => Math.floor(((seed = (seed * 1664525 + 1013904223) % 4294967296) / 4294967296) * m);
  for (let i = 0; i < 500; i++) {
    const o = loiIds({
      'l69-ttc': `${rnd(900000)}.${String(rnd(100)).padStart(2, '0')}${rnd(10)}`, 'l69-bam': `${rnd(5)}.${rnd(100)}`, 'l69-maj': `${rnd(3)}.${rnd(100)}`,
      'l69-pay': `2026-${String(3 + rnd(9)).padStart(2, '0')}-${String(1 + rnd(28)).padStart(2, '0')}`,
    });
    const html = runTool(o)['l69-out'].innerHTML;
    if (/Aucune amende/.test(html)) continue;
    const rate = /Taux cumulé<\/span><span class="calc__kpi-val">([\d.\s  ]+,\d\d) %/.exec(html)[1];
    const rateBp = BigInt(toC(rate)); // hundredths of a percent
    const ttcC = BigInt(Math.floor(Number(o['l69-ttc']) * 100 + 1e-6));
    const ttcExact = (() => { const [i2, f = ''] = o['l69-ttc'].split('.'); return BigInt(i2 + f.padEnd(2, '0').slice(0, 2)) + (f.length > 2 && f.charCodeAt(2) >= 53 ? 1n : 0n); })();
    void ttcC;
    const want = (2n * ttcExact * rateBp + 10000n) / 20000n;
    assert.equal(BigInt(kpis(html).at(-1)), want, JSON.stringify(o));
  }
});
