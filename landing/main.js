// Mosaid landing page: small progressive enhancements. The page works without this file.
// No tracking, no cookies, no request to another site.
(() => {
  'use strict';
  const reduce = matchMedia('(prefers-reduced-motion: reduce)').matches;
  // Words this script writes itself, per page language (index.html = fr, ar.html = ar).
  const T = {
    fr: { open: 'Ouvrir le menu', close: 'Fermer le menu' },
    ar: { open: 'فتح القائمة', close: 'إغلاق القائمة' },
  }[document.documentElement.lang] || { open: 'Ouvrir le menu', close: 'Fermer le menu' };
  const $ = (s, r = document) => r.querySelector(s);
  const $$ = (s, r = document) => [...r.querySelectorAll(s)];

  // Layout test only: ?dir=rtl mirrors the page to check the Arabic direction.
  if (new URLSearchParams(location.search).get('dir') === 'rtl') document.documentElement.dir = 'rtl';

  // --- Sticky nav shadow
  const nav = $('#nav');
  // Hero scroll effects (values 0..1 read by styles.css): the text fades out by ~450 px, our texture
  // fades in behind the picture, the bottom strip fades out as the end of the hero comes into view.
  const hero = $('.hero'), root = document.documentElement.style;
  const clamp01 = (v) => Math.max(0, Math.min(1, v));
  let ticking = false;
  const paint = () => {
    ticking = false;
    const y = scrollY;
    nav.classList.toggle('is-stuck', y > 8);
    if (!hero || reduce) return;
    root.setProperty('--hero-text', clamp01(1 - (y - 40) / 410).toFixed(3));
    root.setProperty('--hero-tex', clamp01((y - 150) / 300).toFixed(3));
    const end = hero.offsetTop + hero.offsetHeight - y - innerHeight;
    root.setProperty('--strip', clamp01(end / 220).toFixed(3));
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
  document.addEventListener('keydown', (e) => { if (e.key === 'Escape') { const o = items.find((li) => li.classList.contains('is-open')); if (o) { close(); $('button', o).focus(); } closePanel(); } });
  document.addEventListener('click', (e) => { if (!e.target.closest('.nav__item')) close(); });

  // --- Phone menu
  const burger = $('.nav__burger'), panel = $('#mpanel');
  const setPanel = (on) => {
    panel.classList.toggle('is-open', on); nav.classList.toggle('menu-open', on);
    burger.setAttribute('aria-expanded', String(on)); burger.setAttribute('aria-label', on ? T.close : T.open);
    $('use', burger).setAttribute('href', on ? '#i-x' : '#i-menu');
    document.body.style.overflow = on ? 'hidden' : '';
  };
  function closePanel() { if (panel.classList.contains('is-open')) setPanel(false); }
  burger.addEventListener('click', () => setPanel(!panel.classList.contains('is-open')));
  panel.addEventListener('click', (e) => { if (e.target.closest('a')) closePanel(); });

  // --- Reveal on scroll
  const io = 'IntersectionObserver' in window && new IntersectionObserver((es) => es.forEach((e) => { if (e.isIntersecting) { e.target.classList.add('is-in'); io.unobserve(e.target); } }), { rootMargin: '0px 0px -8% 0px' });
  $$('.reveal').forEach((el) => (io ? io.observe(el) : el.classList.add('is-in')));

  // --- Drawn mosaics behind the trade cards
  $$('.mosaic').forEach((m, k) => { let h = ''; for (let i = 0; i < 48; i++) h += `<i style="${(i + k) % 9 === 0 ? 'border-radius:50% 50% 0 0;' : ''}"></i>`; m.innerHTML = h; });

  // --- Assistant tabs: auto-advance with a progress line, pause on hover or focus
  const tabsRoot = $('[data-tabs]');
  if (tabsRoot) {
    const tabs = $$('.tab', tabsRoot), scenes = $$('.scene');
    const MS = 6000; let cur = 0, timer, userPicked = false;
    tabsRoot.style.setProperty('--tab-ms', MS + 'ms');
    const show = (i, user) => {
      cur = (i + tabs.length) % tabs.length;
      tabs.forEach((t, k) => { t.classList.toggle('is-active', k === cur); $('.tab__btn', t).setAttribute('aria-expanded', String(k === cur)); const bar = $('.tab__bar', t); bar.style.animation = 'none'; void bar.offsetWidth; bar.style.animation = ''; });
      scenes.forEach((s, k) => s.classList.toggle('is-active', k === cur));
      if (user) stop(); else start();
    };
    const start = () => { clearTimeout(timer); if (!reduce && !userPicked) timer = setTimeout(() => show(cur + 1), MS); };
    const stop = () => { userPicked = true; clearTimeout(timer); tabsRoot.classList.add('is-paused'); };
    tabs.forEach((t, k) => $('.tab__btn', t).addEventListener('click', () => show(k, true)));
    if (reduce) tabsRoot.classList.add('is-paused');
    const vis = 'IntersectionObserver' in window && new IntersectionObserver(([e]) => { if (e.isIntersecting) start(); else clearTimeout(timer); });
    vis ? vis.observe(tabsRoot) : start();
  }

  // --- Ask Said: the questions drift only while on screen and while the tab is visible
  const ask = $('[data-asksaid]');
  if (ask) {
    let onScreen = true;
    const upd = () => ask.classList.toggle('is-paused', !onScreen || document.hidden);
    document.addEventListener('visibilitychange', upd);
    if ('IntersectionObserver' in window) new IntersectionObserver(([e]) => { onScreen = e.isIntersecting; upd(); }).observe(ask);
    upd();
  }

  // --- Rotating line under the trades (3 true statements, one every 3.5 s; still for reduced motion)
  $$('[data-rotate]').forEach((r) => {
    const items = $$('span', r); let i = 0;
    if (reduce || items.length < 2) return;
    setInterval(() => {
      if (document.hidden) return;
      const cur = items[i]; i = (i + 1) % items.length; const nxt = items[i];
      cur.classList.remove('is-on'); cur.classList.add('is-out');
      nxt.classList.remove('is-out'); nxt.classList.add('is-on');
      setTimeout(() => cur.classList.remove('is-out'), 320);
    }, 3500);
  });

  // --- Sliders with previous / next buttons
  $$('.arrows').forEach((a) => {
    const s = document.getElementById(a.dataset.for); if (!s) return;
    const [prev, next] = $$('button', a);
    const step = () => { const sl = $('.slide', s); return sl ? sl.getBoundingClientRect().width + 20 : s.clientWidth; };
    const rtl = () => getComputedStyle(s).direction === 'rtl' ? -1 : 1;
    const upd = () => { const x = Math.abs(s.scrollLeft); prev.disabled = x < 4; next.disabled = x + s.clientWidth >= s.scrollWidth - 4; };
    $$('button', a).forEach((b) => b.addEventListener('click', () => s.scrollBy({ left: +b.dataset.dir * step() * rtl(), behavior: reduce ? 'auto' : 'smooth' })));
    s.addEventListener('scroll', upd, { passive: true }); addEventListener('resize', upd);
    addEventListener('load', () => requestAnimationFrame(upd)); // measure after first paint, not during it
  });
  $$('[data-slide]').forEach((l) => l.addEventListener('click', () => { const s = $('#slider-metiers'); const sl = $$('.slide', s)[+l.dataset.slide]; if (sl) s.scrollTo({ left: s.scrollLeft + sl.getBoundingClientRect().left - s.getBoundingClientRect().left, behavior: 'auto' }); }));

  // --- Demo dialog (the form inside is handled by form.js)
  const dlg = $('#demo');
  if (dlg && typeof dlg.showModal === 'function') {
    $$('[data-demo]').forEach((l) => l.addEventListener('click', (e) => { e.preventDefault(); closePanel(); close(); dlg.showModal(); const f = $('input:not([tabindex="-1"])', dlg); if (f) f.focus(); }));
    $$('[data-close]', dlg).forEach((b) => b.addEventListener('click', () => dlg.close()));
    dlg.addEventListener('click', (e) => { if (e.target === dlg) dlg.close(); });
  }
})();
