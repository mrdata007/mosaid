// One finite sequence. HTML already contains all four states and working links.
(() => {
  const demo = document.querySelector('.mf-demo');
  if (!demo || !window.IntersectionObserver || !Element.prototype.animate) return;
  const strip = demo.querySelector('.mf-tabs');
  const tabs = [...strip.querySelectorAll('a')];
  const panels = [...demo.querySelectorAll('.mf-scene')];
  const toggle = demo.querySelector('.mf-toggle');
  const motion = matchMedia('(prefers-reduced-motion: reduce)');
  const rtl = document.documentElement.dir === 'rtl';
  const progress = demo.querySelector('.mf-progress');
  const durations = [4200, 5400, 4900, 6100];
  let selected, visible = false, paused = false, playing = false;
  let animations = [];

  strip.setAttribute('role', 'tablist');
  tabs.forEach((tab, i) => {
    tab.setAttribute('role', 'tab');
    tab.setAttribute('aria-controls', panels[i].id);
    panels[i].setAttribute('role', 'tabpanel');
    panels[i].setAttribute('aria-labelledby', tab.id);
    panels[i].tabIndex = 0;
    tab.addEventListener('click', event => {
      event.preventDefault();
      show(i, false);
    });
    tab.addEventListener('keydown', event => {
      const forward = rtl ? 'ArrowLeft' : 'ArrowRight';
      const back = rtl ? 'ArrowRight' : 'ArrowLeft';
      const next = { [forward]: (i + 1) % tabs.length, [back]: (i + tabs.length - 1) % tabs.length, Home: 0, End: tabs.length - 1 }[event.key];
      if (next === undefined) return;
      event.preventDefault();
      show(next, false);
      tabs[next].focus({ preventScroll: true });
    });
  });

  function sync() {
    for (const a of animations) {
      if (a.playState === 'finished') continue;
      if (!visible || document.hidden || paused) a.pause();
      else a.play();
    }
    if (motion.matches) {
      toggle.removeAttribute('data-mode');
    } else {
      const mode = !playing ? 'repeat' : paused ? 'play' : 'pause';
      toggle.dataset.mode = mode;
      toggle.setAttribute('aria-label', toggle.dataset[mode]);
    }
  }

  // No per-frame DOM writes. The ten frames share one clipped line of space.
  function count(el, delay) {
    const line = el.querySelector('bdi');
    if (!line.firstElementChild) {
      const target = Number(el.dataset.total);
      const frame = document.createElement('span');
      frame.className = 'mf-wheel';
      frame.setAttribute('aria-hidden', 'true');
      const tape = document.createElement('span');
      const amount = line.textContent;
      const accessible = document.createElement('span');
      accessible.className = 'sr-only';
      accessible.textContent = amount;
      tape.textContent = Array.from({ length: 11 }, (_, n) => {
        const value = Math.round(target * n / 10);
        // Arabic keeps the unit outside the rolling, left-to-right digits.
        return String(value).replace(/\B(?=(\d{3})+(?!\d))/g, ' ') + (rtl ? '' : ' DH');
      }).join('\n');
      frame.append(tape);
      line.replaceChildren(accessible, frame);
    }
    animate(line.querySelector('.mf-wheel span'), { transform: ['translateY(0)', 'translateY(-90.90909%)'] }, 950, delay, 'steps(10)');
  }

  function animate(el, frames, duration, delay = 0, easing = 'cubic-bezier(.2,.72,.25,1)') {
    const a = el.animate(frames, { duration, delay, easing, fill: 'both' });
    animations.push(a);
    return a;
  }

  function enter(panel, i) {
    const get = selector => panel.querySelector(selector);
    const rise = (el, delay) => animate(el, { opacity: [0, 1], transform: ['translateY(12px)', 'none'] }, 500, delay);
    animate(panel, { opacity: [0, 1], transform: ['translateY(7px)', 'none'] }, 320);
    if (i === 0) {
      panel.querySelectorAll('[data-total]').forEach((el, n) => count(el, 240 + n * 145));
    } else if (i === 1) {
      panel.querySelectorAll('li').forEach((el, n) => animate(el, {
        opacity: [0, 1], transform: [`translateX(${rtl ? 36 : -36}px)`, 'none'],
      }, 530, 150 + n * 180));
      rise(get('.mf-draft'), 1320);
    } else if (i === 2) {
      panel.querySelectorAll('li').forEach((el, n) => rise(el, 160 + n * 240));
      animate(get('.mf-old'), { opacity: [1, 1, 0], transform: ['rotateX(0deg)', 'rotateX(90deg)'] }, 370, 1350);
      animate(get('.mf-rejected'), { opacity: [0, 1, 1], transform: ['rotateX(-90deg)', 'rotateX(0deg)'] }, 460, 1680);
      rise(get('.mf-balance'), 800);
      animate(get('.mf-balance svg'), { opacity: [0, 1] }, 400, 1910);
      rise(get('.mf-balance strong'), 2050);
      rise(get('.mf-balance small'), 2210);
    } else {
      animate(get('.mf-line'), { strokeDashoffset: [1, 0] }, 2350, 200, 'cubic-bezier(.32,0,.68,1)');
      animate(get('.mf-fill'), { opacity: [0, 1] }, 750, 1850);
      animate(get('.mf-alert-zone'), { opacity: [0, 1] }, 300, 1250);
      animate(get('.mf-dot'), { opacity: [0, 1, 1], transform: ['scale(.2)', 'scale(1.65)', 'scale(1)'] }, 720, 1350);
      rise(get('.mf-trough'), 1410);
      panel.querySelectorAll('.mf-slips li').forEach((el, n) => {
        const side = (rtl ? -1 : 1) * (1 - n);
        animate(el, { opacity: [0, 1], transform: [`translate(${side * 90}%, 12px) rotate(${side * 7}deg)`, 'none'] }, 780, 2200 + n * 130);
      });
    }
  }

  function show(i, auto, move = true) {
    for (const a of animations) a.cancel();
    animations = [];
    selected = i;
    paused = false;
    playing = auto && !motion.matches;
    demo.dataset.active = panels[i].id;
    tabs.forEach((tab, n) => {
      tab.setAttribute('aria-selected', String(n === i));
      tab.tabIndex = n === i ? 0 : -1;
      panels[n].toggleAttribute('data-current', n === i);
    });
    // Scroll only the tab strip, never the surrounding page.
    const box = strip.getBoundingClientRect();
    const tab = tabs[i].getBoundingClientRect();
    if (tab.left < box.left || tab.right > box.right) {
      strip.scrollBy({ left: (tab.left + tab.right - box.left - box.right) / 2, behavior: 'instant' });
    }
    if (!motion.matches && move) enter(panels[i], i);
    if (playing) {
      const timer = animate(progress, { transform: ['scaleX(0)', 'scaleX(1)'] }, durations[i], 0, 'linear');
      timer.onfinish = () => {
        if (!animations.includes(timer)) return;
        if (i < tabs.length - 1) show(i + 1, true);
        else { playing = false; sync(); }
      };
    }
    sync();
  }

  toggle.addEventListener('click', () => {
    if (!playing) show(0, true);
    else { paused = !paused; sync(); }
  });
  motion.addEventListener('change', () => show(motion.matches ? 3 : selected, false, false));
  document.addEventListener('visibilitychange', sync);
  const linked = panels.findIndex(panel => '#' + panel.id === location.hash);
  show(linked >= 0 ? linked : motion.matches ? 3 : 0, linked < 0);
  new IntersectionObserver(([entry]) => {
    visible = entry.isIntersecting && entry.intersectionRatio >= .25;
    sync();
  }, { threshold: [0, .25] }).observe(demo);
})();
