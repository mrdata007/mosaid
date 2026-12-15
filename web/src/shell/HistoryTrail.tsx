// Mounted once in the shell (lazy): records each screen's scroll and on a Back / Forward (POP) puts the screen back
// where it was scrolled, once its rows have arrived (max 3 s). The trail itself is recorded in the first load
// (useTrailRecorder). Once listening it marks <html data-history="ready">.
import { useEffect, useLayoutEffect, useRef } from 'react';
import { useLocation, useNavigationType } from 'react-router';
import { forgetScroll, recallScroll, rememberScroll, SCROLL_AREAS } from './trail-steps';

const RESTORE_MS = 3000;

function areaOf(target: EventTarget | null): { el: HTMLElement; area: string } | null {
  if (!(target instanceof HTMLElement) || !target.closest('main')) return null;
  const area = SCROLL_AREAS.find((name) => target.classList.contains(name));
  return area ? { el: target, area } : null;
}

export function HistoryTrail() {
  const loc = useLocation();
  const kind = useNavigationType();
  const current = useRef<string | null>(null);
  // a Back / Forward inside this page load; never the first entry of a load (each load's first key is "default",
  // so a stored scroll could belong to an earlier document)
  const moved = useRef(false);

  useLayoutEffect(() => {
    moved.current = current.current !== null;
    if (!moved.current) forgetScroll(loc.key);
    current.current = loc.key;
    // one step per entry: the key changes on every navigation, the kind and path come with it
  }, [loc.key, loc.pathname, loc.search, kind]);

  useEffect(() => {
    const onScroll = (event: Event) => {
      const hit = areaOf(event.target);
      if (hit && current.current) rememberScroll(current.current, hit.area, hit.el.scrollTop);
    };
    document.addEventListener('scroll', onScroll, { capture: true, passive: true });
    document.documentElement.dataset.history = 'ready';
    return () => {
      document.removeEventListener('scroll', onScroll, { capture: true });
      delete document.documentElement.dataset.history;
    };
  }, []);

  useEffect(() => {
    if (kind !== 'POP' || !moved.current) return;
    const wanted = recallScroll(loc.key);
    const areas = SCROLL_AREAS.filter((area) => wanted[area]);
    if (!areas.length) return;
    const left = new Set(areas);
    const started = Date.now();
    let frame = 0;
    const stop = () => {
      window.cancelAnimationFrame(frame);
      for (const type of ['wheel', 'touchstart', 'keydown', 'pointerdown'] as const) window.removeEventListener(type, stop, true);
    };
    // the person's own scroll wins over the restore
    for (const type of ['wheel', 'touchstart', 'keydown', 'pointerdown'] as const) window.addEventListener(type, stop, true);
    const tick = () => {
      for (const area of left) {
        const el = document.querySelector<HTMLElement>(`main .${area}`);
        if (!el) continue;
        el.scrollTop = wanted[area]!;
        // a screen still loading is too short: the browser clamps, so try again on the next frame
        if (Math.abs(el.scrollTop - wanted[area]!) <= 1) left.delete(area);
      }
      if (left.size && Date.now() - started < RESTORE_MS) frame = window.requestAnimationFrame(tick);
      else stop();
    };
    frame = window.requestAnimationFrame(tick);
    return stop;
  }, [loc.key, kind]);

  return null;
}
