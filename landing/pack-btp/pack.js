// Pack BTP & Marchés publics ad landing & delivery pages (pack-btp/index.html FR, ar.html AR, merci/).
// First-party file, zero inline script (strict site CSP).
// 1) Saves source + utm_* query params in sessionStorage ('mosaid_utm') so downstream clicks to /inscription/
//    retain first-party attribution across pages, even when visitors decline third-party measurement cookies.
// 2) Posts offre=pack-btp to POST /v1/public/guide-leads with single-use form token and honeypot.
// 3) Fires window.mosaidTrackLead('pack-btp-whatsapp') when the 1-click WhatsApp CTA is clicked (consented only).
(() => {
  'use strict';
  const lang = document.documentElement.lang === 'ar' ? 'ar' : 'fr';
  const main = document.getElementById('main');
  const form = document.getElementById('pk-form');
  const done = document.getElementById('pk-done');
  const msg = document.getElementById('pk-msg');
  const submit = document.getElementById('pk-submit');
  const UTM_KEY = 'mosaid_utm';

  const clean = (v, max) => String(v || '').replace(/[\u0000-\u001f\u007f]+/g, ' ').trim().slice(0, max);
  const params = new URLSearchParams(window.location.search);

  // Persist first-party attribution for the session (source + utm_*) so /inscription/ can read it.
  const loadStoredUtm = () => {
    try {
      const raw = window.sessionStorage.getItem(UTM_KEY);
      return raw ? JSON.parse(raw) : {};
    } catch {
      return {};
    }
  };
  const saved = loadStoredUtm();
  const nextUtm = { ...saved };
  const srcParam = clean(params.get('source') || (params.get('src') === 'wa' ? 'wa-pack-btp' : ''), 60);
  if (srcParam) nextUtm.source = srcParam;
  else if (!nextUtm.source) nextUtm.source = 'pack-btp';
  for (const k of ['utm_source', 'utm_medium', 'utm_campaign', 'utm_content']) {
    const v = clean(params.get(k), 100);
    if (v) nextUtm[k] = v;
  }
  try {
    window.sessionStorage.setItem(UTM_KEY, JSON.stringify(nextUtm));
  } catch {
    // private mode: links still carry static defaults
  }

  // Propagate captured UTMs onto downstream trial links on /pack-btp/merci/
  document.querySelectorAll('[data-trial-link]').forEach((a) => {
    try {
      const u = new URL(a.getAttribute('href') || '', window.location.href);
      if (nextUtm.source) u.searchParams.set('source', nextUtm.source);
      for (const k of ['utm_source', 'utm_medium', 'utm_campaign', 'utm_content']) {
        if (nextUtm[k]) u.searchParams.set(k, nextUtm[k]);
      }
      a.setAttribute('href', u.pathname + u.search + u.hash);
    } catch {
      // keep static href
    }
  });

  // Consented Lead event on WhatsApp 1-click Pack CTA (no-op unless cookie consent accepted)
  document.querySelectorAll('[data-wa-pack]').forEach((el) => {
    el.addEventListener('click', () => {
      if (typeof window.mosaidTrackLead === 'function') window.mosaidTrackLead('pack-btp-whatsapp');
    });
  });

  if (!form) return;

  let apiBase = (main?.dataset.api || 'https://api.mosaid.ma').replace(/\/+$/, '');
  const local = /^(127\.0\.0\.1|localhost)$/.test(window.location.hostname);
  const apiParam = params.get('api');
  if (local && apiParam && /^http:\/\/(127\.0\.0\.1|localhost):\d+$/.test(apiParam)) apiBase = apiParam;

  const T = {
    fr: {
      prenom: 'Écrivez votre prénom : lettres seulement (pas de chiffre ni de lien), 40 caractères au plus.',
      email: 'Cette adresse e-mail ne semble pas valide. Exemple : prenom@entreprise.ma',
      secteur: 'Choisissez votre activité.',
      consentement: 'Cochez la case pour recevoir le pack par e-mail.',
      fix: 'Merci de corriger les champs indiqués.',
      sending: 'Envoi en cours…',
      rate: 'Trop d’essais depuis votre connexion. Réessayez dans une heure.',
      expired: 'La page a expiré. Rechargez-la puis réessayez.',
      off: 'Le pack par e-mail est momentanément fermé. Utilisez le bouton WhatsApp ci-dessous ou écrivez à contact@mosaid.ma.',
      down: 'Impossible de joindre le serveur pour le moment. Vérifiez votre connexion et réessayez.',
    },
    ar: {
      prenom: 'اكتب اسمك الشخصي: حروف فقط (بدون أرقام أو روابط)، 40 حرفاً على الأكثر.',
      email: 'يبدو أن هذا البريد الإلكتروني غير صحيح. مثال: prenom@entreprise.ma',
      secteur: 'اختر مجال نشاطك.',
      consentement: 'ضع علامة في الخانة للتوصل بالحزمة عبر البريد الإلكتروني.',
      fix: 'المرجو تصحيح الخانات المشار إليها.',
      sending: 'جارٍ الإرسال…',
      rate: 'محاولات كثيرة من اتصالك. أعد المحاولة بعد ساعة.',
      expired: 'انتهت صلاحية الصفحة. أعد تحميلها ثم حاول مجدداً.',
      off: 'استلام الحزمة عبر البريد متوقف مؤقتاً. استعمل زر واتساب أسفله أو راسلنا على contact@mosaid.ma.',
      down: 'تعذّر الاتصال بالخادم حالياً. تحقّق من اتصالك وأعد المحاولة.',
    },
  }[lang];

  // Fill hidden fields from captured attribution
  for (const name of ['source', 'utm_source', 'utm_medium', 'utm_campaign', 'utm_content']) {
    const el = form.querySelector(`input[name="${name}"]`);
    if (el && nextUtm[name]) el.value = nextUtm[name];
  }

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
  const NAME = /^[A-Za-z\u00C0-\u00D6\u00D8-\u00F6\u00F8-\u024F\u0621-\u063A\u0641-\u065F\u0670-\u06D3\u0640 '\u2019-]{1,40}$/u;
  const LETTER = /[A-Za-z\u00C0-\u00D6\u00D8-\u00F6\u00F8-\u024F\u0621-\u063A\u0641-\u064A\u0671-\u06D3]/u;

  form.addEventListener('submit', async (ev) => {
    ev.preventDefault();
    clearErrs();
    const fd = new FormData(form);
    const prenom = String(fd.get('prenom') || '').trim().replace(/\s+/g, ' ');
    const email = String(fd.get('email') || '').trim().toLowerCase();
    const secteur = String(fd.get('secteur') || '');
    const consent = form.querySelector('#p-consent')?.checked === true;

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
        offre: 'pack-btp',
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
        token = null;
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
