// "Demander une démo" form (index.html, ar.html, demo.html, ar-demo.html, tarifs, topic pages):
// Pure client-side mailto: generator. NO backend, NO fetch/XHR, NO server submission, NO data stored.
// Without JavaScript, the HTML form uses action="mailto:contact@mosaid.ma" plus a direct mailto: link.
(() => {
  'use strict';
  const EMAIL_TO = 'contact@mosaid.ma';
  const lang = document.documentElement.lang === 'ar' ? 'ar' : 'fr';
  const M = {
    fr: {
      required: 'Champ obligatoire.',
      email: 'Adresse e-mail invalide.',
      entreprise: '2 caractères minimum.',
      long: 'Texte trop long.',
      fix: 'Merci de corriger les champs indiqués.',
      subjectPrefix: 'Demande de démo Mosaid',
      readyTitle: 'Votre e-mail est prêt à être envoyé.',
      readyText: 'Aucune donnée n’est enregistrée par ce site. Cliquez ci-dessous pour ouvrir votre messagerie, ou copiez le message pour l’envoyer à contact@mosaid.ma.',
      openMail: 'Ouvrir dans votre messagerie',
      copyBtn: 'Copier le message',
      copied: 'Message copié.',
      copyFail: 'Sélectionnez le texte ci-dessus pour le copier.',
      editBtn: 'Modifier la demande',
      toLabel: 'À',
      subjectLabel: 'Objet',
      labels: {
        prenom: 'Prénom',
        nom: 'Nom',
        email: 'E-mail professionnel',
        entreprise: 'Entreprise',
        taille: 'Taille de l’entreprise',
        module: 'Module principal',
        formule: 'Formule envisagée',
        role: 'Rôle',
        message: 'Message / besoins',
      },
      intro: 'Bonjour l’équipe Mosaid,\r\n\r\nJe souhaite demander une démo et ouvrir un essai gratuit de 30 jours.\r\n',
      outro: '\r\nMerci de me recontacter.',
    },
    ar: {
      required: 'هذا الحقل إلزامي.',
      email: 'البريد الإلكتروني غير صحيح.',
      entreprise: 'حرفان على الأقل.',
      long: 'النص طويل جداً.',
      fix: 'يرجى تصحيح الحقول المشار إليها.',
      subjectPrefix: 'طلب عرض تجريبي Mosaid',
      readyTitle: 'رسالة طلب العرض جاهزة للإرسال.',
      readyText: 'لا يحفظ هذا الموقع أي بيانات ولا يرسلها إلى أي خادم. اضغط أدناه لفتح تطبيق البريد، أو انسخ النص وأرسله إلى contact@mosaid.ma.',
      openMail: 'فتح في تطبيق البريد',
      copyBtn: 'نسخ الرسالة',
      copied: 'تم نسخ الرسالة.',
      copyFail: 'حدّد النص أعلاه لنسخه.',
      editBtn: 'تعديل الطلب',
      toLabel: 'إلى',
      subjectLabel: 'الموضوع',
      labels: {
        prenom: 'الاسم الشخصي',
        nom: 'الاسم العائلي',
        email: 'البريد الإلكتروني المهني',
        entreprise: 'اسم المقاولة',
        taille: 'حجم المقاولة',
        module: 'الوحدة المطلوبة',
        formule: 'الصيغة المقترحة',
        role: 'الدور في المقاولة',
        message: 'الاحتياجات أو الملاحظات',
      },
      intro: 'مرحباً فريق Mosaid،\r\n\r\nأرغب في طلب عرض تجريبي وفتح تجربة مجانية لمدة 30 يوماً.\r\n',
      outro: '\r\nشكراً لتواصلكم معي.',
    },
  }[lang];

  const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

  function check(el) {
    const v = el.value.trim();
    const max = +el.getAttribute('maxlength') || 0;
    if (el.required && v === '') return M.required;
    if (v === '') return '';
    if (el.name === 'email' && !EMAIL.test(v)) return M.email;
    if (el.name === 'entreprise' && v.length < 2) return M.entreprise;
    if (max && v.length > max) return M.long;
    return '';
  }

  const fieldsOf = (form) => [...form.querySelectorAll('input[name], select[name], textarea[name]')];

  function mark(el, msg) {
    const err = document.getElementById(el.getAttribute('aria-describedby') || '');
    if (err) err.textContent = msg;
    if (msg) el.setAttribute('aria-invalid', 'true');
    else el.removeAttribute('aria-invalid');
  }

  function displayValue(el) {
    if (el.tagName === 'SELECT') {
      const opt = el.options[el.selectedIndex];
      return el.value ? (opt ? opt.textContent.trim() : el.value) : '';
    }
    return el.value.trim();
  }

  function buildMailto(form) {
    const lines = [];
    const data = {};
    for (const el of fieldsOf(form)) {
      const val = displayValue(el);
      data[el.name] = val;
      if (val && M.labels[el.name]) {
        lines.push(`${M.labels[el.name]} : ${val}`);
      }
    }
    const company = data.entreprise ? ` — ${data.entreprise}` : '';
    const subject = `${M.subjectPrefix}${company}`;
    const body = `${M.intro}\r\n${lines.join('\r\n')}\r\n${M.outro}`;
    const url = `mailto:${EMAIL_TO}?subject=${encodeURIComponent(subject)}&body=${encodeURIComponent(body)}`;
    return { url, subject, body };
  }

  function openMailto(url) {
    const a = document.createElement('a');
    a.href = url;
    a.style.display = 'none';
    document.body.append(a);
    a.click();
    a.remove();
  }

  function showReady(form, mail) {
    const existing = form.querySelector('.mail-ready');
    if (existing) existing.remove();
    const fieldsWrap = form.querySelector('.form__fields');
    if (fieldsWrap) fieldsWrap.hidden = true;

    const box = document.createElement('div');
    box.className = 'mail-ready';
    box.tabIndex = -1;

    const h = document.createElement(form.closest('dialog') ? 'h3' : 'h2');
    h.className = 'mail-ready__h';
    h.textContent = M.readyTitle;

    const p = document.createElement('p');
    p.className = 'mail-ready__p';
    p.textContent = M.readyText;

    const pre = document.createElement('pre');
    pre.className = 'mail-preview';
    pre.textContent = `${M.toLabel} : ${EMAIL_TO}\n${M.subjectLabel} : ${mail.subject}\n\n${mail.body.replace(/\r\n/g, '\n')}`;

    const status = document.createElement('p');
    status.className = 'form__msg';
    status.setAttribute('role', 'status');
    status.setAttribute('aria-live', 'polite');

    const actions = document.createElement('div');
    actions.className = 'actions actions--wrap';

    const openLink = document.createElement('a');
    openLink.className = 'btn btn--primary btn--lg';
    openLink.href = mail.url;
    openLink.textContent = M.openMail;

    const copyBtn = document.createElement('button');
    copyBtn.type = 'button';
    copyBtn.className = 'btn btn--dark btn--lg';
    copyBtn.textContent = M.copyBtn;
    copyBtn.addEventListener('click', async () => {
      try {
        await navigator.clipboard.writeText(mail.body.replace(/\r\n/g, '\n'));
        status.textContent = M.copied;
        status.classList.remove('is-bad');
      } catch {
        status.textContent = M.copyFail;
        status.classList.add('is-bad');
      }
    });

    const editBtn = document.createElement('button');
    editBtn.type = 'button';
    editBtn.className = 'btn btn--ghost';
    editBtn.textContent = M.editBtn;
    editBtn.addEventListener('click', () => {
      box.remove();
      if (fieldsWrap) fieldsWrap.hidden = false;
      const first = fieldsOf(form)[0];
      if (first) first.focus();
    });

    actions.append(openLink, copyBtn, editBtn);
    box.append(h, p, pre, status, actions);
    form.append(box);
    box.focus();
  }

  function setup(form) {
    form.noValidate = true;
    const msg = form.querySelector('.form__msg');
    const say = (t, bad) => {
      if (msg) {
        msg.textContent = t;
        msg.classList.toggle('is-bad', !!bad);
      }
    };

    fieldsOf(form).forEach((el) => {
      el.addEventListener('blur', () => {
        if (el.value.trim() !== '' || el.hasAttribute('aria-invalid')) mark(el, check(el));
      });
      const recheck = () => {
        if (el.hasAttribute('aria-invalid') && check(el) === '') mark(el, '');
      };
      el.addEventListener('input', recheck);
      el.addEventListener('change', recheck);
    });

    form.addEventListener('submit', (e) => {
      e.preventDefault();
      const bad = fieldsOf(form).filter((el) => {
        const err = check(el);
        mark(el, err);
        return err !== '';
      });
      if (bad.length) {
        say(M.fix, true);
        bad[0].focus();
        return;
      }
      say('', false);
      const mail = buildMailto(form);
      form.dataset.mailtoUrl = mail.url;
      showReady(form, mail);
      openMailto(mail.url);
    });
  }

  document.querySelectorAll('form[data-demo-form]').forEach(setup);
})();
