// Cookie notice + Google Tag Manager (container GTM-WV6VS445) + OpenAI Ads pixel for the public site (mosaid.ma).
// Rules (Ali, 2026-12-04):
//  - Nothing from Google or OpenAI is requested until the visitor clicks "Accepter". Before that, window.dataLayer
//    only collects our own events (main.js: cta_click); GTM reads that queue when it loads.
//  - The choice ("accepted" / "refused") is kept in localStorage only. No cookie of ours.
//  - The notice is a small bar at the bottom: the page stays fully usable, nothing is blocked.
//  - First-party file, no inline script: the CSP (deploy/caddy/Caddyfile) allows only the Google hosts GTM and
//    Google Ads conversion need. The "Gérer les cookies" button in the footer reopens the notice.
(() => {
  'use strict';
  const GTM_ID = 'GTM-WV6VS445';
  const OAIQ_ID = '1fk7i51um6c97PsaN4HiVF';
  const OAIQ_DEBUG = false; // flip to true to see the OpenAI pixel's console output while testing
  const OAIQ_SRC = 'https://bzrcdn.openai.com/sdk/oaiq.min.js';
  const KEY = 'mosaid_cookie_choice';
  const l = document.documentElement.lang;
  const lang = l === 'ar' || l === 'en' ? l : 'fr';
  const T = {
    fr: { text: 'Nous utilisons des cookies de mesure pour améliorer nos publicités.', yes: 'Accepter', no: 'Refuser', label: 'Cookies', manage: 'Gérer les cookies', more: 'En savoir plus' },
    ar: { text: 'نستعمل ملفات تعريف الارتباط الخاصة بالقياس لتحسين إعلاناتنا.', yes: 'قبول', no: 'رفض', label: 'ملفات تعريف الارتباط', manage: 'إدارة ملفات تعريف الارتباط', more: 'المزيد' },
    en: { text: 'We use measurement cookies to improve our ads.', yes: 'Accept', no: 'Decline', label: 'Cookies', manage: 'Manage cookies', more: 'Learn more' },
  }[lang];
  // legal.html sits next to this file, whatever the folder of the page (articles/, outils/, modeles/...).
  const SELF = document.currentScript && document.currentScript.src;
  const LEGAL = SELF ? new URL('legal.html#cookies', SELF).pathname + '#cookies' : '/legal.html#cookies';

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

  // OpenAI Ads pixel: same rule as GTM, loaded only after "Accepter" (or on later visits when the choice is
  // "accepted"). The oaiq queue is created here, so events asked for before the SDK arrives are replayed by it.
  let oaiqLoaded = false;
  const loadOaiq = () => {
    if (oaiqLoaded) return;
    oaiqLoaded = true;
    const q = (window.oaiq = window.oaiq || function () { q.q.push(arguments); });
    q.q = q.q || [];
    const s = document.createElement('script');
    s.async = true;
    s.src = OAIQ_SRC;
    document.head.appendChild(s);
    window.oaiq('init', { pixelId: OAIQ_ID, debug: OAIQ_DEBUG });
    window.oaiq('consent', true); // the visitor accepted our notice
  };

  // "demo" conversion: once per browser tab, only on the pages a successful demo request lands on
  // (form.js sends the visitor there after the API said "received"; demande-recue.html is the no-JavaScript
  // landing). No personal data in the event. Skipped entirely unless the visitor accepted the notice.
  const DEMO_DONE = /\/(merci|ar-merci|demande-recue)\.html$/.test(location.pathname);
  const sendDemo = () => {
    if (!DEMO_DONE || !oaiqLoaded) return;
    try { if (sessionStorage.getItem('mosaid_demo_sent')) return; sessionStorage.setItem('mosaid_demo_sent', '1'); } catch { /* no storage: still send once per page load */ }
    window.oaiq('measure', 'custom', { type: 'custom' }, { custom_event_name: 'demo' });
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
    // OpenAI pixel: its click-id / consent cookies (oppref, __oppref, __obref, __oaiq_consent) and its localStorage keys.
    document.cookie.split(';').map((c) => c.split('=')[0].trim()).filter((n) => /^(oppref|__oppref|__obref|_?_?oaiq)/.test(n)).forEach((n) => {
      domains.forEach((d) => { ['', '; Secure'].forEach((sec) => { document.cookie = n + '=; expires=Thu, 01 Jan 1970 00:00:00 GMT; path=/' + (d ? '; domain=' + d : '') + sec; }); });
    });
    try {
      Object.keys(localStorage).filter((k) => /^(oppref|__oppref|__obref|_?_?oaiq)/.test(k)).forEach((k) => localStorage.removeItem(k));
      sessionStorage.removeItem('mosaid_demo_sent');
    } catch { /* storage unavailable: nothing to clean */ }
  };

  let bar = null;
  const close = () => { if (bar) { bar.remove(); bar = null; } };
  const choose = (v) => {
    const wasLoaded = loaded || oaiqLoaded;
    write(v);
    close();
    if (v === 'accepted') { loadGtm(); loadOaiq(); sendDemo(); }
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
    if (c === 'accepted') { loadGtm(); loadOaiq(); sendDemo(); }
    else if (c !== 'refused') show(false);
  };
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', start);
  else start();
})();
