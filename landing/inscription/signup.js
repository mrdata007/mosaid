// Self-service sign-up page script (FR + AR, Western digits).
// 1) If URL has #v=<token>, shows the explicit "Confirmer mon e-mail" button; clicking it sends a
//    simple CORS POST (application/x-www-form-urlencoded) to /v1/public/signup/verify.
// 2) Otherwise checks GET /v1/public/signup/status: 200 { enabled: true } reveals the form;
//    404 (SELF_SIGNUP_ENABLED=false) keeps the OFF box visible (contact the team on WhatsApp).
// 3) 1522: when the status carries aiData (the published "Données et IA" text), the box is shown in the PAGE's
//    language, unticked; 1523: it is OPTIONAL (unticked -> the sign-up goes through, nothing about it is sent).
//    "Lire le texte complet" opens every part of that text on the page (the stored sha256 covers all of it).
//    Text is set with textContent only; the body's small markdown is built as DOM nodes (renderMd, never HTML).
//    No aiData -> box hidden, nothing sent.
// 4) 1574: "Formule" (radio cards basic / pro / marches, Pro checked in the HTML). ?formule=basic|pro|marches (links of
//    the pricing page) pre-selects it; any other value is ignored (Pro stays). The choice is sent as formule=.
(() => {
  'use strict';
  const lang = document.documentElement.lang === 'ar' ? 'ar' : 'fr';
  const main = document.getElementById('main');
  const apiBase = (main?.dataset.api || 'https://api.mosaid.ma').replace(/\/+$/, '');

  const offBox = document.getElementById('signup-off');
  const verifyBox = document.getElementById('signup-verify');
  const verifyMsg = document.getElementById('verify-msg');
  const verifyConfirmBtn = document.getElementById('verify-confirm-btn');
  const verifyAppBtn = document.getElementById('verify-app-btn');
  const form = document.getElementById('signup-form');
  const msgEl = document.getElementById('signup-msg');
  const submitBtn = document.getElementById('signup-submit');

  const T = {
    fr: {
      required: 'Champ obligatoire.',
      entreprise: '2 caractères minimum.',
      ice: 'L’ICE compte exactement 15 chiffres valides.',
      email: 'Adresse e-mail invalide.',
      telephone: 'Numéro marocain invalide (ex. +212 6 12 34 56 78).',
      cgu: 'Vous devez accepter les conditions d’utilisation.',
      formule: 'Choisissez une formule.',
      iaOutdated: 'Le texte « Données et IA » vient d’être mis à jour. Relisez-le ci-dessus puis cochez de nouveau la case.',
      iaMore: 'Lire le texte complet',
      iaLess: 'Masquer le texte complet',
      fix: 'Merci de corriger les champs indiqués.',
      sending: 'Envoi en cours…',
      pending: 'Si ces coordonnées sont éligibles, vous allez recevoir un e-mail de confirmation valable 24 heures (vérifiez aussi vos courriers indésirables). Vous avez déjà un compte ? Connectez-vous sur app.mosaid.ma.',
      rate: 'Trop de tentatives depuis votre connexion. Réessayez dans une heure.',
      daily: 'Les inscriptions du jour sont complètes. Réessayez demain ou contactez notre équipe.',
      down: 'Impossible de joindre le serveur pour le moment. Réessayez dans un instant.',
      retry: 'La confirmation n’a pas abouti. Votre lien reste valable : cliquez de nouveau sur « Confirmer mon e-mail ».',
      readyToVerify: 'Cliquez sur « Confirmer mon e-mail » pour finaliser votre inscription.',
      verifying: 'Confirmation en cours…',
      verified: 'Votre adresse e-mail est confirmée. Si votre dossier est validé, vous allez recevoir votre lien d’activation par e-mail pour choisir votre mot de passe et votre code PIN.',
      expired: 'Ce lien de confirmation a expiré (valable 24 heures). Vous pouvez recommencer ou contacter notre équipe.',
      invalid: 'Ce lien de confirmation est invalide ou a déjà été utilisé.',
    },
    ar: {
      required: 'هذا الحقل إلزامي.',
      entreprise: 'حرفان على الأقل.',
      ice: 'يتكوّن ICE من 15 رقماً صحيحاً بالضبط.',
      email: 'البريد الإلكتروني غير صحيح.',
      telephone: 'رقم مغربي غير صحيح (مثال: +212 6 12 34 56 78).',
      cgu: 'يجب الموافقة على شروط الاستخدام.',
      formule: 'اختر صيغة.',
      iaOutdated: 'تم تحديث نص « المعطيات والذكاء الاصطناعي ». يرجى قراءته أعلاه ثم تحديد الخانة من جديد.',
      iaMore: 'قراءة النص الكامل',
      iaLess: 'إخفاء النص الكامل',
      fix: 'يرجى تصحيح الحقول المشار إليها.',
      sending: 'جارٍ الإرسال…',
      pending: 'إذا كانت المعطيات مؤهلة، ستتوصّل ببريد إلكتروني للتأكيد صالح لمدة 24 ساعة (تفقد أيضاً مجلد الرسائل غير المرغوب فيها). لديك حساب بالفعل؟ سجّل الدخول عبر app.mosaid.ma.',
      rate: 'عدد كبير من المحاولات. حاول مجدداً بعد ساعة.',
      daily: 'بلغت التسجيلات اليومية حدها الأقصى. حاول غداً أو تواصل مع فريقنا.',
      down: 'تعذّر الاتصال بالخادم حالياً. حاول بعد لحظات.',
      retry: 'لم يكتمل التأكيد. رابطك ما زال صالحاً: اضغط من جديد على « تأكيد بريدي الإلكتروني ».',
      readyToVerify: 'اضغط على « تأكيد بريدي الإلكتروني » لإتمام تسجيلك.',
      verifying: 'جارٍ التأكيد…',
      verified: 'تم تأكيد بريدك الإلكتروني. عند اعتماد ملفك، ستتوصّل برابط التفعيل عبر البريد الإلكتروني لاختيار كلمة المرور ورمز PIN.',
      expired: 'انتهت صلاحية رابط التأكيد (24 ساعة). يمكنك المحاولة من جديد أو التواصل مع فريقنا.',
      invalid: 'رابط التأكيد غير صالح أو سبق استعماله.',
    },
  }[lang];

  const digits = (s) => String(s || '').replace(/[٠-٩۰-۹]/g, (d) => String(d.charCodeAt(0) & 0xf));
  const cleanIce = (s) => digits(s).replace(/\s+/g, '');
  const cleanPhone = (raw) => {
    const s = digits(raw).trim().replace(/[\s.()-]/g, '');
    if (/^0[5-7][0-9]{8}$/.test(s)) return `+212${s.slice(1)}`;
    if (/^00212[5-7][0-9]{8}$/.test(s)) return `+212${s.slice(5)}`;
    return s;
  };

  function showVerifyState(kind, text) {
    if (offBox) offBox.hidden = true;
    if (form) form.hidden = true;
    if (verifyBox) verifyBox.hidden = false;
    if (verifyMsg) {
      verifyMsg.textContent = text;
      verifyMsg.className = 'signup-status ' + (kind === 'ok' ? 'signup-status--ok' : (kind === 'err' || kind === 'retry') ? 'signup-status--err' : '');
    }
    if (verifyConfirmBtn) verifyConfirmBtn.hidden = kind !== 'ready' && kind !== 'retry';
    if (verifyAppBtn) verifyAppBtn.hidden = kind !== 'ok';
  }

  // The token stays in memory and in sessionStorage (this tab only) until a verify succeeds or the server
  // refuses it for good, so a network error / 429 / reload does not lose it.
  const TOKEN_KEY = 'mosaid_signup_v';
  const TOKEN_RE = /^[A-Za-z0-9_-]{32,128}$/;
  const keepToken = (tok) => {
    try {
      window.sessionStorage.setItem(TOKEN_KEY, tok);
    } catch {
      // ignore: memory copy still works
    }
  };
  const dropToken = () => {
    try {
      window.sessionStorage.removeItem(TOKEN_KEY);
    } catch {
      // ignore
    }
  };
  const storedToken = () => {
    try {
      const v = window.sessionStorage.getItem(TOKEN_KEY);
      return v && TOKEN_RE.test(v) ? v : null;
    } catch {
      return null;
    }
  };

  async function runVerify(token) {
    if (verifyConfirmBtn) verifyConfirmBtn.disabled = true;
    showVerifyState('loading', T.verifying);
    try {
      // Simple CORS POST (application/x-www-form-urlencoded): no preflight required.
      const res = await fetch(`${apiBase}/v1/public/signup/verify`, {
        method: 'POST',
        headers: { 'content-type': 'application/x-www-form-urlencoded', accept: 'application/json' },
        body: new URLSearchParams({ token }).toString(),
      });
      if (res.ok) {
        dropToken();
        showVerifyState('ok', T.verified);
      } else if (res.status === 410) {
        dropToken();
        showVerifyState('err', T.expired);
      } else if (res.status === 429) {
        // Temporary: keep the token and let the user click again.
        const j = await res.json().catch(() => ({}));
        showVerifyState('retry', (j.code === 'daily_limit' ? T.daily : T.rate) + ' ' + T.retry);
      } else if (res.status >= 500) {
        showVerifyState('retry', T.down + ' ' + T.retry);
      } else {
        dropToken();
        showVerifyState('err', T.invalid);
      }
    } catch {
      showVerifyState('retry', T.down + ' ' + T.retry);
    } finally {
      if (verifyConfirmBtn) verifyConfirmBtn.disabled = false;
    }
  }

  // Confirmation link (#v=<token>): wait for explicit user click so mail scanners never trigger creation.
  const hashMatch = /^#v=([A-Za-z0-9_-]{32,128})$/.exec(window.location.hash || '');
  const token = hashMatch ? hashMatch[1] : storedToken();
  if (token) {
    if (hashMatch) keepToken(token);
    try {
      window.history.replaceState(null, '', window.location.pathname + window.location.search);
    } catch {
      // ignore
    }
    showVerifyState('ready', T.readyToVerify);
    // Not once: the button is enabled again after a failure, so the user can retry without reopening the mail.
    verifyConfirmBtn?.addEventListener('click', () => {
      if (verifyConfirmBtn.disabled) return;
      void runVerify(token);
    });
    return;
  }

  // 1574: the plan named in the link (?formule=), when it is one of the three.
  // 1618: also read first-party attribution tags (source, utm_*) from URL with sessionStorage fallback.
  const FORMULES = ['basic', 'pro', 'marches'];
  const cleanTag = (v, max) => String(v || '').replace(/[\u0000-\u001f\u007f]+/g, ' ').trim().slice(0, max);
  const attribution = {};
  let linked = null;
  try {
    const qs = new URLSearchParams(window.location.search);
    linked = qs.get('formule');
    let stored = {};
    try { stored = JSON.parse(window.sessionStorage.getItem('mosaid_utm') || '{}') || {}; } catch { stored = {}; }
    const src = cleanTag(qs.get('source') || stored.source, 60);
    if (src) attribution.source = src;
    for (const k of ['utm_source', 'utm_medium', 'utm_campaign', 'utm_content']) {
      const val = cleanTag(qs.get(k) || stored[k], 100);
      if (val) attribution[k] = val;
    }
  } catch {
    linked = null;
  }
  if (linked && FORMULES.includes(linked)) {
    const radio = form?.querySelector(`input[name="formule"][value="${linked}"]`);
    if (radio) radio.checked = true;
  }

  // 1522: the "Données et IA" text shown on this page (null = none published: box hidden, nothing sent).
  const iaBlock = document.getElementById('ia-block');
  const iaBox = document.getElementById('s-ia');
  const iaMore = document.getElementById('ia-more');
  const iaText = document.getElementById('ia-text');
  let iaDoc = null;

  const setText = (id, text) => {
    const el = document.getElementById(id);
    if (el) el.textContent = text;
  };

  // The small markdown the published texts use (same rules as the app's web/src/terms/markdown.tsx): "## " / "### "
  // headings, "- " lists, "> " quotes, **bold**, blank-line paragraphs. Built as DOM nodes (createElement /
  // createTextNode), never as an HTML string: anything else in a text stays plain text and nothing in it can run.
  // Display only: what is sent (version, lang, sha256) is the server's, unchanged.
  function mdBlocks(md) {
    const blocks = [];
    let para = [];
    let quote = [];
    let list = null;
    const flush = () => {
      if (para.length) blocks.push({ kind: 'p', text: para.join(' ') });
      if (quote.length) blocks.push({ kind: 'quote', text: quote.join(' ') });
      if (list) blocks.push({ kind: 'ul', items: list });
      para = [];
      quote = [];
      list = null;
    };
    for (const raw of String(md).replace(/\r\n?/g, '\n').split('\n')) {
      const line = raw.trim();
      if (line === '') { flush(); continue; }
      const h = /^(#{1,3})\s+(.*)$/.exec(line);
      if (h) { flush(); blocks.push({ kind: h[1].length <= 2 ? 'h3' : 'h4', text: h[2] }); continue; }
      const li = /^[-*]\s+(.*)$/.exec(line);
      if (li) { if (para.length || quote.length) flush(); (list ??= []).push(li[1]); continue; }
      const q = /^>\s?(.*)$/.exec(line);
      if (q) { if (para.length || list) flush(); quote.push(q[1]); continue; }
      if (list || quote.length) flush();
      para.push(line);
    }
    flush();
    return blocks;
  }

  /** Appends one line's text to el, **bold** spans as <strong>; every piece goes in as a text node. */
  function mdInline(el, text) {
    for (const part of text.split(/(\*\*[^*]+\*\*)/g)) {
      if (part === '') continue;
      if (part.startsWith('**') && part.endsWith('**') && part.length > 4) {
        const b = document.createElement('strong');
        b.textContent = part.slice(2, -2);
        el.appendChild(b);
      } else {
        el.appendChild(document.createTextNode(part));
      }
    }
    return el;
  }

  function renderMd(id, md) {
    const box = document.getElementById(id);
    if (!box) return;
    box.replaceChildren();
    for (const b of mdBlocks(md)) {
      if (b.kind === 'ul') {
        const ul = document.createElement('ul');
        for (const it of b.items) ul.appendChild(mdInline(document.createElement('li'), it));
        box.appendChild(ul);
      } else {
        box.appendChild(mdInline(document.createElement(b.kind === 'quote' ? 'blockquote' : b.kind), b.text));
      }
    }
  }

  function showAiData(aiData) {
    const t = aiData && Number.isInteger(aiData.version) ? aiData[lang] : null;
    const ok = t && ['title', 'summary', 'checkbox', 'popup', 'body', 'sha256'].every((k) => typeof t[k] === 'string')
      && /^[0-9a-f]{64}$/.test(t.sha256);
    if (!ok) {
      iaDoc = null;
      if (iaBlock) iaBlock.hidden = true;
      if (iaBox) iaBox.required = false;
      return;
    }
    const changed = iaDoc !== null && iaDoc.sha256 !== t.sha256;
    iaDoc = { version: aiData.version, sha256: t.sha256 };
    setText('ia-checkbox', t.checkbox);
    setText('ia-summary', t.summary);
    setText('ia-title', t.title);
    setText('ia-popup', t.popup);
    renderMd('ia-body', t.body);
    const draft = document.getElementById('ia-draft');
    if (draft) draft.hidden = aiData.draft !== true;
    if (iaBox) {
      iaBox.required = false; // 1523: optional
      if (changed) iaBox.checked = false;
    }
    if (iaBlock) iaBlock.hidden = false;
  }

  iaMore?.addEventListener('click', () => {
    if (!iaText) return;
    const open = iaText.hidden;
    iaText.hidden = !open;
    iaMore.setAttribute('aria-expanded', String(open));
    iaMore.textContent = open ? T.iaLess : T.iaMore;
    if (open) iaText.focus();
  });

  // Check OFF switch: GET /v1/public/signup/status
  async function checkEnabled() {
    try {
      const res = await fetch(`${apiBase}/v1/public/signup/status`, {
        method: 'GET',
        headers: { accept: 'application/json' },
      });
      if (res.ok) {
        const data = await res.json();
        if (data && data.enabled === true) {
          showAiData(data.aiData);
          if (offBox) offBox.hidden = true;
          if (form) form.hidden = false;
        }
      }
    } catch {
      // keep fallback visible
    }
  }
  void checkEnabled();

  function setErr(field, text) {
    const el = document.getElementById(`err-${field}`);
    if (el) el.textContent = text || '';
  }

  function clearErrors() {
    for (const f of ['formule', 'entreprise', 'ice', 'metier', 'ville', 'langue', 'nom_complet', 'email', 'telephone', 'cgu', 'ia_donnees']) {
      setErr(f, '');
    }
    if (msgEl) msgEl.textContent = '';
  }

  form?.addEventListener('submit', async (ev) => {
    ev.preventDefault();
    clearErrors();

    const fd = new FormData(form);
    const entreprise = String(fd.get('entreprise') || '').trim();
    const ice = cleanIce(fd.get('ice'));
    const metier = String(fd.get('metier') || '').trim();
    const ville = String(fd.get('ville') || '').trim();
    const langue = String(fd.get('langue') || lang).trim();
    const nom_complet = String(fd.get('nom_complet') || '').trim();
    const email = String(fd.get('email') || '').trim().toLowerCase();
    const telephone = cleanPhone(fd.get('telephone'));
    const cgu = form.querySelector('#s-cgu')?.checked === true;
    const ia = iaDoc !== null && iaBox?.checked === true;
    const site_web = String(fd.get('site_web') || '');
    const formule = String(fd.get('formule') || '');

    let ok = true;
    if (!FORMULES.includes(formule)) { setErr('formule', T.formule); ok = false; }
    if (entreprise.length < 2) { setErr('entreprise', T.entreprise); ok = false; }
    if (ice !== '' && (!/^[0-9]{15}$/.test(ice) || /^([0-9])\1{14}$/.test(ice))) { setErr('ice', T.ice); ok = false; }
    if (!metier) { setErr('metier', T.required); ok = false; }
    if (!ville) { setErr('ville', T.required); ok = false; }
    if (!nom_complet) { setErr('nom_complet', T.required); ok = false; }
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) { setErr('email', T.email); ok = false; }
    if (!/^\+212[5-7][0-9]{8}$/.test(telephone)) { setErr('telephone', T.telephone); ok = false; }
    if (!cgu) { setErr('cgu', T.cgu); ok = false; }

    if (!ok) {
      if (msgEl) msgEl.textContent = T.fix;
      return;
    }

    if (submitBtn) submitBtn.disabled = true;
    if (msgEl) msgEl.textContent = T.sending;

    try {
      const body = new URLSearchParams({
        entreprise,
        metier,
        ville,
        nom_complet,
        email,
        telephone,
        langue,
        cgu: 'oui',
        formule,
        site_web,
        js: '1',
      });
      if (ice !== '') body.set('ice', ice);
      for (const k of ['source', 'utm_source', 'utm_medium', 'utm_campaign', 'utm_content']) {
        if (attribution[k]) body.set(k, attribution[k]);
      }
      if (ia) {
        body.set('ia_donnees', 'oui');
        body.set('ia_version', String(iaDoc.version));
        body.set('ia_langue', lang);
        body.set('ia_sha256', iaDoc.sha256);
      }
      const res = await fetch(`${apiBase}/v1/public/signup`, {
        method: 'POST',
        headers: { 'content-type': 'application/x-www-form-urlencoded', accept: 'application/json' },
        body: body.toString(),
      });
      if (res.ok) {
        if (typeof window.mosaidTrackTrial === 'function') window.mosaidTrackTrial();
        form.reset();
        if (linked && FORMULES.includes(linked)) {
          const radio = form.querySelector(`input[name="formule"][value="${linked}"]`);
          if (radio) radio.checked = true;
        }
        if (msgEl) msgEl.textContent = T.pending;
      } else if (res.status === 429) {
        const j = await res.json().catch(() => ({}));
        if (msgEl) msgEl.textContent = j.code === 'daily_limit' ? T.daily : T.rate;
      } else if (res.status === 404) {
        if (form) form.hidden = true;
        if (offBox) offBox.hidden = false;
      } else {
        const j = await res.json().catch(() => ({}));
        if (j.code === 'terms_outdated') {
          // A new text was published: show it (the box is unticked when it changed) and ask again.
          await checkEnabled();
          if (iaBox) iaBox.checked = false;
          setErr('ia_donnees', T.iaOutdated);
          if (msgEl) msgEl.textContent = T.iaOutdated;
          return;
        }
        if (Array.isArray(j.fields)) {
          for (const f of j.fields) setErr(f, T[f] || T.required);
        }
        if (msgEl) msgEl.textContent = T.fix;
      }
    } catch {
      if (msgEl) msgEl.textContent = T.down;
    } finally {
      if (submitBtn) submitBtn.disabled = false;
    }
  });
})();
