// Price revision calculator of mosaid.ma/guides/revision-prix-marches-btp-index-bat6.html (French and Arabic).
// P = P0 x [k + a x (I / I0) + b x (J / J0) + ...]  (arrêté n° 3-302-15, articles 4 and 7).
// Ratios and the coefficient are stopped at the 4th decimal (article 8): rounded half up by default, or cut.
// Money is in integer centimes (BigInt), rounded once, half up. Needs words.js (window.MosaidWords) first.
// Pure browser JS, no cookies, no requests; the compute() part is tested in Node (tools/seo/guides/revision.test.mjs).
(function (root, factory) {
  const api = factory(root);
  if (typeof module === 'object' && module.exports) module.exports = api;
  else root.MosaidRevision = api;
  if (typeof document !== 'undefined') api.mount(document);
})(typeof self !== 'undefined' ? self : this, function (root) {
  'use strict';

  const ONE = 10000n; // 1 = 10000 ten-thousandths
  const MIN_FIXED = 1500n; // k >= 0,15 (article 4)
  const MAX_CENTS = 99999999999999n; // 999 999 999 999,99 DH, the largest amount the site's tools accept

  // input: { p0, k, terms: [{ a, i0, i }], mode: 'round' | 'cut' }, typed strings (French or dotted decimals).
  // Returns { ok, errors: [code], warnings: [code], terms, p0, coef, sum, revised, revision } with BigInt values:
  // ratios and coefficients in ten-thousandths, money in centimes.
  function compute(input, W = root.MosaidWords) {
    const errors = [];
    const warnings = [];
    const read4 = (raw) => (String(raw ?? '').trim() === '' ? null : W.parseScaled(raw, 4));
    // A coefficient typed with more than 4 decimals is refused (never rounded silently): the CPS gives them exactly.
    const tooPrecise = (raw) => {
      const v4 = read4(raw);
      const v8 = String(raw ?? '').trim() === '' ? null : W.parseScaled(raw, 8);
      return v4 !== null && v8 !== null && v4 * ONE !== v8;
    };
    const cut = input.mode === 'cut';
    const stop = (num, den) => (cut ? num / den : W.divRound(num, den));

    const p0Text = String(input.p0 ?? '').trim();
    const p0Scaled = p0Text === '' ? null : W.parseScaled(p0Text, 2);
    if (p0Scaled === null || p0Scaled <= 0n) errors.push('p0');
    else if (p0Scaled > MAX_CENTS) errors.push('p0-max');
    const p0 = p0Scaled !== null && p0Scaled > 0n && p0Scaled <= MAX_CENTS ? W.toCents(p0Text) : 0n;

    const k = read4(input.k);
    if (k === null || k < 0n || k > ONE) errors.push('k');
    else if (tooPrecise(input.k)) errors.push('k-dec');
    else if (k < MIN_FIXED) warnings.push('k-min');

    const terms = [];
    (input.terms ?? []).forEach((t, n) => {
      const raw = [t.a, t.i0, t.i].map((x) => String(x ?? '').trim());
      if (raw.every((x) => x === '')) return; // empty line: ignored
      const a = read4(t.a);
      const i0 = read4(t.i0);
      const i = read4(t.i);
      if (a === null || a < 0n || a > ONE) errors.push(`a${n + 1}`);
      else if (tooPrecise(t.a)) errors.push(`adec${n + 1}`);
      if (i0 === null || i0 <= 0n) errors.push(`i0${n + 1}`);
      if (i === null || i <= 0n) errors.push(`i${n + 1}`);
      if (a === null || i0 === null || i === null || a < 0n || i0 <= 0n || i <= 0n || tooPrecise(t.a)) return;
      terms.push({ line: n + 1, a, i0, i, ratio: stop(i * ONE, i0) });
    });
    if (!terms.length && !errors.some((e) => /^(a|adec|i0|i)\d/.test(e))) errors.push('terms');

    const sum = (k ?? 0n) + terms.reduce((s, t) => s + t.a, 0n);
    if (!errors.length && sum !== ONE) errors.push('sum');
    if (errors.length) return { ok: false, errors, warnings, terms, p0, sum };

    // k + sum of a x ratio, in hundred-millionths, then stopped at the 4th decimal.
    const raw = k * ONE + terms.reduce((s, t) => s + t.a * t.ratio, 0n);
    const coef = stop(raw, ONE);
    const revised = W.divRound(p0 * coef, ONE); // centimes, half up
    return { ok: true, errors, warnings, terms, p0, k, coef, sum, revised, revision: revised - p0 };
  }

  // 12345n (ten-thousandths) -> "1,2345"; centimes -> "1 234,56" (French grouping, Western digits).
  const fixed4 = (v) => {
    const neg = v < 0n;
    const s = (neg ? -v : v).toString().padStart(5, '0');
    return `${neg ? '−' : ''}${s.slice(0, -4)},${s.slice(-4)}`;
  };
  const group = (digits) => digits.replace(/\B(?=(\d{3})+(?!\d))/g, ' ');
  const money = (c) => {
    const neg = c < 0n;
    const s = (neg ? -c : c).toString().padStart(3, '0');
    return `${neg ? '−' : ''}${group(s.slice(0, -2))},${s.slice(-2)}`;
  };
  const index = (v) => {
    // index values keep the decimals that were typed (at least one): 2532000n -> "253,2"
    const s = fixed4(v).replace(/0+$/, '');
    return s.endsWith(',') ? `${s}0` : s;
  };

  const TEXT = {
    fr: {
      dh: 'DH HT',
      errors: {
        p0: 'Saisissez le montant P0 hors taxes (supérieur à 0).',
        'p0-max': 'Le montant P0 dépasse le maximum accepté (999 999 999 999,99 DH).',
        'k-dec': 'La partie fixe k a plus de 4 décimales : saisissez-la telle qu’écrite dans le CPS.',
        adec: (n) => `Ligne ${n} : le coefficient a plus de 4 décimales ; saisissez-le tel qu’écrit dans le CPS.`,
        k: 'Saisissez la partie fixe k, entre 0 et 1 (par exemple 0,15).',
        terms: 'Saisissez au moins une ligne d’index : coefficient, index de référence I0 et index du mois I.',
        sum: (s) => `La somme des coefficients k + a + b + c doit être égale à 1 (articles 4 et 7) : elle vaut ${s}.`,
        a: (n) => `Ligne ${n} : saisissez un coefficient entre 0 et 1.`,
        i0: (n) => `Ligne ${n} : saisissez l’index de référence I0 (supérieur à 0).`,
        i: (n) => `Ligne ${n} : saisissez l’index du mois I (supérieur à 0).`,
      },
      kMin: 'La partie fixe k doit être au moins égale à 0,15 (article 4 de l’arrêté n° 3-302-15). Vérifiez votre CPS.',
      ratio: (n) => `Rapport ligne ${n}`,
      coef: 'Coefficient P/P0',
      revised: 'Montant révisé P',
      revision: 'Révision des prix (P − P0)',
      formula: 'Calcul :',
      provisional: 'Si un index utilisé est encore provisoire, la révision devra être régularisée avec la valeur définitive dès sa publication (article 12 de l’arrêté n° 3-302-15).',
    },
    ar: {
      dh: 'درهم دون احتساب الرسوم',
      errors: {
        p0: 'أدخل المبلغ الأصلي P0 دون احتساب الرسوم (أكبر من 0).',
        'p0-max': 'يتجاوز المبلغ P0 الحد الأقصى المقبول (999 999 999 999,99 درهم).',
        'k-dec': 'للجزء الثابت k أكثر من أربعة أرقام عشرية: أدخله كما ورد في دفتر الشروط الخاصة.',
        adec: (n) => `السطر ${n}: للمعامل أكثر من أربعة أرقام عشرية، أدخله كما ورد في دفتر الشروط الخاصة.`,
        k: 'أدخل الجزء الثابت k بين 0 و1 (مثلاً 0,15).',
        terms: 'أدخل سطراً واحداً على الأقل: المعامل والمؤشر المرجعي I0 ومؤشر الشهر I.',
        sum: (s) => `يجب أن يساوي مجموع المعاملات k + a + b + c العدد 1 (المادتان 4 و7)، وهو الآن ${s}.`,
        a: (n) => `السطر ${n}: أدخل معاملاً بين 0 و1.`,
        i0: (n) => `السطر ${n}: أدخل المؤشر المرجعي I0 (أكبر من 0).`,
        i: (n) => `السطر ${n}: أدخل مؤشر الشهر I (أكبر من 0).`,
      },
      kMin: 'يجب ألا يقل الجزء الثابت k عن 0,15 (المادة 4 من القرار رقم 3.302.15). راجع دفتر الشروط الخاصة.',
      ratio: (n) => `نسبة السطر ${n}`,
      coef: 'معامل المراجعة P/P0',
      revised: 'المبلغ بعد المراجعة P',
      revision: 'مبلغ المراجعة (P − P0)',
      formula: 'الحساب:',
      provisional: 'إذا كان أحد المؤشرات المستعملة مؤقتاً، وجبت تسوية المراجعة بالقيمة النهائية فور نشرها (المادة 12 من القرار رقم 3.302.15).',
    },
  };

  const esc = (s) => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
  const ltr = (s, lang) => (lang === 'ar' ? `<bdi dir="ltr">${esc(s)}</bdi>` : esc(s));

  function render(r, lang) {
    const t = TEXT[lang] ?? TEXT.fr;
    if (!r.ok) {
      const msgs = r.errors.map((e) => {
        const m = /^(a|adec|i0|i)(\d+)$/.exec(e);
        if (m) return t.errors[m[1]](m[2]);
        if (e === 'sum') return t.errors.sum(fixed4(r.sum));
        return t.errors[e];
      });
      return msgs.map((m) => `<p class="calc__status calc__status--warn">${m}</p>`).join('');
    }
    // One left-to-right run, so that the brackets and operators keep their order on the Arabic page.
    const steps = r.terms.map((x) => `${fixed4(x.a)} × (${index(x.i)} / ${index(x.i0)})`).join(' + ');
    const formula = ltr(`P = ${money(r.p0)} × [${fixed4(r.k)} + ${steps}]`, lang);
    const ratios = r.terms.map((x) => `<div class="calc__kpi"><span class="calc__kpi-label">${t.ratio(x.line)}</span><span class="calc__kpi-val">${ltr(fixed4(x.ratio), lang)}</span></div>`).join('');
    return `${r.warnings.includes('k-min') ? `<p class="calc__status calc__status--warn">${t.kMin}</p>` : ''}
<p><strong>${t.formula}</strong> ${formula}</p>
<div class="calc__kpis">${ratios}
<div class="calc__kpi"><span class="calc__kpi-label">${t.coef}</span><span class="calc__kpi-val">${ltr(fixed4(r.coef), lang)}</span></div>
<div class="calc__kpi"><span class="calc__kpi-label">${t.revised}</span><span class="calc__kpi-val">${ltr(money(r.revised), lang)} ${t.dh}</span></div>
<div class="calc__kpi calc__kpi--accent"><span class="calc__kpi-label">${t.revision}</span><span class="calc__kpi-val">${ltr(money(r.revision), lang)} ${t.dh}</span></div>
</div>
<p class="calc__hint">${t.provisional}</p>`;
  }

  function mount(doc) {
    const box = doc.getElementById('calc-revision');
    if (!box || !root.MosaidWords) return;
    const lang = doc.documentElement.lang === 'ar' ? 'ar' : 'fr';
    const val = (id) => doc.getElementById(id)?.value ?? '';
    const out = doc.getElementById('rv-out');
    const run = () => {
      const r = compute({
        p0: val('rv-p0'),
        k: val('rv-k'),
        mode: val('rv-mode'),
        terms: [1, 2, 3].map((n) => ({ a: val(`rv-a${n}`), i0: val(`rv-i0${n}`), i: val(`rv-i${n}`) })),
      });
      out.innerHTML = render(r, lang);
    };
    box.hidden = false;
    box.addEventListener('input', run);
    box.addEventListener('change', run);
    run();
  }

  return { compute, render, mount, fixed4, money };
});
