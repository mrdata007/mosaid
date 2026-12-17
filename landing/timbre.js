// Stamp duty calculator of mosaid.ma/outils/calculateur-droit-de-timbre-maroc.html (French).
// Droit de timbre of 0,25 % on receipts of invoices settled in cash (Code général des impôts 2026, article 252-I-B):
// duty = cash part x 0,25 %, in integer centimes (BigInt), rounded once, half up: the computed amount, before the general
// rounding rule of article 167 (to be confirmed with an accountant for this duty, said on the page). Needs words.js (window.MosaidWords).
// Pure browser JS, no cookies, no requests; compute() is tested in Node (tools/seo/outils/timbre.test.mjs).
(function (root, factory) {
  const api = factory(root);
  if (typeof module === 'object' && module.exports) module.exports = api;
  else root.MosaidTimbre = api;
  if (typeof document !== 'undefined') api.mount(document);
})(typeof self !== 'undefined' ? self : this, function (root) {
  'use strict';

  const RATE_BP = 25n; // 0,25 % in basis points (hundredths of a percent)
  const MAX_CENTS = 99999999999999n; // 999 999 999 999,99 DH, the largest amount the site's tools accept

  // input: { total, cash } typed strings (French or dotted decimals). cash empty = the whole invoice is paid in cash.
  // Returns { ok, errors: [code], total, cash, duty } with money in BigInt centimes.
  function compute(input, W = root.MosaidWords) {
    const errors = [];
    const read = (raw) => {
      const t = String(raw ?? '').trim();
      if (t === '') return { empty: true, v: null };
      const v = W.parseScaled(t, 2);
      return { empty: false, v };
    };
    const t = read(input.total);
    const c = read(input.cash);
    if (t.empty || t.v === null || t.v <= 0n) errors.push('total');
    else if (t.v > MAX_CENTS) errors.push('max');
    if (!c.empty && (c.v === null || c.v < 0n)) errors.push('cash');
    else if (!c.empty && c.v > MAX_CENTS) errors.push('max');
    if (errors.length) return { ok: false, errors };
    const total = t.v;
    const cash = c.empty ? total : c.v;
    if (cash > total) return { ok: false, errors: ['cash-over'] };
    return { ok: true, errors, total, cash, duty: W.pctOf(cash, RATE_BP) };
  }

  const group = (digits) => digits.replace(/\B(?=(\d{3})+(?!\d))/g, '\u202f');
  // centimes -> "1 234,56" (French grouping with a narrow no-break space, Western digits)
  const money = (c) => {
    const s = c.toString().padStart(3, '0');
    return `${group(s.slice(0, -2))},${s.slice(-2)}`;
  };

  const ERRORS = {
    total: 'Saisissez le montant TTC de la facture (supérieur à 0).',
    cash: 'Saisissez la part réglée en espèces (0 ou plus), ou laissez le champ vide si tout est payé en espèces.',
    'cash-over': 'La part réglée en espèces ne peut pas dépasser le montant de la facture.',
    max: 'Le montant dépasse le maximum accepté (999 999 999 999,99 DH).',
  };

  function render(r) {
    if (!r.ok) return r.errors.map((e) => `<p class="calc__status calc__status--warn">${ERRORS[e]}</p>`).join('');
    const none = r.cash === 0n
      ? '<p class="calc__hint">Aucune somme réglée en espèces : pas de droit de timbre de 0,25 % sur cette quittance (les quittances réglées par chèque ou virement sont exonérées sous conditions, article 250-II-2°, à confirmer avec votre comptable).</p>'
      : '';
    return `<p><strong>Calcul :</strong> ${money(r.cash)} DH × 0,25 % = ${money(r.duty)} DH</p>
<div class="calc__kpis">
<div class="calc__kpi"><span class="calc__kpi-label">Montant de la facture</span><span class="calc__kpi-val">${money(r.total)} DH</span></div>
<div class="calc__kpi"><span class="calc__kpi-label">Part réglée en espèces</span><span class="calc__kpi-val">${money(r.cash)} DH</span></div>
<div class="calc__kpi calc__kpi--accent"><span class="calc__kpi-label">Droit calculé (0,25 %, au centime)</span><span class="calc__kpi-val">${money(r.duty)} DH</span></div>
</div>
${none}`;
  }

  function mount(doc) {
    const box = doc.getElementById('calc-timbre');
    if (!box || !root.MosaidWords) return;
    const val = (id) => doc.getElementById(id)?.value ?? '';
    const out = doc.getElementById('tb-out');
    const run = () => {
      out.innerHTML = render(compute({ total: val('tb-total'), cash: val('tb-cash') }));
    };
    box.hidden = false;
    box.addEventListener('input', run);
    run();
  }

  return { compute, render, mount, money };
});
