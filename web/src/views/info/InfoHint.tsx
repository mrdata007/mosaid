// The one "i" of the app (Ali 2026-12-17: less writing on screens, "an 'i' and a small window pops up explaining it").
// Usage: put <InfoHint label="Politique de facturation">Explanation…</InfoHint> right after a label or a title (label =
// what it explains: the button is read "Information : <label>"), or <InfoLabel text="Titre" info="Explanation…" /> for
// "short label + i". Tap, click, Enter or Space opens it; Escape, a tap outside or a second tap closes it (focus stays on
// the "i"). The panel is a native popover (top layer: above dialogs and sticky bars), kept inside the window, RTL aware.
// Field hints of FormView use it (views/form/widgets.tsx); the text stays in the page for screen readers (describedby).
import { useCallback, useEffect, useId, useLayoutEffect, useRef, useState, type KeyboardEvent, type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import './info-hint.css';

/** Room kept between the panel and the window edge, and between the panel and its button (px, script only). */
const EDGE = 8;
const GAP = 4;
const canFloat = (): boolean => typeof HTMLElement !== 'undefined' && typeof HTMLElement.prototype.showPopover === 'function';

/**
 * Puts the open panel above its button (under it when there is no room above), aligned on the button's start side
 * (its right edge in Arabic), and never past the window's edges. Exported for the tests.
 */
export function placeInfoPanel(panel: HTMLElement, at: HTMLElement): void {
  const r = at.getBoundingClientRect();
  const room = document.documentElement.clientWidth || window.innerWidth;
  const w = Math.min(panel.offsetWidth || 0, room - 2 * EDGE);
  const h = panel.offsetHeight || 0;
  const rtl = getComputedStyle(at).direction === 'rtl' || document.documentElement.dir === 'rtl';
  const start = rtl ? r.right - w : r.left;
  const s = panel.style;
  s.left = `${Math.max(EDGE, Math.min(start, room - w - EDGE))}px`;
  s.right = 'auto';
  // above first: after a field's label, the pop-up then leaves the field itself in view (on a phone too)
  const above = r.top - EDGE;
  const below = window.innerHeight - r.bottom - EDGE;
  const up = above >= h + GAP || (below < h + GAP && above > below);
  s.top = up ? 'auto' : `${r.bottom + GAP}px`;
  s.bottom = up ? `${window.innerHeight - r.top + GAP}px` : 'auto';
  panel.dataset.side = up ? 'above' : 'below';
}

/** A small "i" in a circle (first drawn for the sales chart note, G5). */
export function InfoIcon() {
  return (
    <svg className="o-info__icon" viewBox="0 0 16 16" aria-hidden="true" focusable="false">
      <circle cx="8" cy="8" r="6.75" fill="none" stroke="currentColor" strokeWidth="1.5" />
      <rect x="7.25" y="7" width="1.5" height="4.5" rx="0.75" fill="currentColor" />
      <circle cx="8" cy="4.9" r="0.95" fill="currentColor" />
    </svg>
  );
}

export function InfoHint({
  label,
  name,
  children,
  id,
  className,
}: {
  /** What the "i" explains (the field's label, the title): the button is named "Information : <label>". */
  label: string;
  /** The button's whole accessible name, when "Information : <label>" reads badly (e.g. "En savoir plus sur ces chiffres"). */
  name?: string;
  /** The explanation: a string or 1-2 short sentences and an optional short list. */
  children: ReactNode;
  /** The panel's id (default: generated), e.g. for a field's aria-describedby. */
  id?: string;
  className?: string;
}) {
  const { t } = useTranslation();
  const auto = useId();
  const panelId = id ?? `${auto}-info`;
  const [open, setOpen] = useState(false);
  const btn = useRef<HTMLButtonElement>(null);
  const panel = useRef<HTMLSpanElement>(null);
  const floating = canFloat();
  const close = useCallback((focusButton: boolean) => {
    setOpen(false);
    if (focusButton) btn.current?.focus();
  }, []);

  useLayoutEffect(() => {
    const el = panel.current;
    const at = btn.current;
    if (!open || !floating || !el || !at) return;
    try {
      el.showPopover();
    } catch {
      return;
    }
    placeInfoPanel(el, at);
    const follow = () => placeInfoPanel(el, at);
    window.addEventListener('scroll', follow, true);
    window.addEventListener('resize', follow);
    return () => {
      window.removeEventListener('scroll', follow, true);
      window.removeEventListener('resize', follow);
      try {
        el.hidePopover();
      } catch {
        // already closed
      }
    };
  }, [open, floating]);

  useEffect(() => {
    if (!open) return;
    const outside = (e: Event) => {
      const target = e.target as Node | null;
      if (target && (btn.current?.contains(target) || panel.current?.contains(target))) return;
      close(false);
    };
    // Escape while the focus is elsewhere (e.g. after a tap that did not focus the button)
    const escape = (e: globalThis.KeyboardEvent) => {
      if (e.key === 'Escape') close(true);
    };
    document.addEventListener('pointerdown', outside, true);
    document.addEventListener('keydown', escape);
    return () => {
      document.removeEventListener('pointerdown', outside, true);
      document.removeEventListener('keydown', escape);
    };
  }, [open, close]);

  function onKey(e: KeyboardEvent) {
    if (e.key !== 'Escape' || !open) return;
    // closes the pop-up only, not the dialog or the record around it
    e.preventDefault();
    e.stopPropagation();
    close(true);
  }

  return (
    <span className={className ? `o-info ${className}` : 'o-info'} onKeyDown={onKey}>
      <button
        ref={btn}
        type="button"
        className="o-info__btn"
        aria-label={name ?? t('info.open', { label })}
        aria-expanded={open}
        aria-controls={panelId}
        aria-describedby={panelId}
        onClick={() => setOpen((o) => !o)}
      >
        <InfoIcon />
      </button>
      <span ref={panel} id={panelId} className="o-info__panel" popover={floating ? 'manual' : undefined} hidden={!floating && !open} data-open={open || undefined}>
        {children}
      </span>
    </span>
  );
}

/** The common "short label + i" pattern: the words, then the "i" holding the explanation. */
export function InfoLabel({ text, info, className }: { text: string; info: ReactNode; className?: string }) {
  return (
    <span className={className ? `o-info-label ${className}` : 'o-info-label'}>
      {text}
      <InfoHint label={text}>{info}</InfoHint>
    </span>
  );
}
