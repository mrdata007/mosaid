// "Demander une démo" form (dialog of index.html / ar.html and the topic pages, demo.html, tarifs.html, ar-*):
// checks the fields, posts them to the API (POST https://api.mosaid.ma/v1/public/demo-request,
// api/src/public/demo-request.ts) with fetch, and on success sends the visitor to merci.html / ar-merci.html.
// Those two pages are the lead conversion in Google Ads, so they are reached ONLY after the API answered
// 2xx "received". A duplicate (already_received) shows a message in the page and does not redirect.
// The request is a "simple" CORS request (form-urlencoded, Accept: application/json, no cookies): no
// preflight. If the API cannot be reached (network error or 5xx) the typed text is kept and the visitor gets a
// ready e-mail link and the WhatsApp button instead. Without JavaScript the browser posts the same form
// (the API answers 303 to demande-recue.html or demo.html?erreur=...). No cookie, no other request.
//
// Chat intake: when the page's <head> snippet has set html.js, the plain fields are replaced (hidden by CSS, kept in
// the DOM for the honeypot and for the fallback) by a step-by-step chat: one question at a time, FR or AR, with
// skip-logic, a summary card with "Modifier" per answer, then ONE post with every field of the prospect's file.
// The answers stay in sessionStorage (this tab only, cleared on send) so a reload does not lose them. If building
// the chat ever fails, the plain form and its handler below keep working.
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
      chars: 'Caractères non autorisés.',
      samePhone: 'Ce numéro est le vôtre : indiquez celui de la personne qui installe.',
      chat: {
        aria: 'Demande de démo, questions pas à pas',
        back: 'Retour', next: 'Continuer', edit: 'Modifier', send: 'Envoyer ma demande',
        count: (i, n) => `Question ${i} sur ${n}`,
        last: 'Dernière étape : vérifiez et envoyez',
        sumQ: 'Tout est bon ? Vérifiez votre demande avant de l’envoyer.',
        editOf: (k) => `Modifier : ${k}`,
        s: {
          entreprise: { q: 'Comment s’appelle votre entreprise ?', ph: { entreprise: 'Ex. Atlas Travaux SARL' } },
          ice: { q: 'Quel est l’ICE de l’entreprise ?', help: '15 chiffres, sans espace. Vous le trouvez sur vos factures et vos devis. Il nous sert à préparer votre essai.' },
          ville: { q: 'Dans quelle ville se trouve l’entreprise ?', ph: { ville: 'Casablanca' } },
          metier: { q: 'Quel est le métier principal de l’entreprise ?' },
          taille: { q: 'Combien de personnes travaillent dans l’entreprise ?' },
          tva: { q: 'L’entreprise est-elle assujettie à la TVA ?' },
          nom: { q: 'Comment vous appelez-vous ?', l: { prenom: 'Prénom', nom: 'Nom' } },
          role: { q: 'Quel est votre rôle dans l’entreprise ?', ph: { role: 'Gérant, comptable, chef de chantier…' } },
          gerant: { q: 'Vous êtes le gérant ?' },
          telephone: { q: 'Quel est votre numéro WhatsApp ?', help: 'Pour vous répondre rapidement. Exemple : 06 12 34 56 78.', ph: { telephone: '06 12 34 56 78' } },
          email: { q: 'Quel est votre e-mail professionnel ?', ph: { email: 'prenom@entreprise.ma' } },
          langue: { q: 'Dans quelle langue préférez-vous que nous vous répondions ?' },
          depart: { q: 'Démarrez-vous de zéro, ou avez-vous déjà des données à reprendre ?' },
          import: { q: 'Quel logiciel ou quel fichier utilisez-vous aujourd’hui ?', help: 'Par exemple Excel, Sage, Ciel…', quick: 'Papier / aucun logiciel', ph: { import_depuis: 'Excel' } },
          installe: { q: 'Qui va installer Mosaid ?' },
          installateur: { q: 'Qui est cette personne ?', help: 'Nous la contactons pour l’installation.', l: { installateur_nom: 'Son nom', installateur_tel: 'Son téléphone (WhatsApp)' }, ph: { installateur_tel: '06 12 34 56 78' } },
        },
        k: { entreprise: 'Entreprise', ice: 'ICE', ville: 'Ville', metier: 'Métier', taille: 'Effectif', tva: 'Assujettie à la TVA', nom: 'Nom', role: 'Rôle', gerant: 'Gérant de l’entreprise', telephone: 'WhatsApp', email: 'E-mail', langue: 'Langue', depart: 'Démarrage', import: 'Reprise depuis', installe: 'Installation de Mosaid', installateur: 'Personne qui installe' },
        o: {
          metier: { negoce: 'Négoce', btp: 'BTP', atelier: 'Atelier / fabrication', services: 'Services', autre: 'Autre' },
          taille: { '1-10': '1 à 10', '11-50': '11 à 50', '51-200': '51 à 200', '200+': 'Plus de 200' },
          tva: { oui: 'Oui', non: 'Non' },
          gerant: { oui: 'Oui', non: 'Non' },
          langue: { fr: 'Français', ar: 'العربية' },
          depart: { zero: 'Je démarre de zéro', import: 'J’ai déjà des données' },
          installe_seul: { oui: 'Moi-même', non: 'Quelqu’un d’autre' },
        },
      },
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
      chars: 'أحرف غير مسموح بها.',
      samePhone: 'هذا رقمك أنت: أدخل رقم الشخص الذي سيقوم بالتثبيت.',
      chat: {
        aria: 'طلب عرض تجريبي، أسئلة خطوة بخطوة',
        back: 'رجوع', next: 'متابعة', edit: 'تعديل', send: 'إرسال الطلب',
        count: (i, n) => `السؤال ${i} من ${n}`,
        last: 'الخطوة الأخيرة: راجع بياناتك ثم أرسل',
        sumQ: 'هل كل شيء صحيح؟ راجع طلبك قبل إرساله.',
        editOf: (k) => `تعديل: ${k}`,
        s: {
          entreprise: { q: 'ما اسم مقاولتك؟', ph: { entreprise: 'مثال: شركة الأطلس للأشغال' } },
          ice: { q: 'ما هو ICE المقاولة؟', help: '15 رقماً دون فراغات. تجده في فواتيرك وعروض الأسعار. نحتاجه لتهيئة تجربتك.' },
          ville: { q: 'في أي مدينة توجد المقاولة؟', ph: { ville: 'الدار البيضاء' } },
          metier: { q: 'ما هو النشاط الرئيسي للمقاولة؟' },
          taille: { q: 'كم عدد الأشخاص العاملين في المقاولة؟' },
          tva: { q: 'هل المقاولة خاضعة للضريبة على القيمة المضافة؟' },
          nom: { q: 'ما اسمك؟', l: { prenom: 'الاسم الشخصي', nom: 'الاسم العائلي' } },
          role: { q: 'ما هو دورك في المقاولة؟', ph: { role: 'مسيّر، محاسب، رئيس ورش…' } },
          gerant: { q: 'هل أنت مسيّر المقاولة؟' },
          telephone: { q: 'ما هو رقم واتساب الخاص بك؟', help: 'لنردّ عليك بسرعة. مثال: 06 12 34 56 78.', ph: { telephone: '06 12 34 56 78' } },
          email: { q: 'ما هو بريدك الإلكتروني المهني؟', ph: { email: 'name@entreprise.ma' } },
          langue: { q: 'بأي لغة تفضّل أن نتواصل معك؟' },
          depart: { q: 'هل تبدأ من الصفر أم لديك معطيات تريد نقلها؟' },
          import: { q: 'ما هو البرنامج أو الملف الذي تستعمله اليوم؟', help: 'مثلاً Excel أو Sage أو Ciel…', quick: 'ورقي / بدون برنامج', ph: { import_depuis: 'Excel' } },
          installe: { q: 'من سيقوم بتثبيت Mosaid؟' },
          installateur: { q: 'من هو هذا الشخص؟', help: 'سنتصل به من أجل التثبيت.', l: { installateur_nom: 'اسمه', installateur_tel: 'هاتفه (واتساب)' }, ph: { installateur_tel: '06 12 34 56 78' } },
        },
        k: { entreprise: 'المقاولة', ice: 'ICE', ville: 'المدينة', metier: 'النشاط', taille: 'عدد العاملين', tva: 'خاضعة للضريبة على القيمة المضافة', nom: 'الاسم', role: 'الدور', gerant: 'مسيّر المقاولة', telephone: 'واتساب', email: 'البريد الإلكتروني', langue: 'اللغة', depart: 'البداية', import: 'النقل من', installe: 'تثبيت Mosaid', installateur: 'الشخص الذي يثبّت' },
        o: {
          metier: { negoce: 'التجارة والتوزيع', btp: 'البناء والأشغال العمومية', atelier: 'الورشة والتصنيع', services: 'الخدمات', autre: 'نشاط آخر' },
          taille: { '1-10': 'من 1 إلى 10', '11-50': 'من 11 إلى 50', '51-200': 'من 51 إلى 200', '200+': 'أكثر من 200' },
          tva: { oui: 'نعم', non: 'لا' },
          gerant: { oui: 'نعم', non: 'لا' },
          langue: { fr: 'Français', ar: 'العربية' },
          depart: { zero: 'أبدأ من الصفر', import: 'لدي معطيات سابقة' },
          installe_seul: { oui: 'أنا بنفسي', non: 'شخص آخر' },
        },
      },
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
   * file, sent by the chat intake below): module / formule / needs go into "source". */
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
  function fallback(form, say, text, mail) {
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
      link('btn btn--ghost', mail || mailtoOf(form), M.mail),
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

  // ------------------------------------------------------------------------------------------------ chat intake
  /** The API's e-mail rule (Zod 4 `email`). */
  const EMAIL_API = /^(?:[A-Za-z0-9_'+\-]+\.)*[A-Za-z0-9_'+\-]*[A-Za-z0-9_+-]@(?:[A-Za-z0-9][A-Za-z0-9\-]*\.)+[A-Za-z]{2,}$/;
  const STORE = 'mosaid-demo-chat-v1';
  const OPTS = {
    metier: ['negoce', 'btp', 'atelier', 'services', 'autre'],
    taille: ['1-10', '11-50', '51-200', '200+'],
    tva: ['oui', 'non'],
    gerant: ['oui', 'non'],
    langue: ['fr', 'ar'],
    depart: ['zero', 'import'],
    installe_seul: ['oui', 'non'],
  };
  /** A text field: n = the API field name, k = its rule (text | ice | phone | email). */
  const F = (n, k, o = {}) => ({ n, k, max: 80, ...o });
  const PHONE = { max: 40, type: 'tel', im: 'tel', dir: 'ltr' };
  /** The questions, in order. f = text fields, c = a choice (the API field name). `on` = skip-logic. */
  const STEPS = [
    { id: 'entreprise', f: [F('entreprise', 'text', { max: 160, min: 2, ac: 'organization' })] },
    { id: 'ice', f: [F('ice', 'ice', { max: 30, im: 'numeric', ac: 'off', dir: 'ltr', ph: '000000000000000' })] },
    { id: 'ville', f: [F('ville', 'text', { ac: 'address-level2' })] },
    { id: 'metier', c: 'metier' },
    { id: 'taille', c: 'taille' },
    { id: 'tva', c: 'tva' },
    { id: 'nom', f: [F('prenom', 'text', { ac: 'given-name' }), F('nom', 'text', { ac: 'family-name' })] },
    { id: 'role', f: [F('role', 'text', { max: 120, ac: 'organization-title' })] },
    { id: 'gerant', c: 'gerant' },
    { id: 'telephone', f: [F('telephone', 'phone', { ...PHONE, ac: 'tel' })] },
    { id: 'email', f: [F('email', 'email', { max: 254, type: 'email', ac: 'email', dir: 'ltr' })] },
    { id: 'langue', c: 'langue' },
    { id: 'depart', c: 'depart' },
    { id: 'import', on: (a) => a.depart === 'import', f: [F('import_depuis', 'text', { max: 120, ac: 'off' })] },
    { id: 'installe', c: 'installe_seul' },
    { id: 'installateur', on: (a) => a.installe_seul === 'non', f: [F('installateur_nom', 'text', { ac: 'off' }), F('installateur_tel', 'phone', { ...PHONE, ac: 'off' })] },
  ];
  const stepById = (id) => STEPS.find((s) => s.id === id);
  const stepKeys = (s) => (s.c ? [s.c] : s.f.map((f) => f.n));
  const KEYS = new Set(STEPS.flatMap(stepKeys));
  const el = (tag, cls, text) => {
    const e = document.createElement(tag);
    if (cls) e.className = cls;
    if (text) e.textContent = text;
    return e;
  };

  function chat(form) {
    const C = M.chat;
    const host = form.querySelector('.form__fields');
    if (!host) throw new Error('no fields');
    const A = Object.create(null); // answers by API field name, as typed (or the choice value)
    let cur = STEPS[0].id; // current step id, or 'summary'
    let hist = []; // steps left behind, for the Back button
    let editing = false; // came from the summary: after this answer, go to the next unanswered step or back to it
    let busy = false;
    let shownAt = 0;
    let focusEl = null;
    let sendBtn = null;

    // -- answers kept in this tab only (sessionStorage), dropped on send
    try {
      const s = JSON.parse(sessionStorage.getItem(STORE) || 'null');
      if (s && typeof s.a === 'object' && s.a) {
        for (const [k, v] of Object.entries(s.a)) if (KEYS.has(k) && typeof v === 'string' && (!OPTS[k] || OPTS[k].includes(v))) A[k] = v.slice(0, 300);
        if (s.cur === 'summary' || stepById(s.cur)) cur = s.cur;
        if (Array.isArray(s.h)) hist = s.h.filter((id) => id === 'summary' || stepById(id)).slice(-60);
        editing = s.e === true;
      }
    } catch { /* storage blocked: the chat works, it just forgets on reload */ }
    const save = () => { try { sessionStorage.setItem(STORE, JSON.stringify({ a: { ...A }, cur, h: hist, e: editing })); } catch { /* ignore */ } };
    const wipe = () => { try { sessionStorage.removeItem(STORE); } catch { /* ignore */ } };

    const active = () => STEPS.filter((s) => !s.on || s.on(A));
    /** Same rules as the API (DemoRequestSchema); an error message or ''. */
    function ferr(f, raw) {
      const v = (raw || '').trim();
      if (v === '') return M.required;
      if (/[\u0000-\u001f\u007f]/.test(v)) return M.chars;
      if (v.length > f.max) return M.long;
      if (f.min && v.length < f.min) return M.entreprise;
      if (f.k === 'email' && !EMAIL_API.test(v)) return M.email;
      if (f.k === 'ice' && !/^[0-9]{15}$/.test(ice(v))) return M.ice;
      if (f.k === 'phone') {
        if (!phone(v)) return M.telephone;
        if (f.n === 'installateur_tel' && phone(v) === phone(A.telephone || '')) return M.samePhone;
      }
      return '';
    }
    const serr = (s) => (s.c ? (OPTS[s.c].includes(A[s.c]) ? '' : M.required) : s.f.map((f) => ferr(f, A[f.n])).find((m) => m) || '');
    const done = (s) => serr(s) === '';
    /** The answer as the summary and the e-mail show it. */
    function disp(s) {
      if (s.c) return C.o[s.c][A[s.c]] || '';
      if (s.id === 'nom') return `${A.prenom.trim()} ${A.nom.trim()}`;
      if (s.id === 'ice') return ice(A.ice);
      if (s.id === 'installateur') return `${A.installateur_nom.trim()} · ${phone(A.installateur_tel)}`;
      return s.f.map((f) => (f.k === 'phone' ? phone(A[f.n]) : A[f.n].trim())).join(' ');
    }
    const ltrValue = (s) => ['ice', 'telephone', 'email'].includes(s.id);

    // -- the frame (built once)
    const root = el('div', 'chat');
    root.setAttribute('role', 'group');
    root.setAttribute('aria-label', C.aria);
    const bar = el('div', 'chat__bar');
    const back = el('button', 'chat__back', C.back);
    back.type = 'button';
    const prog = el('progress', 'chat__prog');
    const count = el('span', 'chat__count');
    count.setAttribute('aria-hidden', 'true');
    count.dir = 'ltr';
    bar.append(back, prog, count);
    const log = el('div', 'chat__log');
    const box = el('div', 'chat__step');
    const msg = el('p', 'form__msg chat__msg');
    msg.setAttribute('role', 'status');
    msg.setAttribute('aria-live', 'polite');
    root.append(bar, log, box, msg);
    const say = (t, bad) => { msg.textContent = t; msg.classList.toggle('is-bad', !!bad); };

    function move(id, isBack) {
      if (!isBack && id !== cur) { hist.push(cur); if (hist.length > 60) hist.shift(); }
      cur = id;
      if (id === 'summary') editing = false;
      save();
      render(true);
    }
    function advance() {
      const acts = active();
      const next = editing ? acts.find((s) => !done(s)) : acts[acts.findIndex((s) => s.id === cur) + 1];
      move(next ? next.id : 'summary');
    }
    function goBack() {
      let id = hist.pop();
      while (id && id !== 'summary' && !active().some((s) => s.id === id)) id = hist.pop();
      if (id) move(id, true);
    }

    function flag(inp, errEl, m) {
      errEl.textContent = m;
      if (m) inp.setAttribute('aria-invalid', 'true');
      else inp.removeAttribute('aria-invalid');
    }

    function renderText(s) {
      const T = C.s[s.id];
      const multi = s.f.length > 1;
      const q = el(multi ? 'p' : 'label', 'chat__q', T.q);
      q.id = 'chat-q';
      if (!multi) q.htmlFor = `cf-${s.f[0].n}`;
      box.append(q);
      let help = null;
      if (T.help) { help = el('p', 'chat__help', T.help); help.id = 'chat-help'; box.append(help); }
      const grp = multi ? el('div', 'chat__fields') : box;
      if (multi) { grp.setAttribute('role', 'group'); grp.setAttribute('aria-labelledby', 'chat-q'); box.append(grp); }
      const rows = s.f.map((f) => {
        const wrap = multi ? el('label', 'fld') : el('div', 'chat__fld');
        if (multi) { wrap.htmlFor = `cf-${f.n}`; wrap.append(el('span', 'fld__l', T.l[f.n])); }
        const inp = el('input');
        inp.id = `cf-${f.n}`;
        inp.type = f.type || 'text';
        if (f.im) inp.inputMode = f.im;
        inp.autocomplete = f.ac || 'off';
        inp.maxLength = f.max;
        if (f.dir) inp.dir = f.dir;
        const ph = (T.ph && T.ph[f.n]) || f.ph;
        if (ph) inp.placeholder = ph;
        inp.setAttribute('aria-required', 'true');
        if (!multi) inp.setAttribute('aria-label', T.q); // the question is its <label for>; the name is repeated for tools that look inside the field
        inp.value = A[f.n] || '';
        const err = el('span', 'err');
        err.id = `chat-err-${f.n}`;
        err.setAttribute('role', 'alert');
        inp.setAttribute('aria-describedby', `${help ? 'chat-help ' : ''}${err.id}`);
        inp.addEventListener('input', () => {
          A[f.n] = inp.value;
          save();
          if (inp.hasAttribute('aria-invalid') && ferr(f, inp.value) === '') flag(inp, err, '');
        });
        inp.addEventListener('keydown', (e) => { if (e.key === 'Enter' && !e.isComposing) { e.preventDefault(); commit(); } });
        wrap.append(inp, err);
        grp.append(wrap);
        return { f, inp, err };
      });
      if (T.quick) { // a one-tap answer for visitors who have nothing to type (e.g. paper records)
        const qb = el('button', 'chat__chip chat__quick', T.quick);
        qb.type = 'button';
        qb.addEventListener('click', () => {
          if (Date.now() - shownAt < 250) return;
          rows[0].inp.value = T.quick;
          A[rows[0].f.n] = T.quick;
          advance();
        });
        box.append(qb);
      }
      const go = el('button', 'btn btn--primary btn--lg chat__next', C.next);
      go.type = 'button';
      box.append(go);
      function commit() {
        const bad = rows.filter(({ f, inp, err }) => { const m = ferr(f, inp.value); flag(inp, err, m); return m !== ''; });
        rows.forEach(({ f, inp }) => { A[f.n] = inp.value.trim(); });
        save();
        if (bad.length) { bad[0].inp.focus(); return; }
        advance();
      }
      go.addEventListener('click', commit);
      focusEl = rows[0].inp;
      s.rows = rows; // to show a refusal of the API on the field
    }

    function renderChoice(s) {
      const q = el('p', 'chat__q', C.s[s.id].q);
      q.id = 'chat-q';
      const grp = el('div', 'chat__choices');
      grp.setAttribute('role', 'group');
      grp.setAttribute('aria-labelledby', 'chat-q');
      OPTS[s.c].forEach((v) => {
        const b = el('button', 'chat__chip', C.o[s.c][v]);
        b.type = 'button';
        if (s.c === 'langue') b.lang = v;
        b.setAttribute('aria-pressed', A[s.c] === v ? 'true' : 'false');
        b.addEventListener('click', () => {
          if (Date.now() - shownAt < 250) return; // a double tap must not answer the next question too
          A[s.c] = v;
          advance();
        });
        grp.append(b);
        if (!focusEl || A[s.c] === v) focusEl = b;
      });
      box.append(q, grp);
    }

    function renderSummary(acts) {
      const q = el('p', 'chat__q', C.sumQ);
      q.id = 'chat-q';
      q.tabIndex = -1;
      const ul = el('ul', 'chat__sum');
      acts.forEach((s) => {
        const li = el('li');
        const v = el('span', 'chat__v');
        const ltr = (t) => { const b = el('bdi', '', t); b.dir = 'ltr'; return b; };
        if (s.id === 'installateur') v.append(`${A.installateur_nom.trim()} · `, ltr(phone(A.installateur_tel)));
        else if (ltrValue(s)) v.append(ltr(disp(s)));
        else v.textContent = disp(s);
        const k = C.k[s.id];
        const ed = el('button', 'chat__edit', C.edit);
        ed.type = 'button';
        ed.setAttribute('aria-label', C.editOf(k));
        ed.addEventListener('click', () => { editing = true; move(s.id); });
        li.append(el('span', 'chat__k', k), v, ed);
        ul.append(li);
      });
      sendBtn = el('button', 'btn btn--primary btn--lg chat__send', C.send);
      sendBtn.type = 'button';
      sendBtn.addEventListener('click', send);
      box.append(q, ul, sendBtn);
      focusEl = q;
    }

    function render(focusIt) {
      const acts = active();
      if (cur !== 'summary' && !acts.some((s) => s.id === cur)) cur = 'summary';
      const open = acts.find((s) => !done(s));
      if (cur === 'summary' && open) cur = open.id; // a restored summary with a hole in it
      const sum = cur === 'summary';
      const i = sum ? acts.length : acts.findIndex((s) => s.id === cur) + 1;
      prog.max = acts.length;
      prog.value = i;
      prog.setAttribute('aria-label', sum ? C.last : C.count(i, acts.length));
      count.textContent = `${i} / ${acts.length}`;
      back.hidden = hist.length === 0;
      log.textContent = '';
      if (!sum) acts.slice(Math.max(0, i - 3), i - 1).filter(done).forEach((p) => log.append(el('p', 'chat__b chat__b--q', C.s[p.id].q), el('p', 'chat__b chat__b--a', disp(p))));
      box.textContent = '';
      say('');
      const old = root.querySelector('.form__fallback');
      if (old) old.remove();
      focusEl = null;
      sendBtn = null;
      if (sum) renderSummary(acts);
      else if (stepById(cur).c) renderChoice(stepById(cur));
      else renderText(stepById(cur));
      focusEl.setAttribute('data-chat-focus', '');
      shownAt = Date.now();
      if (focusIt) focusEl.focus();
    }

    /** One post, only the API's fields; the answers of skipped questions are not sent. */
    function payload() {
      const b = new URLSearchParams();
      for (const n of ['prenom', 'nom', 'email', 'taille', 'entreprise', 'role', 'ville', 'metier', 'tva', 'langue', 'depart', 'gerant', 'installe_seul']) b.set(n, A[n].trim());
      b.set('ice', ice(A.ice));
      b.set('telephone', phone(A.telephone));
      if (A.depart === 'import') b.set('import_depuis', A.import_depuis.trim());
      if (A.installe_seul === 'non') { b.set('installateur_nom', A.installateur_nom.trim()); b.set('installateur_tel', phone(A.installateur_tel)); }
      b.set('source', `page: ${location.pathname}`.slice(0, 200));
      b.set('site_web', (form.querySelector('input[name="site_web"]') || { value: '' }).value);
      b.set('js', '1');
      return b;
    }
    function mailto() {
      const lines = active().map((s) => `${C.k[s.id]} : ${disp(s)}`);
      const body = `${M.intro}\r\n${lines.join('\r\n')}\r\n${M.outro}`;
      return `mailto:${EMAIL_TO}?subject=${encodeURIComponent(M.subject)}&body=${encodeURIComponent(body)}`;
    }

    async function send() {
      if (busy || !sendBtn) return;
      const btn = sendBtn;
      busy = true;
      btn.disabled = true;
      say(M.sending);
      let res = null;
      let data = {};
      try {
        res = await fetch(endpoint(form), { method: 'POST', body: payload(), headers: { Accept: 'application/json' }, credentials: 'omit', mode: 'cors' });
        data = await res.json().catch(() => ({}));
      } catch {
        res = null;
      }
      busy = false;
      if (btn.isConnected) btn.disabled = false;
      if (res && res.ok && data.ok) {
        wipe();
        if (data.status === 'already_received') return duplicate(form);
        location.assign('/' + M.thanks); // only after a real "received"
        return;
      }
      if (res && res.status === 400) {
        const names = Array.isArray(data.fields) ? data.fields : [];
        const bad = active().find((s) => stepKeys(s).some((n) => names.includes(n)));
        if (!bad) { say(M.fix, true); return; }
        editing = true;
        move(bad.id);
        (bad.rows || []).forEach(({ f, inp, err }) => { if (names.includes(f.n)) flag(inp, err, ferr(f, inp.value) || M.fix); });
        say(M.fix, true);
      } else if (res && res.status === 429) {
        fallback(form, say, M.rate, mailto());
      } else {
        fallback(form, say, M.down, mailto()); // network error, 5xx, 403 bad origin, anything unexpected
      }
    }

    back.addEventListener('click', goBack);
    render(false);
    form.insertBefore(root, host);
    form.classList.add('form--chat');
    form.addEventListener('submit', (e) => e.preventDefault()); // Enter never posts the hidden plain form
  }

  function setup(form) {
    form.noValidate = true; // our own messages, in the page's language
    // html.js is set by the snippet in <head>. The chat replaces the plain fields; if it cannot be built, the plain form below stays.
    if (document.documentElement.classList.contains('js')) {
      try { chat(form); return; } catch { form.classList.remove('form--chat'); const c = form.querySelector('.chat'); if (c) c.remove(); }
    }
    const msg =form.querySelector('.form__msg');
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
