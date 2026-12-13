/* Mosaid site: click-through demo. Loads story JSON on demand. No inline code, no external host. */
(function () {
  'use strict';
  var root = document.getElementById('demo-tour');
  if (!root) return;
  var ar = document.documentElement.lang === 'ar';
  var L = ar ? 'ar' : 'fr';
  var T = ar
    ? { next: 'التالي', again: 'أعد من البداية', step: 'الخطوة', of: 'من', err: 'تعذّر تحميل العرض. أعد المحاولة.', retry: 'إعادة المحاولة', end: 'هذه هي الفكرة. جرّبها على بياناتك.' }
    : { next: 'Suivant', again: 'Recommencer', step: 'Étape', of: 'sur', err: 'Impossible de charger la démo. Réessayez.', retry: 'Réessayer', end: 'Voilà le principe. Essayez-le avec vos données.' };

  var tabs = [].slice.call(root.querySelectorAll('.tour-tab'));
  var stage = root.querySelector('.tour-stage');
  var tabsBox = root.querySelector('.tour-tabs');
  var cache = {};
  var story = null, idx = 0, cur = 0, token = 0, lastPan = null, relayout = null;
  var mobile = window.matchMedia('(max-width: 760px)');
  window.addEventListener('resize', function () { if (relayout) relayout(); });

  function el(tag, cls, txt) {
    var e = document.createElement(tag);
    if (cls) e.className = cls;
    if (txt != null) e.textContent = txt;
    return e;
  }
  function pick(o) { return o && (o[L] || o.fr); }
  function imgPath(s) { return 'img/tour/' + pick(s.img).replace(/^.*\//, ''); }

  function load(n) {
    if (cache[n]) return Promise.resolve(cache[n]);
    return fetch('demo-tour/story-' + n + '.json', { credentials: 'omit' }).then(function (r) {
      if (!r.ok) throw new Error('http ' + r.status);
      return r.json();
    }).then(function (j) { cache[n] = j; return j; });
  }

  function select(n, focusTab) {
    cur = n;
    tabs.forEach(function (t, i) {
      var on = i === n - 1;
      t.setAttribute('aria-selected', on ? 'true' : 'false');
      t.tabIndex = on ? 0 : -1;
      if (on && focusTab) t.focus();
    });
    var my = ++token;
    stage.setAttribute('aria-busy', 'true');
    load(n).then(function (s) {
      if (my !== token) return;
      story = s; idx = 0; stage.removeAttribute('aria-busy');
      render(false);
    }).catch(function () {
      if (my !== token) return;
      stage.removeAttribute('aria-busy');
      stage.textContent = '';
      var box = el('div', 'tour-msg');
      box.appendChild(el('p', null, T.err));
      var b = el('button', 'btn btn--dark', T.retry);
      b.type = 'button';
      b.addEventListener('click', function () { select(cur, false); });
      box.appendChild(b);
      stage.appendChild(box);
    });
  }

  function cta() {
    // reuse the page's existing trial / WhatsApp buttons (same href, label, data-cta)
    var wrap = el('div', 'tour-end');
    wrap.appendChild(el('p', 'tour-end__t', T.end));
    var row = el('div', 'cta-row tour-end__row');
    ['trial', 'whatsapp'].forEach(function (k) {
      var src = document.querySelector('.hero__cta [data-cta="' + k + '"]') || document.querySelector('[data-cta="' + k + '"]');
      if (!src) return;
      var c = src.cloneNode(true);
      c.className = src.className + ' tour-cta';
      c.addEventListener('click', function (e) {
        if (window.dataLayer && window.dataLayer.push) window.dataLayer.push({ event: 'cta', cta: 'demo-tour-end', story: story.id, target: k });
        // main.js binds the "Parlez à notre équipe" dialog to the page's own [data-demo] links at load time,
        // so a clone has no handler: hand the click to the original (one cta_click, same dialog).
        if (src.hasAttribute('data-demo')) { e.preventDefault(); e.stopPropagation(); src.click(); }
      });
      row.appendChild(c);
    });
    wrap.appendChild(row);
    return wrap;
  }

  function dots(total, at) {
    var d = el('ol', 'tour-dots');
    d.setAttribute('aria-label', T.step + ' ' + Math.min(at + 1, total) + ' ' + T.of + ' ' + total);
    for (var i = 0; i < total; i++) d.appendChild(el('li', 'tour-dot' + (i < at ? ' is-done' : i === at ? ' is-on' : '')));
    return d;
  }

  function render(focus) {
    var steps = story.steps, total = steps.length;
    var done = idx >= total;
    var s = steps[Math.min(idx, total - 1)];
    stage.textContent = '';
    var phone = el('div', 'tour-phone' + (done ? ' is-done' : ''));
    var img = el('img', 'tour-img');
    img.src = imgPath(s);
    img.width = s.w; img.height = s.h;
    img.alt = pick(s.caption);
    img.decoding = 'async';
    img.draggable = false;
    var pan = el('div', 'tour-pan');
    pan.appendChild(img);
    phone.appendChild(pan);
    var hot = null;
    if (!done) {
      hot = el('button', 'tour-hot');
      hot.type = 'button';
      hot.setAttribute('aria-label', pick(s.caption));
      var h = (L === 'ar' && s.hotspot.ar) || s.hotspot;
      // CSSOM custom properties are allowed under a strict CSP (unlike a style attribute in markup)
      hot.style.setProperty('--x', h.x + '%'); hot.style.setProperty('--y', h.y + '%');
      hot.style.setProperty('--w', h.w + '%'); hot.style.setProperty('--h', h.h + '%');
      hot.appendChild(el('span', 'tour-ring'));
      hot.addEventListener('click', next);
      pan.appendChild(hot);
    }
    stage.appendChild(phone);
    // phone: the stage is a fixed-height window; slide the screenshot so the hotspot sits at ~40% of it
    function place() {
      var target = 0;
      if (mobile.matches && hot) {
        var vh = phone.clientHeight, ih = phone.clientWidth * s.h / s.w;
        var hs = (L === 'ar' && s.hotspot.ar) || s.hotspot;
        target = Math.max(vh - ih - 24,Math.min(0, vh * 0.4 - (hs.y + hs.h / 2) / 100 * ih));
      }
      pan.style.setProperty('--pan', Math.round(target) + 'px');
      return target;
    }
    if (lastPan !== null && mobile.matches) pan.style.setProperty('--pan', lastPan + 'px');
    pan.getBoundingClientRect();
    lastPan = place();
    relayout = place;

    var side = el('div', 'tour-side');
    side.appendChild(dots(total, done ? total : idx));
    var cap = el('p', 'tour-cap', done ? pick(story.title) : pick(s.caption));
    cap.setAttribute('aria-live', 'polite');
    side.appendChild(cap);
    var ctl = el('div', 'tour-ctl');
    if (!done) {
      var n = el('button', 'btn btn--primary tour-next', T.next);
      n.type = 'button'; n.addEventListener('click', next);
      ctl.appendChild(n);
    }
    if (idx > 0) {
      var r = el('button', 'btn tour-again', T.again);
      r.type = 'button';
      r.addEventListener('click', function () { idx = 0; render(true); });
      ctl.appendChild(r);
    }
    side.appendChild(ctl);
    if (done) side.appendChild(cta());
    stage.appendChild(side);
    if (focus) {
      var f = hot || stage.querySelector('.tour-cta') || stage.querySelector('.tour-again');
      if (f) f.focus({ preventScroll: true });
    }
    if (idx + 1 < total) { var p = new Image(); p.src = imgPath(steps[idx + 1]); }
  }

  function next() {
    if (!story || idx >= story.steps.length) return;
    idx++; render(true);
  }

  tabs.forEach(function (t, i) {
    t.addEventListener('click', function () {
      select(i + 1, false);
      // bring the chips + the demo window fully on screen (scroll-padding keeps it below the nav)
      if (mobile.matches) { lastPan = null; tabsBox.scrollIntoView({ block: 'start' }); }
      t.scrollIntoView({ inline: 'center', block: 'nearest' });
    });
    t.addEventListener('keydown', function (e) {
      var d = 0, k = e.key, n;
      if (k === 'ArrowRight') d = ar ? -1 : 1;
      else if (k === 'ArrowLeft') d = ar ? 1 : -1;
      else if (k !== 'Home' && k !== 'End') return;
      e.preventDefault();
      n = k === 'Home' ? 1 : k === 'End' ? tabs.length : ((i + d + tabs.length) % tabs.length) + 1;
      select(n, true);
    });
  });

  // arrows inside the stage: step forward / back
  stage.addEventListener('keydown', function (e) {
    if (!story) return;
    var fwd = ar ? 'ArrowLeft' : 'ArrowRight', back = ar ? 'ArrowRight' : 'ArrowLeft';
    if (e.key === fwd) { e.preventDefault(); next(); }
    else if (e.key === back && idx > 0) { e.preventDefault(); idx--; render(true); }
  });

  // load the first story only when the section is near the screen
  var started = false;
  function start() { if (started) return; started = true; select(1, false); }
  if ('IntersectionObserver' in window) {
    var io = new IntersectionObserver(function (en) {
      if (en.some(function (x) { return x.isIntersecting; })) { io.disconnect(); start(); }
    }, { rootMargin: '300px 0px' });
    io.observe(root);
  } else start();
})();
