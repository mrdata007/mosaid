// Short 3-step demo request intake for landing/demo.html (FR) and landing/ar-demo.html (AR) — UX-08.
// Posts to POST https://api.mosaid.ma/v1/public/demo-request (api/src/public/demo-request.ts) with fetch
// (simple CORS form-urlencoded, Accept: application/json, credentials: omit).
// Detailed qualification questions (VAT, current tool, installer, role) stay in the Brevo reply e-mail
// (#1 FR / #60 AR); every API-required field (entreprise, taille, ice, prenom, nom, email) plus ville and
// WhatsApp phone are collected honestly across 3 concise steps with zero synthetic defaults.
// Without JavaScript the plain HTML form in .form__fields posts natively (303 to demande-recue.html).
(() => {
  'use strict';
  const lang = document.documentElement.lang === 'ar' ? 'ar' : 'fr';
  const EMAIL_TO = 'contact@mosaid.ma';
  const WA = 'https://wa.me/212660904166?text=';
  const STORE = 'mosaid-demo-short-v1';

  const M = {
    fr: {
      required: 'Champ obligatoire.',
      choiceRequired: 'Veuillez choisir une option.',
      email: 'Adresse e-mail invalide.',
      ice: 'L’ICE compte exactement 15 chiffres.',
      telephone: 'Numéro invalide (ex. 06 12 34 56 78).',
      entreprise: '2 caractères minimum.',
      long: 'Texte trop long.',
      chars: 'Caractères non autorisés.',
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
      thanks: 'merci.html',
      opt: '(facultatif)',
      back: 'Retour',
      next: 'Continuer',
      send: 'Envoyer ma demande',
      aria: 'Demande de démo en 3 étapes',
      stepCount: (i, n) => `Étape ${i} sur ${n}`,
      labels: {
        entreprise: 'Nom de l’entreprise',
        taille: 'Taille de l’entreprise',
        metier: 'Activité',
        ville: 'Ville',
        ice: 'ICE de l’entreprise',
        prenom: 'Prénom',
        nom: 'Nom',
        telephone: 'Téléphone (WhatsApp)',
        email: 'E-mail professionnel',
      },
      steps: {
        company: {
          q: 'Parlez-nous de votre entreprise',
          entreprisePh: 'Ex. Atlas Travaux SARL',
          tailleLabel: 'Taille de l’entreprise',
          metierLabel: 'Activité',
        },
        location: {
          q: 'Ville et ICE de l’entreprise',
          villePh: 'Ex. Casablanca',
          iceLabel: 'ICE de l’entreprise',
          icePh: '000000000000000',
          iceHint: '15 chiffres, sans espace. Vous le trouvez sur vos factures et vos devis.',
        },
        contact: {
          q: 'Comment vous joindre ?',
          telPh: '06 12 34 56 78',
          telHint: 'Pour vous répondre rapidement sur WhatsApp ou par appel.',
          emailPh: 'prenom@entreprise.ma',
          emailHint: 'Pour recevoir la confirmation et préparer votre essai de 30 jours.',
        },
      },
      sizes: {
        '1-10': '1 à 10',
        '11-50': '11 à 50',
        '51-200': '51 à 200',
        '200+': 'Plus de 200',
      },
      trades: {
        negoce: 'Négoce',
        btp: 'BTP',
        atelier: 'Atelier / fabrication',
        services: 'Services',
        autre: 'Autre',
      },
    },
    ar: {
      required: 'هذا الحقل إلزامي.',
      choiceRequired: 'يرجى اختيار أحد الخيارات.',
      email: 'البريد الإلكتروني غير صحيح.',
      ice: 'يتكوّن ICE من 15 رقماً بالضبط.',
      telephone: 'رقم غير صحيح (مثال: 06 12 34 56 78).',
      entreprise: 'حرفان على الأقل.',
      long: 'النص طويل جداً.',
      chars: 'أحرف غير مسموح بها.',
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
      thanks: 'ar-merci.html',
      opt: '(اختياري)',
      back: 'رجوع',
      next: 'متابعة',
      send: 'إرسال الطلب',
      aria: 'طلب عرض تجريبي في 3 خطوات',
      stepCount: (i, n) => `الخطوة ${i} من ${n}`,
      labels: {
        entreprise: 'اسم المقاولة',
        taille: 'حجم المقاولة',
        metier: 'النشاط',
        ville: 'المدينة',
        ice: 'رقم ICE المقاولة',
        prenom: 'الاسم الشخصي',
        nom: 'الاسم العائلي',
        telephone: 'الهاتف (واتساب)',
        email: 'البريد الإلكتروني المهني',
      },
      steps: {
        company: {
          q: 'أخبرنا عن مقاولتك',
          entreprisePh: 'مثال: شركة الأطلس للأشغال',
          tailleLabel: 'حجم المقاولة',
          metierLabel: 'النشاط',
        },
        location: {
          q: 'المدينة ورقم ICE المقاولة',
          villePh: 'مثال: الدار البيضاء',
          iceLabel: 'رقم ICE المقاولة',
          icePh: '000000000000000',
          iceHint: '15 رقماً دون فراغات. تجده في فواتيرك وعروض الأسعار.',
        },
        contact: {
          q: 'كيف نتواصل معك؟',
          telPh: '06 12 34 56 78',
          telHint: 'لنردّ عليك بسرعة عبر واتساب أو بالهاتف.',
          emailPh: 'name@entreprise.ma',
          emailHint: 'لتصلك رسالة التأكيد وتهيئة تجربتك المجانية لمدة 30 يوماً.',
        },
      },
      sizes: {
        '1-10': 'من 1 إلى 10',
        '11-50': 'من 11 إلى 50',
        '51-200': 'من 51 إلى 200',
        '200+': 'أكثر من 200',
      },
      trades: {
        negoce: 'التجارة والتوزيع',
        btp: 'البناء والأشغال العمومية',
        atelier: 'الورشة والتصنيع',
        services: 'الخدمات',
        autre: 'نشاط آخر',
      },
    },
  }[lang];

  const SIZES = ['1-10', '11-50', '51-200', '200+'];
  const TRADES = ['negoce', 'btp', 'atelier', 'services', 'autre'];
  const KEYS = new Set(['entreprise', 'taille', 'metier', 'ville', 'ice', 'prenom', 'nom', 'telephone', 'email']);
  const EMAIL_API = /^(?:[A-Za-z0-9_'+\-]+\.)*[A-Za-z0-9_'+\-]*[A-Za-z0-9_+-]@(?:[A-Za-z0-9][A-Za-z0-9\-]*\.)+[A-Za-z]{2,}$/;

  /** Arabic-Indic (٠-٩) and Persian (۰-۹) digits -> 0-9; matches API normalizeDigits. */
  const digits = (s) => s.replace(/[٠-٩۰-۹]/g, (d) => String(d.charCodeAt(0) & 0xf));
  const normIce = (s) => digits(s).replace(/\s+/g, '');
  function normPhone(raw) {
    const s = digits(raw.trim()).replace(/[\s.()-]/g, '');
    const e = /^0[5-7][0-9]{8}$/.test(s) ? `+212${s.slice(1)}` : /^00[1-9][0-9]{7,14}$/.test(s) ? `+${s.slice(2)}` : s;
    return /^\+[1-9][0-9]{7,14}$/.test(e) ? e : '';
  }

  // Local test only: ?api=http://127.0.0.1:PORT on loopback points the form at a local API/mock.
  function endpoint(form) {
    const api = new URLSearchParams(location.search).get('api');
    const loop = /^(127\.0\.0\.1|localhost|\[::1\])$/.test(location.hostname);
    if (loop && api && /^http:\/\/(127\.0\.0\.1|localhost):\d+$/.test(api)) return api + new URL(form.action).pathname;
    return form.action;
  }

  const el = (tag, cls, text) => {
    const e = document.createElement(tag);
    if (cls) e.className = cls;
    if (text) e.textContent = text;
    return e;
  };

  function makeLabel(text, required, isIce) {
    const span = el('span', 'fld__l');
    if (lang === 'ar' && isIce) {
      span.append('رقم ');
      const b = el('bdi', '', 'ICE');
      b.dir = 'ltr';
      span.append(b, ' المقاولة ');
    } else {
      span.append(text + ' ');
    }
    if (required) {
      const star = el('span', 'star', '*');
      star.setAttribute('aria-hidden', 'true');
      span.append(star);
    } else {
      span.append(el('small', 'chat__opt', M.opt));
    }
    return span;
  }

  function link(cls, href, text, blank) {
    const a = document.createElement('a');
    a.className = cls;
    a.href = href;
    a.textContent = text;
    if (blank) { a.target = '_blank'; a.rel = 'noopener'; }
    return a;
  }

  function duplicate(form) {
    const keep = form.querySelector('.x');
    form.innerHTML = '';
    if (keep) form.append(keep);
    const box = el('div', 'done');
    box.tabIndex = -1;
    const h = el(form.closest('dialog') ? 'h2' : 'h1', '', M.dupTitle);
    const p = el('p', '', M.dup);
    box.append(h, p);
    form.append(box);
    box.focus();
  }

  function showFallback(form, say, text, mail) {
    say(text, true);
    let box = form.querySelector('.form__fallback');
    if (!box) {
      box = el('div', 'actions actions--wrap form__fallback');
      const after = form.querySelector('.chat__msg') || form.querySelector('.form__msg');
      (after && after.parentNode ? after.parentNode : form).insertBefore(box, after ? after.nextSibling : null);
    }
    box.textContent = '';
    box.append(
      link('btn btn--ghost', mail, M.mail, false),
      link('btn btn--wa', WA + encodeURIComponent(M.waText), M.wa, true),
    );
  }

  // 3 concise steps:
  // 1. Company name (required) + Team size (required, 4 chips) + Activity (optional pills)
  // 2. City (required) + ICE (required, 15 digits)
  // 3. First name + Last name (required) + Phone/WhatsApp (required) + Email (required)
  const STEP_IDS = ['company', 'location', 'contact'];
  const STEP_FIELDS = {
    company: ['entreprise', 'taille', 'metier'],
    location: ['ville', 'ice'],
    contact: ['prenom', 'nom', 'telephone', 'email'],
  };

  function validateField(name, raw) {
    const v = (raw || '').trim();
    if (name === 'taille') return SIZES.includes(v) ? '' : M.choiceRequired;
    const required = name === 'entreprise' || name === 'ville' || name === 'ice' || name === 'prenom' || name === 'nom' || name === 'telephone' || name === 'email';
    if (required && v === '') return M.required;
    if (v === '') return '';
    if (/[\u0000-\u001f\u007f]/.test(v)) return M.chars;
    const maxMap = { entreprise: 160, ville: 80, ice: 30, prenom: 80, nom: 80, telephone: 40, email: 254 };
    if (maxMap[name] && v.length > maxMap[name]) return M.long;
    if (name === 'entreprise' && v.length < 2) return M.entreprise;
    if (name === 'ice' && !/^[0-9]{15}$/.test(normIce(v))) return M.ice;
    if (name === 'telephone' && !normPhone(v)) return M.telephone;
    if (name === 'email' && !EMAIL_API.test(v)) return M.email;
    return '';
  }

  function wizard(form) {
    const host = form.querySelector('.form__fields');
    if (!host) throw new Error('no fields');

    const A = Object.create(null);
    let stepIdx = 0;
    let busy = false;
    let submitBtn = null;
    let currentRows = [];
    let tailleCheck = null;

    // Restore tab-only draft from sessionStorage (cleared on successful send).
    try {
      const saved = JSON.parse(sessionStorage.getItem(STORE) || 'null');
      if (saved && typeof saved.a === 'object' && saved.a) {
        for (const [k, v] of Object.entries(saved.a)) {
          if (KEYS.has(k) && typeof v === 'string') {
            if (k === 'taille' && v !== '' && !SIZES.includes(v)) continue;
            if (k === 'metier' && v !== '' && !TRADES.includes(v)) continue;
            A[k] = v.slice(0, 300);
          }
        }
        if (Number.isInteger(saved.i) && saved.i >= 0 && saved.i < STEP_IDS.length) stepIdx = saved.i;
      }
    } catch { /* storage blocked: continue without persistence */ }

    const save = () => {
      try { sessionStorage.setItem(STORE, JSON.stringify({ a: { ...A }, i: stepIdx })); } catch { /* ignore */ }
    };
    const wipe = () => {
      try { sessionStorage.removeItem(STORE); } catch { /* ignore */ }
    };

    const root = el('div', 'chat');
    root.setAttribute('role', 'group');
    root.setAttribute('aria-label', M.aria);

    const bar = el('div', 'chat__bar');
    const back = el('button', 'chat__back', M.back);
    back.type = 'button';
    const prog = el('progress', 'chat__prog');
    prog.max = STEP_IDS.length;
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

    function flag(inp, errEl, message) {
      errEl.textContent = message;
      if (message) inp.setAttribute('aria-invalid', 'true');
      else inp.removeAttribute('aria-invalid');
    }

    function addInput(parent, cfg) {
      const wrap = el('label', 'fld');
      wrap.htmlFor = `cf-${cfg.name}`;
      wrap.append(makeLabel(cfg.label, cfg.required, cfg.name === 'ice'));

      const inp = el('input');
      inp.id = `cf-${cfg.name}`;
      inp.name = cfg.name;
      inp.type = cfg.type || 'text';
      if (cfg.im) inp.inputMode = cfg.im;
      inp.autocomplete = cfg.ac || 'off';
      if (cfg.max) inp.maxLength = cfg.max;
      if (cfg.dir) inp.dir = cfg.dir;
      if (cfg.ph) inp.placeholder = cfg.ph;
      if (cfg.required) inp.setAttribute('aria-required', 'true');
      inp.value = A[cfg.name] || '';

      const err = el('span', 'err');
      err.id = `chat-err-${cfg.name}`;
      err.setAttribute('role', 'alert');

      const desc = [];
      let hint = null;
      if (cfg.hint) {
        hint = el('span', 'chat__hint', cfg.hint);
        hint.id = `chat-hint-${cfg.name}`;
        desc.push(hint.id);
      }
      desc.push(err.id);
      inp.setAttribute('aria-describedby', desc.join(' '));

      inp.addEventListener('input', () => {
        A[cfg.name] = inp.value;
        save();
        if (inp.hasAttribute('aria-invalid') && validateField(cfg.name, inp.value) === '') flag(inp, err, '');
      });
      inp.addEventListener('keydown', (e) => {
        if (e.key === 'Enter' && !e.isComposing) {
          e.preventDefault();
          handleNext();
        }
      });

      wrap.append(inp);
      if (hint) wrap.append(hint);
      wrap.append(err);
      parent.append(wrap);
      const row = { name: cfg.name, inp, err };
      currentRows.push(row);
      return row;
    }

    function renderLog() {
      log.textContent = '';
      if (stepIdx >= 1 && (A.entreprise || '').trim()) {
        const parts = [A.entreprise.trim()];
        if (A.taille && M.sizes[A.taille]) parts.push(M.sizes[A.taille]);
        if (A.metier && M.trades[A.metier]) parts.push(M.trades[A.metier]);
        log.append(el('p', 'chat__b chat__b--a', parts.join(' · ')));
      }
      if (stepIdx >= 2 && (A.ville || '').trim()) {
        const cleanIce = normIce(A.ice || '');
        const p = el('p', 'chat__b chat__b--a');
        if (cleanIce) {
          const b = el('bdi', '', `ICE ${cleanIce}`);
          b.dir = 'ltr';
          p.append(`${A.ville.trim()} · `, b);
        } else {
          p.textContent = A.ville.trim();
        }
        log.append(p);
      }
    }

    function render(focusIt) {
      const stepId = STEP_IDS[stepIdx];
      const num = stepIdx + 1;
      prog.value = num;
      prog.setAttribute('aria-label', M.stepCount(num, STEP_IDS.length));
      count.textContent = `${num} / ${STEP_IDS.length}`;
      back.hidden = stepIdx === 0;

      renderLog();
      box.textContent = '';
      say('');
      const oldFb = root.querySelector('.form__fallback');
      if (oldFb) oldFb.remove();

      currentRows = [];
      tailleCheck = null;
      submitBtn = null;

      const q = el('p', 'chat__q');
      q.id = 'chat-q';
      if (lang === 'ar' && stepId === 'location') {
        const b = el('bdi', '', 'ICE');
        b.dir = 'ltr';
        q.append('المدينة ورقم ', b, ' المقاولة');
      } else {
        q.textContent = M.steps[stepId].q;
      }
      box.append(q);

      const fields = el('div', 'chat__fields');
      fields.setAttribute('role', 'group');
      fields.setAttribute('aria-labelledby', 'chat-q');
      box.append(fields);

      if (stepId === 'company') {
        addInput(fields, {
          name: 'entreprise',
          label: M.labels.entreprise,
          required: true,
          max: 160,
          ac: 'organization',
          ph: M.steps.company.entreprisePh,
        });

        // Required team size selector (4 chips, 1 tap)
        const sizeWrap = el('div', 'chat__sub');
        const sizeLabel = el('p', 'chat__sublabel');
        sizeLabel.id = 'chat-taille-l';
        const sizeStar = el('span', 'star', '*');
        sizeStar.setAttribute('aria-hidden', 'true');
        sizeLabel.append(M.steps.company.tailleLabel + ' ', sizeStar);
        const sizeGrp = el('div', 'chat__choices');
        sizeGrp.id = 'cf-taille';
        sizeGrp.setAttribute('role', 'group');
        sizeGrp.setAttribute('aria-labelledby', 'chat-taille-l');
        sizeGrp.setAttribute('aria-required', 'true');
        const sizeErr = el('span', 'err');
        sizeErr.id = 'chat-err-taille';
        sizeErr.setAttribute('role', 'alert');
        sizeGrp.setAttribute('aria-describedby', sizeErr.id);

        const sizeBtns = SIZES.map((sz) => {
          const chip = el('button', 'chat__chip', M.sizes[sz]);
          chip.type = 'button';
          chip.dataset.size = sz;
          chip.setAttribute('aria-pressed', A.taille === sz ? 'true' : 'false');
          chip.addEventListener('click', () => {
            A.taille = sz;
            save();
            sizeBtns.forEach((b, idx) => b.setAttribute('aria-pressed', A.taille === SIZES[idx] ? 'true' : 'false'));
            if (sizeGrp.hasAttribute('aria-invalid')) flag(sizeGrp, sizeErr, '');
          });
          sizeGrp.append(chip);
          return chip;
        });
        sizeWrap.append(sizeLabel, sizeGrp, sizeErr);
        fields.append(sizeWrap);
        tailleCheck = { grp: sizeGrp, err: sizeErr, firstBtn: sizeBtns[0] };

        // Optional activity pills
        const sub = el('div', 'chat__sub');
        const subLabel = el('p', 'chat__sublabel');
        subLabel.id = 'chat-metier-l';
        subLabel.append(M.steps.company.metierLabel + ' ', el('small', 'chat__opt', M.opt));
        const grp = el('div', 'chat__choices');
        grp.setAttribute('role', 'group');
        grp.setAttribute('aria-labelledby', 'chat-metier-l');
        TRADES.forEach((t) => {
          const chip = el('button', 'chat__chip', M.trades[t]);
          chip.type = 'button';
          chip.dataset.trade = t;
          chip.setAttribute('aria-pressed', A.metier === t ? 'true' : 'false');
          chip.addEventListener('click', () => {
            A.metier = A.metier === t ? '' : t;
            save();
            grp.querySelectorAll('.chat__chip').forEach((b, idx) => {
              b.setAttribute('aria-pressed', A.metier === TRADES[idx] ? 'true' : 'false');
            });
          });
          grp.append(chip);
        });
        sub.append(subLabel, grp);
        fields.append(sub);

        const nextBtn = el('button', 'btn btn--primary btn--lg chat__next', M.next);
        nextBtn.type = 'button';
        nextBtn.addEventListener('click', handleNext);
        box.append(nextBtn);
      } else if (stepId === 'location') {
        addInput(fields, {
          name: 'ville',
          label: M.labels.ville,
          required: true,
          max: 80,
          ac: 'address-level2',
          ph: M.steps.location.villePh,
        });
        addInput(fields, {
          name: 'ice',
          label: M.labels.ice,
          required: true,
          max: 30,
          im: 'numeric',
          dir: 'ltr',
          ac: 'off',
          ph: M.steps.location.icePh,
          hint: M.steps.location.iceHint,
        });

        const nextBtn = el('button', 'btn btn--primary btn--lg chat__next', M.next);
        nextBtn.type = 'button';
        nextBtn.addEventListener('click', handleNext);
        box.append(nextBtn);
      } else {
        const two = el('div', 'chat__two');
        fields.append(two);
        addInput(two, {
          name: 'prenom',
          label: M.labels.prenom,
          required: true,
          max: 80,
          ac: 'given-name',
        });
        addInput(two, {
          name: 'nom',
          label: M.labels.nom,
          required: true,
          max: 80,
          ac: 'family-name',
        });
        addInput(fields, {
          name: 'telephone',
          label: M.labels.telephone,
          required: true,
          type: 'tel',
          im: 'tel',
          dir: 'ltr',
          max: 40,
          ac: 'tel',
          ph: M.steps.contact.telPh,
          hint: M.steps.contact.telHint,
        });
        addInput(fields, {
          name: 'email',
          label: M.labels.email,
          required: true,
          type: 'email',
          dir: 'ltr',
          max: 254,
          ac: 'email',
          ph: M.steps.contact.emailPh,
          hint: M.steps.contact.emailHint,
        });

        submitBtn = el('button', 'btn btn--primary btn--lg chat__send', M.send);
        submitBtn.type = 'button';
        submitBtn.addEventListener('click', handleNext);
        box.append(submitBtn);
      }

      if (focusIt && currentRows[0]) currentRows[0].inp.focus();
    }

    function validateCurrentStep() {
      let firstBadFocus = null;
      currentRows.forEach(({ name, inp, err }) => {
        const m = validateField(name, inp.value);
        flag(inp, err, m);
        A[name] = inp.value.trim();
        if (m && !firstBadFocus) firstBadFocus = inp;
      });
      if (tailleCheck) {
        const m = validateField('taille', A.taille || '');
        flag(tailleCheck.grp, tailleCheck.err, m);
        if (m && !firstBadFocus) firstBadFocus = tailleCheck.firstBtn;
      }
      save();
      if (firstBadFocus) {
        firstBadFocus.focus();
        return false;
      }
      return true;
    }

    function handleNext() {
      if (!validateCurrentStep()) return;
      if (stepIdx < STEP_IDS.length - 1) {
        stepIdx += 1;
        save();
        render(true);
      } else {
        void send();
      }
    }

    function buildPayload() {
      const b = new URLSearchParams();
      b.set('prenom', (A.prenom || '').trim());
      b.set('nom', (A.nom || '').trim());
      b.set('email', (A.email || '').trim().toLowerCase());
      b.set('taille', A.taille);
      b.set('entreprise', (A.entreprise || '').trim());
      b.set('ice', normIce(A.ice || ''));
      b.set('telephone', normPhone(A.telephone || ''));
      b.set('ville', (A.ville || '').trim());
      if (A.metier && TRADES.includes(A.metier)) b.set('metier', A.metier);
      b.set('langue', lang);
      b.set('source', `page: ${location.pathname} | form: short-3step`.slice(0, 200));
      b.set('site_web', (form.querySelector('input[name="site_web"]') || { value: '' }).value);
      b.set('js', '1');
      return b;
    }

    function buildMailto() {
      const rows = [
        ['entreprise', (A.entreprise || '').trim()],
        ['taille', A.taille && M.sizes[A.taille] ? M.sizes[A.taille] : ''],
        ['metier', A.metier && M.trades[A.metier] ? M.trades[A.metier] : ''],
        ['ville', (A.ville || '').trim()],
        ['ice', normIce(A.ice || '')],
        ['prenom', (A.prenom || '').trim()],
        ['nom', (A.nom || '').trim()],
        ['telephone', normPhone(A.telephone || '') || (A.telephone || '').trim()],
        ['email', (A.email || '').trim()],
      ].filter(([, v]) => v);
      const lines = rows.map(([k, v]) => `${M.labels[k]} : ${v}`);
      const body = `${M.intro}\r\n${lines.join('\r\n')}\r\n${M.outro}`;
      return `mailto:${EMAIL_TO}?subject=${encodeURIComponent(M.subject)}&body=${encodeURIComponent(body)}`;
    }

    async function send() {
      if (busy || !submitBtn) return;
      const btn = submitBtn;
      busy = true;
      btn.disabled = true;
      say(M.sending);
      let res = null;
      let data = {};
      try {
        res = await fetch(endpoint(form), {
          method: 'POST',
          body: buildPayload(),
          headers: { Accept: 'application/json' },
          credentials: 'omit',
          mode: 'cors',
        });
        data = await res.json().catch(() => ({}));
      } catch {
        res = null;
      }
      busy = false;
      if (btn.isConnected) btn.disabled = false;

      if (res && res.ok && data.ok) {
        wipe();
        if (data.status === 'already_received') return duplicate(form);
        location.assign('/' + M.thanks);
        return;
      }
      if (res && res.status === 400) {
        const names = Array.isArray(data.fields) ? data.fields : [];
        const targetIdx = STEP_IDS.findIndex((id) => STEP_FIELDS[id].some((f) => names.includes(f)));
        if (targetIdx === -1) {
          say(M.fix, true);
          return;
        }
        stepIdx = targetIdx;
        save();
        render(true);
        currentRows.forEach(({ name, inp, err }) => {
          if (names.includes(name)) flag(inp, err, validateField(name, inp.value) || M.fix);
        });
        if (tailleCheck && names.includes('taille')) {
          flag(tailleCheck.grp, tailleCheck.err, validateField('taille', A.taille || '') || M.fix);
        }
        say(M.fix, true);
      } else if (res && res.status === 429) {
        showFallback(form, say, M.rate, buildMailto());
      } else {
        showFallback(form, say, M.down, buildMailto());
      }
    }

    back.addEventListener('click', () => {
      if (stepIdx > 0) {
        stepIdx -= 1;
        save();
        render(true);
      }
    });

    render(false);
    form.insertBefore(root, host);
    form.classList.add('form--chat');
    form.addEventListener('submit', (e) => e.preventDefault());
  }

  function setup(form) {
    form.noValidate = true;
    if (document.documentElement.classList.contains('js')) {
      try {
        wizard(form);
        return;
      } catch {
        form.noValidate = false;
        form.classList.remove('form--chat');
        const c = form.querySelector('.chat');
        if (c) c.remove();
      }
    } else {
      form.noValidate = false;
    }
  }

  document.querySelectorAll('form[data-demo-form]').forEach(setup);
})();
