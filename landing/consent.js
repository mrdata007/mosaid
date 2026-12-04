// Cookie notice + Google Tag Manager (container GTM-WV6VS445) for the public site (mosaid.ma).
// Rules (Ali, 2026-12-04):
//  - Nothing from Google is requested until the visitor clicks "Accepter". Before that, window.dataLayer
//    only collects our own events (main.js: cta_click); GTM reads that queue when it loads.
//  - The choice ("accepted" / "refused") is kept in localStorage only. No cookie of ours.
//  - The notice is a small bar at the bottom: the page stays fully usable, nothing is blocked.
//  - First-party file, no inline script: the CSP (deploy/caddy/Caddyfile) allows only the Google hosts GTM and
//    Google Ads conversion need. The "Gérer les cookies" button in the footer reopens the notice.
(() => {
  'use strict';
  const GTM_ID = 'GTM-WV6VS445';
  const KEY = 'mosaid_cookie_choice';
  const l = document.documentElement.lang;
  const lang = l === 'ar' || l === 'en' ? l : 'fr';
  const T = {
    fr: { text: 'Nous utilisons des cookies de mesure (Google) pour améliorer nos annonces.', yes: 'Accepter', no: 'Refuser', label: 'Cookies', manage: 'Gérer les cookies', more: 'En savoir plus' },
    ar: { text: 'نستعمل ملفات تعريف الارتباط الخاصة بالقياس (Google) لتحسين إعلاناتنا.', yes: 'قبول', no: 'رفض', label: 'ملفات تعريف الارتباط', manage: 'إدارة ملفات تعريف الارتباط', more: 'المزيد' },
    en: { text: 'We use measurement cookies (Google) to improve our ads.', yes: 'Accept', no: 'Decline', label: 'Cookies', manage: 'Manage cookies', more: 'Learn more' },
  }[lang];
  // legal.html is in the site root; the articles live in articles/.
  const LEGAL = (location.pathname.includes('/articles/') ? '../' : '') + 'legal.html#cookies';

  window.dataLayer = window.dataLayer || [];

  const read = () => { try { return localStorage.getItem(KEY); } catch { return null; } };
  const write = (v) => { try { localStorage.setItem(KEY, v); } catch { /* private mode: the choice lasts for this page only */ } };

  let loaded = false;
  const loadGtm = () => {
    if (loaded) return;
    loaded = true;
    window.dataLayer.push({ 'gtm.start': Date.now(), event: 'gtm.js' });
    const s = document.createElement('script');
    s.async = true;
    s.src = 'https://www.googletagmanager.com/gtm.js?id=' + GTM_ID;
    document.head.appendChild(s);
  };

  // Withdrawing consent after GTM ran: remove the Google measurement cookies we can reach, then reload
  // so that no Google script stays active on the page.
  const forget = () => {
    const parts = location.hostname.split('.');
    const domains = ['', location.hostname];
    for (let i = 0; i < parts.length - 1; i++) domains.push('.' + parts.slice(i).join('.'));
    document.cookie.split(';').map((c) => c.split('=')[0].trim()).filter((n) => /^(_ga|_gid|_gcl|_gac|FPLC)/.test(n)).forEach((n) => {
      domains.forEach((d) => { document.cookie = n + '=; expires=Thu, 01 Jan 1970 00:00:00 GMT; path=/' + (d ? '; domain=' + d : ''); });
    });
  };

  let bar = null;
  const close = () => { if (bar) { bar.remove(); bar = null; } };
  const choose = (v) => {
    const wasLoaded = loaded;
    write(v);
    close();
    if (v === 'accepted') loadGtm();
    else if (wasLoaded) { forget(); location.reload(); }
  };

  const show = (focus) => {
    if (bar) return;
    bar = document.createElement('div');
    bar.className = 'ck';
    bar.setAttribute('role', 'region');
    bar.setAttribute('aria-label', T.label);
    const p = document.createElement('p');
    p.className = 'ck__t';
    p.append(T.text + ' ');
    const a = document.createElement('a');
    a.href = LEGAL;
    a.textContent = T.more;
    p.append(a);
    const row = document.createElement('div');
    row.className = 'ck__b';
    const no = document.createElement('button');
    no.type = 'button';
    no.className = 'btn btn--ghost';
    no.textContent = T.no;
    no.addEventListener('click', () => choose('refused'));
    const yes = document.createElement('button');
    yes.type = 'button';
    yes.className = 'btn btn--dark';
    yes.textContent = T.yes;
    yes.addEventListener('click', () => choose('accepted'));
    row.append(no, yes);
    bar.append(p, row);
    document.body.appendChild(bar);
    if (focus) yes.focus();
  };

  const addManage = () => {
    const nav = document.querySelector('.foot__legal nav');
    // legal.html carries its own button (data-ck-open) in the Cookies section.
    document.querySelectorAll('[data-ck-open]').forEach((el) => el.addEventListener('click', () => show(true)));
    if (!nav || nav.querySelector('.ck__m')) return;
    const b = document.createElement('button');
    b.type = 'button';
    b.className = 'ck__m';
    b.textContent = T.manage;
    b.addEventListener('click', () => show(true));
    nav.appendChild(b);
  };

  const start = () => {
    addManage();
    const c = read();
    if (c === 'accepted') loadGtm();
    else if (c !== 'refused') show(false);
  };
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', start);
  else start();
})();
