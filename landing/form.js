// "Demander une démo" form (dialog of index.html / ar.html and the topic pages, demo.html, tarifs.html, ar-*):
// checks the fields, posts them to the API (POST https://api.mosaid.ma/v1/public/demo-request,
// api/src/public/demo-request.ts) with fetch, and on success sends the visitor to merci.html / ar-merci.html.
// Those two pages are the lead conversion in Google Ads, so they are reached ONLY after the API answered
// 2xx "received". A duplicate (already_received) shows a message in the page and does not redirect.
// The request is a "simple" CORS request (form-urlencoded, Accept: application/json, no cookies): no
// preflight. If the API cannot be reached (network error or 5xx) the typed text is kept and the visitor gets a
// ready e-mail link and the WhatsApp button instead. Without JavaScript the browser posts the same form
// (the API answers 303 to demande-recue.html or demo.html?erreur=...). No cookie, no other request.
(() => {
  'use strict';
  const lang = document.documentElement.lang === 'ar' ? 'ar' : 'fr';
  const EMAIL_TO = 'contact@mosaid.ma';
  const WA = 'https://wa.me/212660904166?text=';
  const M = {
    fr: {
      required: 'Champ obligatoire.',
      email: 'Adresse e-mail invalide.',
      ice: 'L’ICE compte exactement 15 chiffres.',
      telephone: 'Numéro invalide (ex. 06 12 34 56 78).',
      entreprise: '2 caractères minimum.',
      long: 'Texte trop long.',
      fix: 'Merci de corriger les champs indiqués.',
      sending: 'Envoi en cours…',
      dupTitle: 'Votre demande nous est déjà parvenue.',
      dup: 'Pas besoin de la renvoyer : notre équipe vous recontacte très vite.',
      rate: 'Trop d’envois depuis votre connexion. Réessayez dans une heure, ou écrivez-nous par e-mail ou sur WhatsApp.',
      down: 'L’envoi n’a pas abouti, mais vos réponses sont conservées. Réessayez dans un instant, ou contactez-nous directement :',
      mail: 'Envoyer par e-mail',
      wa: 'Écrire sur WhatsApp',
      waText: 'Bonjour, je souhaite une démo de Mosaid.',
      subject: 'Demande de démo Mosaid',
      intro: 'Bonjour l’équipe Mosaid,\r\n\r\nJe souhaite demander une démo et ouvrir un essai gratuit de 30 jours.\r\n',
      outro: '\r\nMerci de me recontacter.',
      labels: { prenom: 'Prénom', nom: 'Nom', email: 'E-mail professionnel', telephone: 'Téléphone (WhatsApp)', entreprise: 'Entreprise', ice: 'ICE', taille: 'Taille', module: 'Module', formule: 'Formule', role: 'Rôle', message: 'Besoins' },
      thanks: 'merci.html',
    },
    ar: {
      required: 'هذا الحقل إلزامي.',
      email: 'البريد الإلكتروني غير صحيح.',
      ice: 'يتكوّن ICE من 15 رقماً بالضبط.',
      telephone: 'رقم غير صحيح (مثال: 06 12 34 56 78).',
      entreprise: 'حرفان على الأقل.',
      long: 'النص طويل جداً.',
      fix: 'يرجى تصحيح الحقول المشار إليها.',
      sending: 'جارٍ الإرسال…',
      dupTitle: 'سبق أن توصّلنا بطلبك.',
      dup: 'لا داعي لإرساله من جديد، سيتصل بك فريقنا قريباً.',
      rate: 'عدد كبير من الإرسالات من اتصالك. حاول بعد ساعة، أو راسلنا بالبريد أو على واتساب.',
      down: 'تعذّر الإرسال، لكن بياناتك محفوظة في الاستمارة. حاول بعد لحظات، أو تواصل معنا مباشرة:',
      mail: 'إرسال بالبريد الإلكتروني',
      wa: 'مراسلتنا على واتساب',
      waText: 'السلام عليكم، أريد عرضاً تجريبياً لـ Mosaid.',
      subject: 'طلب عرض تجريبي Mosaid',
      intro: 'مرحباً فريق Mosaid،\r\n\r\nأرغب في طلب عرض تجريبي وفتح تجربة مجانية لمدة 30 يوماً.\r\n',
      outro: '\r\nشكراً لتواصلكم معي.',
      labels: { prenom: 'الاسم الشخصي', nom: 'الاسم العائلي', email: 'البريد الإلكتروني', telephone: 'الهاتف (واتساب)', entreprise: 'المقاولة', ice: 'ICE', taille: 'الحجم', module: 'الوحدة', formule: 'الصيغة', role: 'الدور', message: 'الاحتياجات' },
      thanks: 'ar-merci.html',
    },
  }[lang];

  const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
  /** Arabic-Indic (٠-٩) and Persian (۰-۹) digits -> 0-9; the API does the same (it is the real gate). */
  const digits = (s) => s.replace(/[٠-٩۰-۹]/g, (d) => String(d.charCodeAt(0) & 0xf));
  /** The ICE as sent: Western digits, no spaces. */
  const ice = (s) => digits(s).replace(/\s+/g, '');
  /** The API's phone rule (contract adminPhone): Arabic-Indic digits, spaces, dots, dashes; 06… / 00… / +… -> +E.164, or ''. */
  function phone(raw) {
    const s = digits(raw.trim())
      .replace(/[\s.()-]/g, '');
    const e = /^0[5-7][0-9]{8}$/.test(s) ? `+212${s.slice(1)}` : /^00[1-9][0-9]{7,14}$/.test(s) ? `+${s.slice(2)}` : s;
    return /^\+[1-9][0-9]{7,14}$/.test(e) ? e : '';
  }
  /** Same rules as the API's Zod schema (DemoRequestSchema). Returns an error message or ''. */
  function check(el) {
    const v = el.value.trim();
    const max = +el.getAttribute('maxlength') || 0;
    if (el.required && v === '') return M.required;
    if (v === '') return '';
    if (el.name === 'email' && !EMAIL.test(v)) return M.email;
    if (el.name === 'ice' && !/^[0-9]{15}$/.test(ice(v))) return M.ice;
    if (el.name === 'telephone' && !phone(v)) return M.telephone;
    if (el.name === 'entreprise' && v.length < 2) return M.entreprise;
    if (max && v.length > max) return M.long;
    return '';
  }
  // Every named control except the honeypot (the extra fields are outside the native post: form="demo-extra").
  const fieldsOf = (form) => [...form.querySelectorAll('input[name]:not([name="site_web"]), select[name], textarea[name]')];
  const val = (form, n) => { const el = fieldsOf(form).find((x) => x.name === n); return el ? el.value.trim() : ''; };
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

  /** The API knows prenom, nom, email, telephone, taille, entreprise, ice, role, source, langue (and the rest of the
   * file, sent by the coming chat intake): module / formule / needs go into "source". */
  function payload(form) {
    const body = new URLSearchParams();
    for (const n of ['prenom', 'nom', 'email', 'taille', 'entreprise', 'role']) body.set(n, val(form, n));
    body.set('ice', ice(val(form, 'ice')));
    if (fieldsOf(form).some((x) => x.name === 'telephone')) body.set('telephone', phone(val(form, 'telephone')));
    body.set('langue', lang);
    const extra = [['module', 'module'], ['formule', 'formule'], ['message', 'besoins']]
      .map(([n, k]) => (val(form, n) ? `${k}: ${val(form, n)}` : ''))
      .filter(Boolean);
    extra.push(`page: ${location.pathname}`);
    body.set('source', extra.join(' | ').slice(0, 200));
    body.set('site_web', (form.querySelector('input[name="site_web"]') || { value: '' }).value);
    body.set('js', '1');
    return body;
  }

  function mailtoOf(form) {
    const lines = fieldsOf(form).filter((el) => el.value.trim() && M.labels[el.name]).map((el) => `${M.labels[el.name]} : ${el.value.trim()}`);
    const body = `${M.intro}\r\n${lines.join('\r\n')}\r\n${M.outro}`;
    return `mailto:${EMAIL_TO}?subject=${encodeURIComponent(M.subject)}&body=${encodeURIComponent(body)}`;
  }

  function link(cls, href, text, blank) {
    const a = document.createElement('a');
    a.className = cls;
    a.href = href;
    a.textContent = text;
    if (blank) { a.target = '_blank'; a.rel = 'noopener'; }
    return a;
  }

  /** Network error / 5xx / 429: keep the typed text, add an e-mail link and the WhatsApp button. */
  function fallback(form, say, text) {
    say(text, true);
    let box = form.querySelector('.form__fallback');
    if (!box) {
      box = document.createElement('div');
      box.className = 'actions actions--wrap form__fallback';
      const after = form.querySelector('.form__msg');
      (after && after.parentNode ? after.parentNode : form).insertBefore(box, after ? after.nextSibling : null);
    }
    box.textContent = '';
    box.append(
      link('btn btn--ghost', mailtoOf(form), M.mail),
      link('btn btn--wa', WA + encodeURIComponent(M.waText), M.wa, true),
    );
  }

  function duplicate(form) {
    const keep = form.querySelector('.x');
    form.innerHTML = '';
    if (keep) form.append(keep);
    const box = document.createElement('div');
    box.className = 'done';
    box.tabIndex = -1;
    const h = document.createElement(form.closest('dialog') ? 'h2' : 'h1');
    h.textContent = M.dupTitle;
    const p = document.createElement('p');
    p.textContent = M.dup;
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
      const recheck = () => { if (el.hasAttribute('aria-invalid') && check(el) === '') mark(el, ''); };
      el.addEventListener('input', recheck);
      el.addEventListener('change', recheck);
    });

    // Back from a no-JavaScript error redirect (demo.html?erreur=...&champs=a,b): mark the fields.
    const q = new URLSearchParams(location.search);
    (q.get('champs') || '').split(',').forEach((n) => { const el = fieldsOf(form).find((x) => x.name === n); if (el) mark(el, check(el) || M.required); });

    let busy = false;
    form.addEventListener('submit', async (e) => {
      e.preventDefault();
      if (busy) return;
      const bad = fieldsOf(form).filter((el) => { const m = check(el); mark(el, m); return m !== ''; });
      if (bad.length) { say(M.fix, true); bad[0].focus(); return; }
      busy = true;
      btn.disabled = true;
      say(M.sending);
      let res = null;
      let data = {};
      try {
        res = await fetch(endpoint(form), { method: 'POST', body: payload(form), headers: { Accept: 'application/json' }, credentials: 'omit', mode: 'cors' });
        data = await res.json().catch(() => ({}));
      } catch {
        res = null;
      }
      busy = false;
      if (btn.isConnected) btn.disabled = false;
      if (res && res.ok && data.ok) {
        if (data.status === 'already_received') return duplicate(form);
        location.assign('/' + M.thanks); // only after a real "received"
        return;
      }
      if (res && res.status === 400) {
        const names = Array.isArray(data.fields) ? data.fields : [];
        names.forEach((n) => { const el = fieldsOf(form).find((x) => x.name === n); if (el) mark(el, check(el) || M.required); });
        say(M.fix, true);
        const first = form.querySelector('[aria-invalid]');
        if (first) first.focus();
      } else if (res && res.status === 429) {
        fallback(form, say, M.rate);
      } else {
        fallback(form, say, M.down); // network error, 5xx, 403 bad origin, anything unexpected
      }
    });
  }

  document.querySelectorAll('form[data-demo-form]').forEach(setup);
})();
