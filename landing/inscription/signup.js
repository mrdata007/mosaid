// Self-service sign-up page script (FR + AR, Western digits).
// 1) If URL has #v=<token> or ?statut=..., runs verification flow.
// 2) Otherwise checks GET /v1/public/signup/status: 200 { enabled: true } reveals the form;
//    404 (SELF_SIGNUP_ENABLED=false) keeps the demo-form fallback visible.
(() => {
  'use strict';
  const lang = document.documentElement.lang === 'ar' ? 'ar' : 'fr';
  const main = document.getElementById('main');
  const apiBase = (main?.dataset.api || 'https://api.mosaid.ma').replace(/\/+$/, '');

  const offBox = document.getElementById('signup-off');
  const verifyBox = document.getElementById('signup-verify');
  const verifyMsg = document.getElementById('verify-msg');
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
      fix: 'Merci de corriger les champs indiqués.',
      sending: 'Envoi en cours…',
      pending: 'Si ces coordonnées sont éligibles, vous allez recevoir un e-mail de confirmation valable 24 heures. Vérifiez aussi vos courriers indésirables.',
      rate: 'Trop de tentatives depuis votre connexion. Réessayez dans une heure.',
      daily: 'Les inscriptions du jour sont complètes. Réessayez demain ou demandez une démo.',
      down: 'Impossible de joindre le serveur pour le moment. Réessayez dans un instant.',
      verifying: 'Vérification de votre lien en cours…',
      verified: 'Votre compte d’essai de 30 jours est créé. Vérifiez votre boîte e-mail : nous venons de vous envoyer votre lien d’activation pour choisir votre mot de passe et votre code PIN.',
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
      fix: 'يرجى تصحيح الحقول المشار إليها.',
      sending: 'جارٍ الإرسال…',
      pending: 'إذا كانت المعطيات مؤهلة، ستتوصّل ببريد إلكتروني للتأكيد صالح لمدة 24 ساعة. تفقد أيضاً مجلد الرسائل غير المرغوب فيها.',
      rate: 'عدد كبير من المحاولات. حاول مجدداً بعد ساعة.',
      daily: 'بلغت التسجيلات اليومية حدها الأقصى. حاول غداً أو اطلب عرضاً تجريبياً.',
      down: 'تعذّر الاتصال بالخادم حالياً. حاول بعد لحظات.',
      verifying: 'جارٍ التحقق من رابط التأكيد…',
      verified: 'تم إنشاء حساب التجربة المجانية لمدة 30 يوماً. تفقد بريدك الإلكتروني: أرسلنا لك رابط التفعيل لاختيار كلمة المرور ورمز PIN.',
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
      verifyMsg.className = 'signup-status ' + (kind === 'ok' ? 'signup-status--ok' : kind === 'err' ? 'signup-status--err' : '');
    }
    if (verifyAppBtn) verifyAppBtn.hidden = kind !== 'ok';
  }

  async function runVerify(token) {
    showVerifyState('loading', T.verifying);
    try {
      const res = await fetch(`${apiBase}/v1/public/signup/verify`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', accept: 'application/json' },
        body: JSON.stringify({ token }),
      });
      if (res.ok) {
        showVerifyState('ok', T.verified);
      } else if (res.status === 410) {
        showVerifyState('err', T.expired);
      } else {
        showVerifyState('err', T.invalid);
      }
    } catch {
      showVerifyState('err', T.down);
    }
  }

  // Check if returning from verification link (#v=<token> or ?statut=...)
  const hashMatch = /^#v=([A-Za-z0-9_-]{32,128})$/.exec(window.location.hash || '');
  const queryStatus = new URLSearchParams(window.location.search).get('statut');
  if (hashMatch) {
    const token = hashMatch[1];
    try {
      window.history.replaceState(null, '', window.location.pathname + window.location.search);
    } catch {
      // ignore
    }
    void runVerify(token);
    return;
  }
  if (queryStatus === 'ok') {
    showVerifyState('ok', T.verified);
    return;
  }
  if (queryStatus === 'expire') {
    showVerifyState('err', T.expired);
    return;
  }
  if (queryStatus === 'invalide') {
    showVerifyState('err', T.invalid);
    return;
  }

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
    for (const f of ['entreprise', 'ice', 'metier', 'ville', 'langue', 'nom_complet', 'email', 'telephone', 'cgu']) {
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
    const site_web = String(fd.get('site_web') || '');

    let ok = true;
    if (entreprise.length < 2) { setErr('entreprise', T.entreprise); ok = false; }
    if (!/^[0-9]{15}$/.test(ice) || /^([0-9])\1{14}$/.test(ice)) { setErr('ice', T.ice); ok = false; }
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
        ice,
        metier,
        ville,
        nom_complet,
        email,
        telephone,
        langue,
        cgu: 'oui',
        site_web,
        js: '1',
      });
      const res = await fetch(`${apiBase}/v1/public/signup`, {
        method: 'POST',
        headers: { 'content-type': 'application/x-www-form-urlencoded', accept: 'application/json' },
        body: body.toString(),
      });
      if (res.ok) {
        form.reset();
        if (msgEl) msgEl.textContent = T.pending;
      } else if (res.status === 429) {
        const j = await res.json().catch(() => ({}));
        if (msgEl) msgEl.textContent = j.code === 'daily_limit' ? T.daily : T.rate;
      } else if (res.status === 404) {
        if (form) form.hidden = true;
        if (offBox) offBox.hidden = false;
      } else {
        const j = await res.json().catch(() => ({}));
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
