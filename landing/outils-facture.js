// Free invoice generator (mosaid.ma/outils/generateur-facture-gratuit.html): form, live preview, print, local draft.
// Browser only, nothing is sent anywhere: no request, no cookie. The draft lives in localStorage on this device.
// Strict CSP compatible (no inline script, no eval, no inline style attribute). Maths: invoice.js (window.MosaidInvoice).
(function () {
  'use strict';

  const root = document.getElementById('calc-facture');
  if (!root || !window.MosaidInvoice) return;
  const I = window.MosaidInvoice;

  const KEY = 'mosaid-facture-brouillon-v1';
  const NB = ' ';
  const RATES = ['20', '14', '10', '7', '0'];
  const $ = (id) => document.getElementById(id);
  const esc = (s) => String(s == null ? '' : s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
  const multi = (s) => esc(s).replace(/\r?\n/g, '<br>');

  const fieldEls = [...root.querySelectorAll('[data-f]')];
  const linesEl = $('fa-lines');
  const sheet = $('fa-sheet');
  const statusEl = $('fa-status');
  const logoInput = $('fa-logo');
  const logoClear = $('fa-logo-clear');
  const logoHint = $('fa-logo-h');
  const logoHintDefault = logoHint.textContent;

  const state = { lines: [], logo: '' };
  const touched = new Set();
  let showAll = false; // true once the user clicked "Imprimer": then every empty required field is highlighted

  const today = () => {
    const d = new Date();
    const p = (n) => String(n).padStart(2, '0');
    return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
  };
  const newLine = () => ({ desc: '', qty: '1', price: '', disc: '', vat: '20' });

  // ---------------------------------------------------------------- values
  const val = (key) => {
    const el = root.querySelector(`[data-f="${key}"]`);
    return el ? (el.type === 'checkbox' ? el.checked : String(el.value).trim()) : '';
  };

  // ---------------------------------------------------------------- lines (form)
  const lineHtml = (l, i) => {
    const p = `fa-l${i}`;
    const opts = RATES.map((r) => `<option value="${r}"${r === String(l.vat) ? ' selected' : ''}>${r} %</option>`).join('');
    return `<div class="inv-line" data-i="${i}">
  <div class="inv-line__grid">
    <div class="calc__field inv-line__desc"><label for="${p}-d">Désignation (ligne ${i + 1})</label><input id="${p}-d" data-k="desc" type="text" maxlength="200" autocomplete="off" value="${esc(l.desc)}"></div>
    <div class="calc__field"><label for="${p}-q">Quantité</label><input id="${p}-q" data-k="qty" type="text" inputmode="decimal" autocomplete="off" value="${esc(l.qty)}"></div>
    <div class="calc__field"><label for="${p}-p">Prix unitaire HT (DH)</label><input id="${p}-p" data-k="price" type="text" inputmode="decimal" autocomplete="off" value="${esc(l.price)}"></div>
    <div class="calc__field"><label for="${p}-r">Remise (%)</label><input id="${p}-r" data-k="disc" type="text" inputmode="decimal" autocomplete="off" placeholder="0" value="${esc(l.disc)}"></div>
    <div class="calc__field"><label for="${p}-v">TVA</label><select id="${p}-v" data-k="vat">${opts}</select></div>
    <div class="inv-line__tot"><span class="inv-line__tot-l">Total HT</span><output id="${p}-t" data-tot>0,00${NB}DH</output></div>
    <button type="button" class="calc__remove inv-line__del" data-del aria-label="Supprimer la ligne ${i + 1}"${state.lines.length < 2 ? ' disabled' : ''}>&times;</button>
  </div>
</div>`;
  };
  const renderLines = () => {
    linesEl.innerHTML = state.lines.map(lineHtml).join('');
  };
  const input = (l) => ({ qty: l.qty, price: l.price, discount: l.disc, vat: l.vat });

  // ---------------------------------------------------------------- validation hints (gentle)
  const setHint = (key, kind, text) => {
    const el = root.querySelector(`[data-f="${key}"]`);
    const hint = $(`fa-${key}-h`);
    if (!el || !hint) return;
    if (hint.dataset.def === undefined) hint.dataset.def = hint.textContent;
    const wrap = el.closest('.calc__field');
    wrap.classList.toggle('inv-missing', kind === 'missing');
    wrap.classList.toggle('inv-warn', kind === 'warn');
    hint.textContent = text || hint.dataset.def;
    if (kind) el.setAttribute('aria-describedby', hint.id);
  };
  const checkIce = (key) => {
    const r = I.iceCheck(val(key));
    if (r.state === 'format') setHint(key, 'warn', `Un ICE compte 15 chiffres (${r.count} saisi${r.count > 1 ? 's' : ''}).`);
    else if (r.state === 'key') setHint(key, 'warn', 'La clé de contrôle ne correspond pas : vérifiez une faute de frappe (consultez ice.gov.ma).');
    else setHint(key, '', '');
  };
  const missing = [];
  const checkRequired = () => {
    missing.length = 0;
    root.querySelectorAll('[data-req]').forEach((el) => {
      const key = el.dataset.f;
      const empty = !String(el.value).trim();
      if (empty) missing.push(el.closest('.calc__field').querySelector('label').textContent);
      if (empty && (showAll || touched.has(key))) setHint(key, 'missing', 'À compléter.');
      else setHint(key, '', '');
    });
    if (!hasLine()) missing.push('au moins une ligne avec une quantité et un prix');
  };
  const hasLine = () => state.lines.some((l) => I.computeLine(input(l)).htCents > 0);

  // ---------------------------------------------------------------- preview (the sheet that prints)
  const line = (label, value) => (value ? `<p class="inv-sheet__id"><span>${label}</span> ${esc(value)}</p>` : '');
  const render = () => {
    const calc = I.compute({ lines: state.lines.map(input) });
    state.lines.forEach((l, i) => {
      const o = $(`fa-l${i}-t`);
      if (o) o.textContent = I.fmtMoney(calc.lines[i].htCents);
    });

    const shown = state.lines.map((l, i) => ({ l, c: calc.lines[i] })).filter(({ l, c }) => l.desc.trim() || c.htCents > 0 || c.grossCents > 0);
    const anyDisc = shown.some(({ c }) => c.discountCents > 0);
    const rows = shown.length
      ? shown.map(({ l, c }) => `<tr><td>${multi(l.desc)}</td><td class="num">${esc(l.qty.trim() || '0')}</td><td class="num">${I.fmtCents(c.priceCents)}</td>${anyDisc ? `<td class="num">${c.discBp > 0 ? esc(I.fmtRate(c.discBp)) : ''}</td>` : ''}<td class="num">${esc(I.fmtRate(c.vatBp))}</td><td class="num">${I.fmtCents(c.htCents)}</td></tr>`).join('')
      : `<tr class="inv-sheet__empty"><td colspan="${anyDisc ? 6 : 5}">Aucune ligne pour le moment.</td></tr>`;

    const vatRows = (calc.vatGroups.length ? calc.vatGroups : []).map((g) => `<tr><td>TVA ${esc(I.fmtRate(g.rateBp))}</td><td class="num">${I.fmtMoney(g.vatCents)}</td></tr>`).join('');
    const totals = `<table class="inv-sheet__totals"><tbody>
<tr><td>Total HT</td><td class="num">${I.fmtMoney(calc.htCents)}</td></tr>
${vatRows || `<tr><td>TVA</td><td class="num">${I.fmtMoney(0)}</td></tr>`}
<tr class="inv-sheet__ttc"><td>Total TTC</td><td class="num">${I.fmtMoney(calc.ttcCents)}</td></tr>
</tbody></table>`;

    const sName = val('s-name');
    const cName = val('c-name');
    const num = val('i-num');
    const pay = val('i-pay');
    const rib = val('i-rib');
    const note = val('i-note');
    const rc = [val('s-rc'), val('s-rcville')].filter(Boolean);
    const ids = [
      val('s-ice') && `ICE : ${val('s-ice')}`,
      val('s-if') && `IF : ${val('s-if')}`,
      rc.length && `RC : ${rc.join(' ')}`,
      val('s-tp') && `TP : ${val('s-tp')}`,
      val('s-cnss') && `CNSS : ${val('s-cnss')}`,
    ].filter(Boolean);
    const contact = [val('s-tel') && `Tél. : ${val('s-tel')}`, val('s-mail')].filter(Boolean);
    const words = I.wordsFr(calc.ttcCents);
    const wordsAr = val('ar') ? `<p class="inv-sheet__words-ar" lang="ar" dir="rtl">${esc(I.wordsAr(calc.ttcCents))}</p>` : '';
    const payLine = pay || rib
      ? `<p class="inv-sheet__pay"><span>Mode de règlement :</span> ${esc(pay || 'Non précisé')}${rib ? ` · <span>RIB :</span> ${esc(rib)}` : ''}</p>`
      : '';

    sheet.innerHTML = `<div class="inv-sheet__top">
  <div class="inv-sheet__seller">
    <div class="inv-sheet__logo" id="fa-logo-slot"></div>
    <p class="inv-sheet__name">${sName ? esc(sName) : '<span class="inv-ph">Votre raison sociale</span>'}</p>
    ${val('s-addr') ? `<p>${multi(val('s-addr'))}</p>` : ''}
    ${contact.length ? `<p>${contact.map(esc).join(' · ')}</p>` : ''}
  </div>
  <div class="inv-sheet__meta">
    <p class="inv-sheet__title">FACTURE</p>
    <p><span>N°</span> ${num ? esc(num) : '<span class="inv-ph">à compléter</span>'}</p>
    ${line('Date :', I.fmtDate(val('i-date')))}
    ${line('Échéance :', I.fmtDate(val('i-due')))}
  </div>
</div>
<div class="inv-sheet__client">
  <p class="inv-sheet__label">Facturé à</p>
  <p class="inv-sheet__name">${cName ? esc(cName) : '<span class="inv-ph">Nom du client</span>'}</p>
  ${val('c-addr') ? `<p>${multi(val('c-addr'))}</p>` : ''}
  ${val('c-ice') ? `<p><span>ICE :</span> ${esc(val('c-ice'))}</p>` : ''}
</div>
<div class="inv-sheet__tbl"><table class="inv-sheet__lines">
<thead><tr><th>Désignation</th><th class="num">Qté</th><th class="num">Prix unit. HT</th>${anyDisc ? '<th class="num">Remise</th>' : ''}<th class="num">TVA</th><th class="num">Total HT</th></tr></thead>
<tbody>${rows}</tbody></table></div>
${totals}
<p class="inv-sheet__words"><span>Arrêtée la présente facture à la somme de</span> <strong>${esc(words)}</strong> <span>toutes taxes comprises.</span></p>
${wordsAr}
${payLine}
${note ? `<p class="inv-sheet__note">${multi(note)}</p>` : ''}
${ids.length ? `<p class="inv-sheet__ids">${ids.map(esc).join(' · ')}</p>` : ''}`;

    const slot = $('fa-logo-slot');
    if (state.logo && /^data:image\//.test(state.logo)) {
      const img = new Image();
      img.alt = 'Logo';
      img.src = state.logo;
      slot.appendChild(img);
    } else {
      slot.remove();
    }
    logoClear.hidden = !state.logo;
  };

  // ---------------------------------------------------------------- save / restore (localStorage, this device only)
  let saveTimer = 0;
  const say = (text) => { statusEl.textContent = text; };
  const save = () => {
    const data = { v: 1, fields: {}, lines: state.lines, logo: state.logo };
    fieldEls.forEach((el) => { data.fields[el.dataset.f] = el.type === 'checkbox' ? el.checked : el.value; });
    try {
      localStorage.setItem(KEY, JSON.stringify(data));
      say('Brouillon enregistré sur cet appareil seulement.');
    } catch (e) {
      say('Le navigateur refuse d’enregistrer le brouillon (stockage bloqué ou plein). La facture reste utilisable.');
    }
  };
  const later = () => {
    clearTimeout(saveTimer);
    saveTimer = setTimeout(save, 400);
  };
  const restore = () => {
    let data = null;
    try { data = JSON.parse(localStorage.getItem(KEY) || 'null'); } catch (e) { data = null; }
    if (!data || data.v !== 1 || typeof data.fields !== 'object' || data.fields === null) return false;
    fieldEls.forEach((el) => {
      const v = data.fields[el.dataset.f];
      if (v === undefined) return;
      if (el.type === 'checkbox') el.checked = v === true;
      else el.value = String(v);
    });
    const ls = Array.isArray(data.lines) ? data.lines.slice(0, 60) : [];
    state.lines = ls.map((l) => ({
      desc: String((l && l.desc) || ''), qty: String((l && l.qty) || ''), price: String((l && l.price) || ''),
      disc: String((l && l.disc) || ''), vat: RATES.includes(String(l && l.vat)) ? String(l.vat) : '20',
    }));
    state.logo = typeof data.logo === 'string' && /^data:image\//.test(data.logo) ? data.logo : '';
    return true;
  };

  const refresh = () => {
    checkIce('s-ice');
    checkIce('c-ice');
    checkRequired();
    render();
  };
  const reset = () => {
    fieldEls.forEach((el) => { if (el.type === 'checkbox') el.checked = false; else el.value = ''; });
    $('fa-i-date').value = today();
    state.lines = [newLine()];
    state.logo = '';
    logoInput.value = '';
    logoHint.textContent = logoHintDefault;
    touched.clear();
    showAll = false;
    renderLines();
    refresh();
  };

  // ---------------------------------------------------------------- logo (read from disk with FileReader, never uploaded)
  const MAX_LOGO = 2 * 1024 * 1024;
  logoInput.addEventListener('change', () => {
    const f = logoInput.files && logoInput.files[0];
    if (!f) return;
    if (!/^image\/(png|jpeg|webp)$/.test(f.type)) { logoHint.textContent = 'Ce fichier n’est pas une image PNG, JPEG ou WebP.'; logoInput.value = ''; return; }
    if (f.size > MAX_LOGO) { logoHint.textContent = 'Ce logo dépasse 2 Mo : choisissez une image plus légère.'; logoInput.value = ''; return; }
    const reader = new FileReader();
    reader.onload = () => {
      const raw = String(reader.result || '');
      const img = new Image();
      img.onload = () => {
        // Shrink for the preview and for the draft (a few KB instead of megabytes).
        let out = raw;
        try {
          const scale = Math.min(1, 480 / img.naturalWidth, 240 / img.naturalHeight);
          const canvas = document.createElement('canvas');
          canvas.width = Math.max(1, Math.round(img.naturalWidth * scale));
          canvas.height = Math.max(1, Math.round(img.naturalHeight * scale));
          canvas.getContext('2d').drawImage(img, 0, 0, canvas.width, canvas.height);
          out = canvas.toDataURL(f.type === 'image/jpeg' ? 'image/jpeg' : 'image/png', 0.9);
        } catch (e) { out = raw.length < 400000 ? raw : ''; }
        state.logo = out;
        logoHint.textContent = out ? logoHintDefault : 'Ce logo n’a pas pu être lu.';
        render();
        later();
      };
      img.onerror = () => { logoHint.textContent = 'Ce logo n’a pas pu être lu.'; };
      img.src = raw;
    };
    reader.onerror = () => { logoHint.textContent = 'Ce logo n’a pas pu être lu.'; };
    reader.readAsDataURL(f);
  });
  logoClear.addEventListener('click', () => {
    state.logo = '';
    logoInput.value = '';
    logoHint.textContent = logoHintDefault;
    render();
    later();
  });

  // ---------------------------------------------------------------- events
  root.addEventListener('input', (e) => {
    const t = e.target;
    if (t.dataset && t.dataset.k) {
      const row = t.closest('.inv-line');
      state.lines[Number(row.dataset.i)][t.dataset.k] = t.value;
    } else if (!(t.dataset && t.dataset.f)) return;
    refresh();
    later();
  });
  root.addEventListener('change', (e) => {
    if (e.target.dataset && (e.target.dataset.k || e.target.dataset.f)) { refresh(); later(); }
  });
  root.addEventListener('focusout', (e) => {
    const k = e.target.dataset && e.target.dataset.f;
    if (k && e.target.hasAttribute('data-req')) { touched.add(k); checkRequired(); }
  });
  linesEl.addEventListener('click', (e) => {
    const b = e.target.closest('[data-del]');
    if (!b || state.lines.length < 2) return;
    state.lines.splice(Number(b.closest('.inv-line').dataset.i), 1);
    renderLines();
    refresh();
    later();
  });
  $('fa-add').addEventListener('click', () => {
    state.lines.push(newLine());
    renderLines();
    refresh();
    later();
    const last = linesEl.querySelector('.inv-line:last-child [data-k="desc"]');
    if (last) last.focus();
  });
  $('fa-clear').addEventListener('click', () => {
    if (!window.confirm('Effacer ce brouillon (champs, lignes et logo) de cet appareil ?')) return;
    clearTimeout(saveTimer);
    try { localStorage.removeItem(KEY); } catch (e) { /* storage blocked: nothing to remove */ }
    reset();
    say('Brouillon effacé de cet appareil.');
  });
  $('fa-print').addEventListener('click', () => {
    showAll = true;
    refresh();
    save();
    if (missing.length) say(`Il manque encore : ${missing.join(', ')}. Vous pouvez imprimer quand même.`);
    window.print();
  });

  // The PDF file takes the invoice number as its name.
  let title = document.title;
  window.addEventListener('beforeprint', () => {
    title = document.title;
    const n = val('i-num');
    if (n) document.title = `Facture ${n}`;
  });
  window.addEventListener('afterprint', () => { document.title = title; });

  // ---------------------------------------------------------------- start
  const had = restore();
  if (!had) {
    state.lines = [newLine()];
    $('fa-i-date').value = today();
  } else if (!state.lines.length) {
    state.lines = [newLine()];
  }
  renderLines();
  refresh();
  if (had) say('Brouillon retrouvé sur cet appareil.');
})();
