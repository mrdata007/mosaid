// Free guide 2027 ad landing pages (guide-2027/index.html FR, ar.html AR). First-party file, no inline script (site CSP).
// 1) Copies utm_source / utm_medium / utm_campaign / utm_content (and ?source=) of the page address into the hidden fields.
// 2) Gets a form token (GET /v1/public/guide-leads/token) when the page opens: the API takes it from 3 seconds to
//    30 minutes after, once. Checks the fields (same rules as the API: api/src/public/guide-leads.ts), then posts the
//    form with fetch (form-urlencoded, Accept: application/json, no cookies: a simple CORS request). Token refused
//    (form_expired): a new token, 3 seconds, one more try.
// 3) Success (one neutral answer for every accepted form): the form is replaced by "Vérifiez votre boîte e-mail".
//    Errors in plain words next to the field. Without JavaScript the browser posts the same form and the API answers
//    303 back to #envoye / #erreur (shown with CSS :target).
// 4) Once the form is accepted, tells consent.js to count a Lead (no name, e-mail or sector). It does nothing unless the
//    visitor clicked "Accepter" in the cookie notice.
// This file itself: no cookie, no storage, no request to another host than the API.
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
      prenom: 'Écrivez votre prénom : lettres seulement (pas de chiffre ni de lien), 40 caractères au plus.',
      email: 'Cette adresse e-mail ne semble pas valide. Exemple : prenom@entreprise.ma',
      secteur: 'Choisissez votre secteur.',
      consentement: 'Cochez la case pour recevoir le guide.',
      fix: 'Merci de corriger les champs indiqués.',
      sending: 'Envoi en cours…',
      rate: 'Trop d’essais depuis votre connexion. Réessayez dans une heure.',
      expired: 'La page a expiré. Rechargez-la puis réessayez.',
      off: 'Le guide n’est pas encore disponible. Réessayez plus tard ou écrivez-nous à contact@mosaid.ma.',
      down: 'Impossible de joindre le serveur pour le moment. Vérifiez votre connexion et réessayez.',
    },
    ar: {
      prenom: 'اكتب اسمك الشخصي: حروف فقط (بدون أرقام أو روابط)، 40 حرفاً على الأكثر.',
      email: 'يبدو أن هذا البريد الإلكتروني غير صحيح. مثال: prenom@entreprise.ma',
      secteur: 'اختر قطاعك.',
      consentement: 'ضع علامة في الخانة لتتوصل بالدليل.',
      fix: 'المرجو تصحيح الخانات المشار إليها.',
      sending: 'جارٍ الإرسال…',
      rate: 'محاولات كثيرة من اتصالك. أعد المحاولة بعد ساعة.',
      expired: 'انتهت صلاحية الصفحة. أعد تحميلها ثم حاول مجدداً.',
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

  // 2) form token: fetched once the page opens, renewed when older than 25 minutes or refused.
  const MIN_AGE = 3_000;
  const MAX_AGE = 25 * 60_000;
  let token = null;
  let tokenAt = 0;
  const getToken = async () => {
    try {
      const res = await fetch(`${apiBase}/v1/public/guide-leads/token`, { headers: { accept: 'application/json' }, credentials: 'omit' });
      if (res.status === 404) return 'off';
      if (!res.ok) return null;
      const j = await res.json().catch(() => ({}));
      if (typeof j.token !== 'string') return null;
      token = j.token;
      tokenAt = Date.now();
      return 'ok';
    } catch {
      return null;
    }
  };
  const tokenReady = getToken();
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  /** A usable token, waiting out the 3 seconds if needed; 'off' when the form is closed; null when unreachable. */
  const freshToken = async (renew) => {
    const first = await tokenReady;
    if (first === 'off') return 'off';
    if (renew || !token || Date.now() - tokenAt > MAX_AGE) {
      const r = await getToken();
      if (r !== 'ok') return r;
    }
    const wait = tokenAt + MIN_AGE - Date.now();
    if (wait > 0) await sleep(wait);
    return token;
  };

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
  // Same rule as the API (mail/brevo-guide.ts validFirstName): letters, spaces, ' and -, 1 to 40, one letter at least.
  const NAME = /^[A-Za-z\u00C0-\u00D6\u00D8-\u00F6\u00F8-\u024F\u0621-\u063A\u0641-\u065F\u0670-\u06D3\u0640 '\u2019-]{1,40}$/u;
  const LETTER = /[A-Za-z\u00C0-\u00D6\u00D8-\u00F6\u00F8-\u024F\u0621-\u063A\u0641-\u064A\u0671-\u06D3]/u;

  form.addEventListener('submit', async (ev) => {
    ev.preventDefault();
    clearErrs();
    const fd = new FormData(form);
    const prenom = String(fd.get('prenom') || '').trim().replace(/\s+/g, ' ');
    const email = String(fd.get('email') || '').trim().toLowerCase();
    const secteur = String(fd.get('secteur') || '');
    const consent = form.querySelector('#g-consent')?.checked === true;

    let ok = true;
    if (!NAME.test(prenom) || !LETTER.test(prenom)) { setErr('prenom', T.prenom); ok = false; }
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
      let res = null;
      for (let attempt = 0; attempt < 2; attempt += 1) {
        const jeton = await freshToken(attempt > 0);
        if (jeton === 'off') { say(T.off, true); return; }
        if (!jeton) { say(T.down, true); return; }
        body.set('jeton', jeton);
        token = null; // a token is good once
        res = await fetch(`${apiBase}/v1/public/guide-leads`, {
          method: 'POST',
          headers: { 'content-type': 'application/x-www-form-urlencoded', accept: 'application/json' },
          body: body.toString(),
          credentials: 'omit',
        });
        if (res.status !== 400) break;
        const j = await res.clone().json().catch(() => ({}));
        if (j.code !== 'form_expired') break;
      }
      if (res.ok) {
        if (typeof window.mosaidTrackLead === 'function') window.mosaidTrackLead('guide-2027');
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
        if (j.code === 'form_expired') {
          say(T.expired, true);
        } else if (Array.isArray(j.fields) && j.fields.length > 0) {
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
