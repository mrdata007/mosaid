// One dropdown for the navbar menus, the user menu, the search panel and the optional-columns menu.
// Keyboard: Enter / Space / ArrowDown opens and focuses the first item; arrows move; Home / End;
// Esc closes and gives focus back to the button (also while the button has the focus: a panel with nothing to focus
// leaves it there); a click outside or Tab closes.
import { useCallback, useEffect, useId, useLayoutEffect, useRef, useState, type KeyboardEvent, type ReactNode } from 'react';

// A disabled button takes no focus: the arrows go past it.
const ITEM = '[role="menuitem"]:not([aria-disabled="true"], :disabled), [role="menuitemcheckbox"]:not([aria-disabled="true"], :disabled), [role="menuitemradio"]:not([aria-disabled="true"], :disabled), [data-menu-focus]';

/** Draws the menu in the top layer, under its button (over it when there is more room there), and keeps it there. */
function onTop(el: HTMLDivElement, button: HTMLElement, align: 'start' | 'end') {
  el.popover = 'manual';
  el.showPopover();
  const place = () => {
    const at = button.getBoundingClientRect();
    const docW = document.documentElement.clientWidth;
    const docH = window.visualViewport?.height ?? window.innerHeight;
    Object.assign(el.style, { position: 'fixed', inset: 'auto', margin: '0', insetBlockStart: '0px', left: '0px' });
    const below = docH - at.bottom - 12;
    // scrollHeight: the whole content, also once --menu-max-h has capped the box.
    const up = Math.max(el.offsetHeight, el.scrollHeight) > below && at.top > below;
    el.style.setProperty('--menu-max-h', `${Math.max(140, Math.floor(up ? at.top - 12 : below))}px`);
    const leftEdge = (align === 'start') !== (getComputedStyle(el).direction === 'rtl');
    const left = leftEdge ? at.left : at.right - el.offsetWidth;
    el.style.left = `${Math.round(Math.max(8, Math.min(left, docW - el.offsetWidth - 8)))}px`;
    el.style.insetBlockStart = `${Math.round(up ? Math.max(8, at.top - el.offsetHeight - 4) : at.bottom + 4)}px`;
  };
  place();
  // A list that arrives after the menu opened ("Abonnés") changes its height: placed again.
  const sized = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(place);
  sized?.observe(el);
  window.addEventListener('scroll', place, true);
  window.addEventListener('resize', place);
  return () => {
    sized?.disconnect();
    window.removeEventListener('scroll', place, true);
    window.removeEventListener('resize', place);
  };
}

