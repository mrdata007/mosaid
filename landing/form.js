// "Parlez à notre équipe" form (index.html, ar.html, demo.html): checks the fields, posts with fetch
// and shows the answer in the page. Without this file the browser posts the same form normally and
// the API redirects back to demande-recue.html or demo.html#erreur-... (api/src/public/demo-request.ts).
// The request is a "simple" CORS request (form-urlencoded, Accept: application/json, no cookies), so
// no preflight. Nothing else is sent anywhere.
(() => {
  'use strict';
  const lang = document.documentElement.lang === 'ar' ? 'ar' : 'fr';
  const M = {
    fr: {
      required: 'Champ obligatoire.',
      email: 'Adresse email invalide.',
      ice: "L'ICE compte exactement 15 chiffres.",
      entreprise: '2 caractères minimum.',
      long: 'Texte trop long.',
      fix: 'Merci de corriger les champs indiqués.',
      sending: 'Envoi en cours…',
      okTitle: 'Merci, c’est bien reçu.',
      ok: 'Notre équipe vous recontactera à l’adresse indiquée pour préparer votre essai.',
      dupTitle: 'Votre demande nous est déjà parvenue.',
      dup: 'Pas besoin de la renvoyer : notre équipe vous recontacte très vite.',
      rate: "Trop d'envois depuis votre connexion. Réessayez dans une heure, ou écrivez-nous à contact@mosaid.ma.",
      other: "L'envoi n'a pas abouti. Réessayez dans un instant, ou écrivez-nous à contact@mosaid.ma.",
    },
    ar: {
      required: 'هذا الحقل إلزامي.',
      email: 'البريد الإلكتروني غير صحيح.',
      ice: 'يتكوّن ICE من 15 رقماً بالضبط.',
      entreprise: 'حرفان على الأقل.',
      long: 'النص طويل جداً.',
      fix: 'يرجى تصحيح الحقول المشار إليها.',
      sending: 'جارٍ الإرسال…',
      okTitle: 'شكراً، توصّلنا بطلبك.',
      ok: 'سيتواصل معك فريقنا عبر البريد الذي أدخلته لفتح حساب التجربة.',
      dupTitle: 'سبق أن توصّلنا بطلبك.',
      dup: 'لا داعي لإرساله من جديد، سيتصل بك فريقنا قريباً.',
      rate: 'عدد كبير من الإرسالات من اتصالك. حاول بعد ساعة، أو راسلنا على contact@mosaid.ma.',
      other: 'تعذّر الإرسال. حاول بعد لحظات، أو راسلنا على contact@mosaid.ma.',
    },
  }[lang];

  const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
  /** Same rules as the API's Zod schema (DemoRequestSchema). Returns an error message or ''. */
  function check(el) {
    const v = el.value.trim();
    const max = +el.getAttribute('maxlength') || 0;
    if (el.required && v === '') return M.required;
    if (v === '') return '';
    if (el.name === 'email' && !EMAIL.test(v)) return M.email;
    if (el.name === 'ice' && !/^[0-9]{15}$/.test(v.replace(/\s+/g, ''))) return M.ice;
    if (el.name === 'entreprise' && v.length < 2) return M.entreprise;
    if (max && v.length > max) return M.long;
    return '';
  }
  const fieldsOf = (form) => [...form.querySelectorAll('input[name]:not([name="site_web"]), select[name]')];
  function mark(el, msg) {
    const err = document.getElementById(el.getAttribute('aria-describedby') || '');
    if (err) err.textContent = msg;
    if (msg) el.setAttribute('aria-invalid', 'true');
    else el.removeAttribute('aria-invalid');
  }

  // Local test only: ?api=http://127.0.0.1:PORT on a loopback page points the form at a local API.
  function endpoint(form) {
    const api = new URLSearchParams(location.search).get('api');
    const loop = /^(127\.0\.0\.1|localhost|\[::1\])$/.test(location.hostname);
    if (loop && api && /^http:\/\/(127\.0\.0\.1|localhost):\d+$/.test(api)) return api + new URL(form.action).pathname;
    return form.action;
  }

  function done(form, dup) {
    const keep = form.querySelector('.x');
    form.innerHTML = '';
    if (keep) form.append(keep);
    const box = document.createElement('div');
    box.className = 'done';
    box.tabIndex = -1;
    const h = document.createElement(form.closest('dialog') ? 'h2' : 'h1');
    h.id = 'demo-title';
    h.textContent = dup ? M.dupTitle : M.okTitle;
    const p = document.createElement('p');
    p.textContent = dup ? M.dup : M.ok;
    box.append(h, p);
    form.append(box);
    box.focus();
  }

  function setup(form) {
    form.noValidate = true; // our own messages, in the page's language
    const msg = form.querySelector('.form__msg');
    const btn = form.querySelector('button[type="submit"]');
    const say = (t, bad) => { if (msg) { msg.textContent = t; msg.classList.toggle('is-bad', !!bad); } };
    fieldsOf(form).forEach((el) => {
      el.addEventListener('blur', () => { if (el.value.trim() !== '' || el.hasAttribute('aria-invalid')) mark(el, check(el)); });
      // A field marked wrong is cleared as soon as it becomes right (typing, or choosing in the list).
      const recheck = () => { if (el.hasAttribute('aria-invalid') && check(el) === '') mark(el, ''); };
      el.addEventListener('input', recheck);
      el.addEventListener('change', recheck);
    });

    // Back from a no-JavaScript error redirect (demo.html?erreur=...&champs=a,b): mark the fields.
    const q = new URLSearchParams(location.search);
    (q.get('champs') || '').split(',').forEach((n) => { const el = form.elements.namedItem(n); if (el && el.name) mark(el, check(el) || M.required); });

    let busy = false;
    form.addEventListener('submit', async (e) => {
      e.preventDefault();
      if (busy) return;
      const bad = fieldsOf(form).filter((el) => { const m = check(el); mark(el, m); return m !== ''; });
      if (bad.length) { say(M.fix, true); bad[0].focus(); return; }
      busy = true;
      btn.disabled = true;
      say(M.sending);
      const body = new URLSearchParams(new FormData(form));
      body.set('ice', body.get('ice').replace(/\s+/g, ''));
      body.set('js', '1');
      try {
        const res = await fetch(endpoint(form), { method: 'POST', body, headers: { Accept: 'application/json' }, credentials: 'omit', mode: 'cors' });
        const data = await res.json().catch(() => ({}));
        if (res.ok && data.ok) return done(form, data.status === 'already_received');
        if (res.status === 400 && Array.isArray(data.fields) && data.fields.length) {
          data.fields.forEach((n) => { const el = form.elements.namedItem(n); if (el && el.name) mark(el, check(el) || M.required); });
          say(M.fix, true);
        } else say(res.status === 429 ? M.rate : M.other, true);
      } catch {
        say(M.other, true);
      } finally {
        busy = false;
        if (btn.isConnected) btn.disabled = false;
      }
    });
  }

  document.querySelectorAll('form[data-demo-form]').forEach(setup);
})();
