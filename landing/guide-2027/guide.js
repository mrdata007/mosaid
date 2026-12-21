// Free guide 2027 ad landing pages (guide-2027/index.html FR, ar.html AR). First-party file, no inline script (site CSP).
// 1) Copies utm_source / utm_medium / utm_campaign / utm_content (and ?source=) of the page address into the hidden fields.
// 2) Checks the fields (same rules as the API: api/src/public/guide-leads.ts), then posts the form with fetch
//    (form-urlencoded, Accept: application/json, no cookies: a simple CORS request) to /v1/public/guide-leads.
// 3) Success (one neutral answer for every accepted form): the form is replaced by "Vérifiez votre boîte e-mail".
//    Errors in plain words next to the field. Without JavaScript the browser posts the same form and the API answers
//    303 back to #envoye / #erreur (shown with CSS :target).
// No cookie, no storage, no tracking, no request to another host than the API.
(() => {
  'use strict';
  const lang = document.documentElement.lang === 'ar' ? 'ar' : 'fr';
  const main = document.getElementById('main');
  const form = document.getElementById('gd-form');
  const done = document.getElementById('gd-done');
  const msg = document.getElementById('gd-msg');
  const submit = document.getElementById('gd-submit');
  if (!form) return;

  let apiBase = (main?.dataset.api || 'https://api.mosaid.ma').replace(/\/+$/, '');
  const params = new URLSearchParams(window.location.search);
  // Local test only: ?api=http://127.0.0.1:PORT on a loopback page points the form at a local API.
  const local = /^(127\.0\.0\.1|localhost)$/.test(window.location.hostname);
  const apiParam = params.get('api');
  if (local && apiParam && /^http:\/\/(127\.0\.0\.1|localhost):\d+$/.test(apiParam)) apiBase = apiParam;

  const T = {
    fr: {
      prenom: 'Écrivez votre prénom.',
      email: 'Cette adresse e-mail ne semble pas valide. Exemple : prenom@entreprise.ma',
      secteur: 'Choisissez votre secteur.',
      consentement: 'Cochez la case pour recevoir le guide.',
      fix: 'Merci de corriger les champs indiqués.',
      sending: 'Envoi en cours…',
      rate: 'Trop d’essais depuis votre connexion. Réessayez dans une heure.',
      off: 'Le guide n’est pas encore disponible. Réessayez plus tard ou écrivez-nous à contact@mosaid.ma.',
      down: 'Impossible de joindre le serveur pour le moment. Vérifiez votre connexion et réessayez.',
    },
    ar: {
      prenom: 'اكتب اسمك الشخصي.',
      email: 'يبدو أن هذا البريد الإلكتروني غير صحيح. مثال: prenom@entreprise.ma',
      secteur: 'اختر قطاعك.',
      consentement: 'ضع علامة في الخانة لتتوصل بالدليل.',
      fix: 'المرجو تصحيح الخانات المشار إليها.',
      sending: 'جارٍ الإرسال…',
      rate: 'محاولات كثيرة من اتصالك. أعد المحاولة بعد ساعة.',
      off: 'الدليل غير متاح بعد. أعد المحاولة لاحقاً أو راسلنا على contact@mosaid.ma.',
      down: 'تعذّر الاتصال بالخادم حالياً. تحقّق من اتصالك وأعد المحاولة.',
    },
  }[lang];

  // 1) tracking tags of the ad link -> hidden fields (cut to the API's lengths, control characters dropped)
  const clean = (v, max) => String(v || '').replace(/[\u0000-\u001f\u007f]+/g, ' ').trim().slice(0, max);
  for (const name of ['utm_source', 'utm_medium', 'utm_campaign', 'utm_content']) {
    const v = clean(params.get(name), 100);
    const el = form.querySelector(`input[name="${name}"]`);
    if (el && v) el.value = v;
  }
  const src = clean(params.get('source'), 60);
  const srcEl = form.querySelector('input[name="source"]');
  if (srcEl && src) srcEl.value = src;

  const FIELDS = ['prenom', 'email', 'secteur', 'consentement'];
  const setErr = (name, text) => {
    const box = document.getElementById(`err-${name}`);
    if (box) box.textContent = text;
    const input = form.querySelector(`[name="${name}"]`);
    if (input) {
      if (text) input.setAttribute('aria-invalid', 'true');
      else input.removeAttribute('aria-invalid');
    }
  };
  const clearErrs = () => {
    for (const f of FIELDS) setErr(f, '');
    if (msg) {
      msg.textContent = '';
      msg.classList.remove('is-bad');
    }
  };
  const say = (text, bad) => {
    if (!msg) return;
    msg.textContent = text;
    msg.classList.toggle('is-bad', Boolean(bad));
  };
  const focusFirstBad = () => {
    const bad = form.querySelector('[aria-invalid="true"]');
    if (bad) bad.focus();
  };

  for (const f of FIELDS) {
    const input = form.querySelector(`[name="${f}"]`);
    input?.addEventListener(f === 'consentement' || f === 'secteur' ? 'change' : 'input', () => setErr(f, ''));
  }

  const EMAIL = /^[^\s@<>()[\]",;:\\]+@[^\s@<>()[\]",;:\\]+\.[a-z]{2,}$/;

  form.addEventListener('submit', async (ev) => {
    ev.preventDefault();
    clearErrs();
    const fd = new FormData(form);
    const prenom = String(fd.get('prenom') || '').trim();
    const email = String(fd.get('email') || '').trim().toLowerCase();
    const secteur = String(fd.get('secteur') || '');
    const consent = form.querySelector('#g-consent')?.checked === true;

    let ok = true;
    if (prenom.length < 1 || prenom.length > 60) { setErr('prenom', T.prenom); ok = false; }
    if (!EMAIL.test(email) || email.length > 254 || email.includes('..')) { setErr('email', T.email); ok = false; }
    if (!secteur) { setErr('secteur', T.secteur); ok = false; }
    if (!consent) { setErr('consentement', T.consentement); ok = false; }
    if (!ok) {
      say(T.fix, true);
      focusFirstBad();
      return;
    }

    if (submit) submit.disabled = true;
    say(T.sending, false);
    try {
      const body = new URLSearchParams({
        prenom,
        email,
        secteur,
        langue: lang,
        consentement: 'oui',
        site_web: String(fd.get('site_web') || ''),
        js: '1',
      });
      for (const name of ['source', 'utm_source', 'utm_medium', 'utm_campaign', 'utm_content']) {
        const v = String(fd.get(name) || '');
        if (v) body.set(name, v);
      }
      const res = await fetch(`${apiBase}/v1/public/guide-leads`, {
        method: 'POST',
        headers: { 'content-type': 'application/x-www-form-urlencoded', accept: 'application/json' },
        body: body.toString(),
        credentials: 'omit',
      });
      if (res.ok) {
        form.reset();
        form.hidden = true;
        if (done) {
          done.hidden = false;
          done.focus();
        }
        return;
      }
      if (res.status === 429) {
        say(T.rate, true);
      } else if (res.status === 404) {
        say(T.off, true);
      } else {
        const j = await res.json().catch(() => ({}));
        if (Array.isArray(j.fields) && j.fields.length > 0) {
          for (const f of j.fields) if (FIELDS.includes(f)) setErr(f, T[f]);
          say(T.fix, true);
          focusFirstBad();
        } else {
          say(T.down, true);
        }
      }
    } catch {
      say(T.down, true);
    } finally {
      if (submit) submit.disabled = false;
    }
  });
})();
