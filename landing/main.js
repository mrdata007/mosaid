// Mosaid landing page: small progressive enhancements. The page works without this file.
// No tracking, no cookies, no request to another site.
(() => {
  'use strict';
  // Words this script writes itself, per page language (index.html = fr, ar.html = ar).
  const T = {
    fr: { open: 'Ouvrir le menu', close: 'Fermer le menu' },
    ar: { open: 'فتح القائمة', close: 'إغلاق القائمة' },
  }[document.documentElement.lang] || { open: 'Ouvrir le menu', close: 'Fermer le menu' };
  const $ = (s, r = document) => r.querySelector(s);
  const $$ = (s, r = document) => [...r.querySelectorAll(s)];

  // Video section: the big play button starts the video (with sound, never on its own); the native
  // controls stay for pause, seek and full screen. Without JS the native play button of the video is used.
  $$('.vid__frame').forEach((box) => {
    const v = $('video', box), b = $('.vid__play', box);
    if (!v || !b) return;
    b.addEventListener('click', () => { v.play().catch(() => { b.hidden = false; }); v.focus(); });
    v.addEventListener('play', () => { b.hidden = true; });
    v.addEventListener('ended', () => { b.hidden = false; });
  });

  // Conversion hook for later ad tracking: a click on a trial or WhatsApp button pushes one event to
  // window.dataLayer (created by consent.js). Google Tag Manager is loaded only after the visitor accepts the notice.
  document.addEventListener('click', (e) => {
    const a = e.target.closest && e.target.closest('[data-cta]');
    if (!a || !Array.isArray(window.dataLayer)) return;
    window.dataLayer.push({ event: 'cta_click', cta: a.dataset.cta, page: location.pathname, lang: document.documentElement.lang });
  });

  // Layout test only: ?dir=rtl mirrors the page to check the Arabic direction.
  if (new URLSearchParams(location.search).get('dir') === 'rtl') document.documentElement.dir = 'rtl';

  // --- Sticky nav shadow
  const nav = $('#nav');
  let ticking = false;
  const paint = () => {
    ticking = false;
    nav.classList.toggle('is-stuck', scrollY > 8);
  };
  const onScroll = () => { if (!ticking) { ticking = true; requestAnimationFrame(paint); } };
  addEventListener('scroll', onScroll, { passive: true }); addEventListener('resize', onScroll); paint();

  // --- Mega menus: hover on desktop, click and keyboard everywhere
  const items = $$('.nav__item').filter((li) => $('.mega', li));
  const close = (except) => items.forEach((li) => { if (li !== except) { li.classList.remove('is-open'); $('button', li).setAttribute('aria-expanded', 'false'); } });
  const open = (li) => { close(li); li.classList.add('is-open'); $('button', li).setAttribute('aria-expanded', 'true'); };
  const canHover = matchMedia('(hover: hover)').matches;
  items.forEach((li) => {
    const btn = $('button', li);
    let t;
    btn.addEventListener('click', () => (li.classList.contains('is-open') ? close() : open(li)));
    if (canHover) {
      li.addEventListener('mouseenter', () => { clearTimeout(t); open(li); });
      li.addEventListener('mouseleave', () => { t = setTimeout(() => { li.classList.remove('is-open'); btn.setAttribute('aria-expanded', 'false'); }, 120); });
    }
    li.addEventListener('focusout', (e) => { if (!li.contains(e.relatedTarget)) { li.classList.remove('is-open'); btn.setAttribute('aria-expanded', 'false'); } });
  });
  document.addEventListener('keydown', (e) => { if (e.key === 'Escape') { const o = items.find((li) => li.classList.contains('is-open')); if (o) { close(); $('button', o).focus(); } if (panel.classList.contains('is-open')) { closePanel(); burger.focus(); } } });
  document.addEventListener('click', (e) => { if (!e.target.closest('.nav__item')) close(); });

  // --- Phone menu
  const burger = $('.nav__burger'), panel = $('#mpanel');
  const setPanel = (on) => {
    panel.classList.toggle('is-open', on); nav.classList.toggle('menu-open', on);
    burger.setAttribute('aria-expanded', String(on)); burger.setAttribute('aria-label', on ? T.close : T.open);
    $('use', burger).setAttribute('href', on ? '#i-x' : '#i-menu');
    for (const content of $$('main, footer')) content.inert = on;
    document.body.style.overflow = on ? 'hidden' : '';
  };
  function closePanel() { if (panel.classList.contains('is-open')) setPanel(false); }
  addEventListener('resize', () => { if (!burger.offsetWidth) closePanel(); });
  burger.addEventListener('click', () => setPanel(!panel.classList.contains('is-open')));
  panel.addEventListener('click', (e) => { if (e.target.closest('a')) closePanel(); });

  // --- Demo dialog (the form inside is handled by form.js)
  const dlg = $('#demo');
  if (dlg && typeof dlg.showModal === 'function') {
    $$('[data-demo]').forEach((l) => l.addEventListener('click', (e) => { e.preventDefault(); closePanel(); close(); dlg.showModal(); const f = $('[data-chat-focus], input:not([tabindex="-1"])', dlg); if (f) f.focus(); }));
    $$('[data-close]', dlg).forEach((b) => b.addEventListener('click', () => dlg.close()));
    dlg.addEventListener('click', (e) => { if (e.target === dlg) dlg.close(); });
  }
})();
