// node --test landing/tools/seo/outils/late-payment.test.mjs
// Runs outils.js against a tiny fake DOM: clearing the payment date must clear the previous penalty (#439).
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import vm from 'node:vm';

const read = (f) => readFileSync(join(import.meta.dirname, '../../../', f), 'utf8');
const els = {};
const el = (id, value = '') => (els[id] = { id, value, innerHTML: '', textContent: '', handlers: [], addEventListener(t, f) { this.handlers.push(f); }, querySelectorAll: () => [] });
el('calc-loi6921'); el('l69-ttc', '10000'); el('l69-emit', '2026-01-01'); el('l69-delai', '60'); el('l69-pay', '2026-04-02'); el('l69-bam', '2.25'); el('l69-maj', '0.85'); el('l69-out');
const document = { getElementById: (id) => els[id] ?? null, querySelectorAll: () => [], addEventListener() {} };
const sandbox = { self: {}, document, window: {}, Intl, console };
sandbox.window = sandbox;
vm.runInNewContext(read('words.js'), sandbox);
sandbox.window.MosaidWords = sandbox.self.MosaidWords;
vm.runInNewContext(read('outils.js'), sandbox);
const fire = () => els['l69-ttc'].handlers.forEach((f) => f());

test('late payment: result appears, then clears when the payment date is cleared', () => {
  fire();
  assert.match(els['l69-out'].innerHTML, /310,00/);
  els['l69-pay'].value = '';
  fire();
  assert.doesNotMatch(els['l69-out'].innerHTML, /310,00/);
  assert.match(els['l69-out'].innerHTML, /date de paiement/);
  els['l69-pay'].value = '2026-04-02';
  els['l69-emit'].value = '';
  fire();
  assert.doesNotMatch(els['l69-out'].innerHTML, /310,00/);
});