export function Dropdown({
  label,
  button,
  buttonClassName,
  menuClassName,
  align = 'start',
  role = 'menu',
  children,
}: {
  /** Accessible name of the button (when its content is an icon). */
  label?: string;
  button: ReactNode;
  buttonClassName?: string;
  menuClassName?: string;
  align?: 'start' | 'end';
  /** 'menu' for lists of actions; 'dialog' for panels that hold inputs (search panel). */
  role?: 'menu' | 'dialog';
  children: (close: () => void) => ReactNode;
}) {
  const [open, setOpen] = useState(false);
  const btn = useRef<HTMLButtonElement>(null);
  const menu = useRef<HTMLDivElement>(null);
  const root = useRef<HTMLDivElement>(null);
  const id = useId();

  const items = () => Array.from(menu.current?.querySelectorAll<HTMLElement>(ITEM) ?? []);
  const close = useCallback((focusButton: boolean = true) => {
    setOpen(false);
    if (focusButton) btn.current?.focus();
  }, []);

  // UI sweep A (2026-12-11): a menu opened from a button near a window edge (the "Actions" button of a record on a phone)
  // must not run off the screen: when it does, it opens from the other side of its button. DOM only (no extra render).
  useLayoutEffect(() => {
    const el = menu.current;
    if (!open || !el) return;
    delete el.dataset.flip;
    el.style.removeProperty('--menu-max-h');
    el.style.removeProperty('--menu-shift');
    // A table scrolls inside its own box and would cut a row's menu: it opens above the page instead (top layer).
    // The same for a button low in the window ("Abonnés" at the foot of a record, the last card of a board) whose menu would
    // end below it, or may once its list has arrived: it opens upward when it does not fit.
    const at = btn.current!.getBoundingClientRect();
    const vh = window.visualViewport?.height ?? window.innerHeight;
    const low = at.top > vh - at.bottom && (vh - at.bottom < 320 || el.getBoundingClientRect().bottom > vh - 8);
    if ((low || root.current?.closest('td, th')) && typeof el.showPopover === 'function') return onTop(el, btn.current!, align);
    const clip = el.parentElement?.closest('main, [role="dialog"]')?.getBoundingClientRect();
    const docW = document.documentElement.clientWidth;
    const minX = Math.max(0, clip?.left ?? 0);
    const maxX = Math.min(docW, clip && clip.width > 0 ? clip.right : docW);
    let box = el.getBoundingClientRect();
    if (box.right > maxX + 1 || box.left < minX - 1) {
      el.dataset.flip = align === 'start' ? 'end' : 'start';
      const flipped = el.getBoundingClientRect();
      const moved = Math.abs(flipped.left - box.left) > 1 || Math.abs(flipped.right - box.right) > 1;
      if (moved && (flipped.right > maxX + 1 || flipped.left < minX - 1)) {
        delete el.dataset.flip;
        const base = el.getBoundingClientRect();
        const pad = 8;
        const lo = minX + pad;
        const hi = maxX - pad;
        let shift = 0;
        if (base.left < lo) shift = Math.min(lo - base.left, Math.max(0, hi - base.right));
        else if (base.right > hi) shift = -Math.min(base.right - hi, Math.max(0, base.left - lo));
        if (Math.abs(shift) > 1) el.style.setProperty('--menu-shift', `${Math.round(shift)}px`);
      }
      box = el.getBoundingClientRect();
    }
    const avail = Math.floor((window.visualViewport?.height ?? window.innerHeight) - box.top - 12);
    if (avail > 140) el.style.setProperty('--menu-max-h', `${avail}px`);
    const cue = () => { el.toggleAttribute('data-scroll-more', el.scrollHeight - el.scrollTop - el.clientHeight > 4); };
    cue();
    el.addEventListener('scroll', cue, { passive: true });
    return () => el.removeEventListener('scroll', cue);
  }, [open, align]);

  useEffect(() => {
    if (!open) return;
    items()[0]?.focus();
    const onDown = (e: MouseEvent) => {
      if (root.current && !root.current.contains(e.target as Node)) setOpen(false);
    };
    document.addEventListener('mousedown', onDown);
    return () => document.removeEventListener('mousedown', onDown);
  }, [open]);

  function onButtonKey(e: KeyboardEvent) {
    if (e.key === 'ArrowDown' && !open) {
      e.preventDefault();
      setOpen(true);
    } else if (open && e.key === 'Escape') {
      e.preventDefault();
      e.stopPropagation();
      close();
    } else if (open && e.key === 'Tab' && !menu.current?.querySelector('a[href], button, input, select, textarea, [tabindex]')) {
      setOpen(false); // nothing inside to go to: the focus leaves, the panel goes
    }
  }

  function onMenuKey(e: KeyboardEvent) {
    const list = items();
    const i = list.indexOf(document.activeElement as HTMLElement);
    const move = (to: number) => {
      e.preventDefault();
      const target = list[(to + list.length) % list.length];
      target?.focus();
      target?.scrollIntoView?.({ block: 'nearest' });
    };
    if (e.key === 'Escape') {
      e.preventDefault();
      e.stopPropagation();
      close();
    } else if (e.key === 'Tab') setOpen(false);
    else if (e.key === 'ArrowDown') move(i + 1);
    else if (e.key === 'ArrowUp') move(i - 1);
    else if (e.key === 'Home') move(0);
    else if (e.key === 'End') move(list.length - 1);
  }

  return (
    <div className="o-dropdown" ref={root}>
      <button
        ref={btn}
        type="button"
        className={buttonClassName}
        aria-label={label}
        title={label}
        aria-haspopup={role === 'menu' ? 'menu' : 'dialog'}
        aria-expanded={open}
        aria-controls={open ? id : undefined}
        onClick={() => setOpen((o) => !o)}
        onKeyDown={onButtonKey}
      >
        {button}
      </button>
      {open && (
        <div
          id={id}
          ref={menu}
          role={role}
          aria-label={label}
          className={`o-dropdown__menu o-dropdown__menu--${align} ${menuClassName ?? ''}`}
          onKeyDown={onMenuKey}
        >
          {/* oxlint-disable-next-line react/refs -- close() reads the button ref only when an item is chosen (event) */}
          {children(close)}
        </div>
      )}
    </div>
  );
}
