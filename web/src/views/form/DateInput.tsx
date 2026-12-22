// Our own date field (plan W-D4b §5 + W4-8): a text input that always shows dd/mm/yyyy, whatever Windows or
// the browser is set to; strict parsing on blur / Enter (also d/m/yy and ddmmyyyy); the value stays ISO
// yyyy-mm-dd. An invalid date is refused: the value is not changed, the field says why, and nothing is saved while it
// stands (`stops`, lib/bad-date.ts).
// W4-8: an optional calendar pop-up (Monday first, FR/AR, RTL, keyboard accessible). Typing still works.
// G2 (2026-12-01): it also replaces every browser <input type="date"> (those showed mm/dd/yyyy on an English
// Windows): `name` adds a hidden input carrying the ISO value for a <form> read with FormData, `formatHint`
// shows "jj/mm/aaaa" where an empty box would say nothing.
import { moroccoDay } from '@erp/contract';
import { useEffect, useId, useLayoutEffect, useRef, useState, type KeyboardEvent, type RefObject } from 'react';
import { useTranslation } from 'react-i18next';
import type { DateStops } from '../../lib/bad-date';
import { addDays, addMonths, monthGrid, startOfMonth, startOfWeek, step } from '../calendar/dates';
import { CalendarViewIcon, ChevronIcon } from '../icons';
import { dateText, parseDateText } from './parse';
import './date-input.css';

const EMPTY = '—';
const EDGE = 8;
const noon = (iso: string) => new Date(`${iso}T12:00:00Z`);
const canFloat = (): boolean => typeof HTMLElement !== 'undefined' && typeof HTMLElement.prototype.showPopover === 'function';

function placePopup(el: HTMLElement, at: HTMLElement): void {
  const r = at.getBoundingClientRect();
  const h = el.offsetHeight || 280;
  const w = el.offsetWidth || 280;
  const below = window.innerHeight - r.bottom - EDGE;
  const above = r.top - EDGE;
  const up = below < h && above > below;
  const room = document.documentElement.clientWidth || window.innerWidth;
  const rtl = getComputedStyle(at).direction === 'rtl' || document.documentElement.dir === 'rtl';
  const start = rtl ? r.right - w : r.left;
  const s = el.style;
  s.left = `${Math.max(EDGE, Math.min(start, room - w - EDGE))}px`;
  // On a short screen neither side of the field may fit the full calendar.
  // Keep the popover in view and let its body scroll to the final week.
  if (Math.max(above, below) < h + 4) {
    s.top = 'var(--mo-s-3)';
    s.bottom = 'auto';
    return;
  }
  s.top = up ? 'auto' : `${r.bottom + 4}px`;
  s.bottom = up ? `${window.innerHeight - r.top + 4}px` : 'auto';
}

function useFloatingPopup(open: boolean, box: RefObject<HTMLElement | null>, pop: RefObject<HTMLElement | null>): boolean {
  const floating = canFloat();
  useLayoutEffect(() => {
    const el = pop.current;
    const at = box.current;
    if (!open || !floating || !el || !at) return;
    try {
      el.showPopover();
    } catch {
      return;
    }
    placePopup(el, at);
    const follow = () => placePopup(el, at);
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
  }, [open, floating, box, pop]);
  useLayoutEffect(() => {
    if (open && floating && pop.current && box.current) placePopup(pop.current, box.current);
  });
  return floating;
}

export function DateInput({
  id,
  value,
  onChange,
  invalid = false,
  required,
  name,
  formatHint = false,
  disabled,
  ariaLabel,
  onDraftChange,
  describedBy,
  stops = 'page',
}: {
  id: string;
  value: string | null;
  onChange: (iso: string | null) => void;
  invalid?: boolean | undefined;
  required?: boolean | undefined;
  /** The form field name: a hidden input sends the ISO value (yyyy-mm-dd, '' when empty). */
  name?: string | undefined;
  /** Shows the expected format ("jj/mm/aaaa", i18n views:form.datePlaceholder) in the empty box; default '—'. */
  formatHint?: boolean | undefined;
  disabled?: boolean | undefined;
  /** The accessible name when no <label for> names the box. */
  ariaLabel?: string | undefined;
  onDraftChange?: (value: ReturnType<typeof parseDateText>) => void;
  /** The id of the caller's own message about this field (aria-describedby; FW1). */
  describedBy?: string | undefined;
  /** What a mistyped date holds back: 'form' only when the form around it asks badDateIn itself, 'nothing' for a filter. */
  stops?: DateStops | undefined;
}) {
  const { t, i18n } = useTranslation('views');
  const [text, setText] = useState<string | null>(null); // null = not being typed: show the value
  const [bad, setBad] = useState(false);
  const [open, setOpen] = useState(false);
  const [today] = useState(() => moroccoDay());
  const [viewMonth, setViewMonth] = useState(() => startOfMonth(value ?? today));
  const [focusedDay, setFocusedDay] = useState(() => value ?? today);
  const popId = useId();
  const wrapRef = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  const popRef = useRef<HTMLDivElement>(null);
  const floating = useFloatingPopup(open, wrapRef, popRef);
  const shown = text ?? dateText(value);
  const locale = i18n.language === 'ar' ? 'ar-MA' : 'fr-MA';
  const mistyped = text !== null && parseDateText(text) === 'invalid';
  // The message stands only under a text that is not a date: it may come late (commit below), once the date is put right.
  const told = bad && mistyped;

  // Is something being pressed? Followed only while the text is not a date (commit below). By the mouse events, which a tap
  // sends too: a finger leaves the box after pointerup, during that mousedown.
  const pressing = useRef(false);
  useEffect(() => {
    if (!mistyped) return;
    pressing.current = false;
    const follow = (e: MouseEvent) => {
      pressing.current = e.type === 'mousedown';
    };
    const types = ['mousedown', 'mouseup'] as const;
    for (const type of types) window.addEventListener(type, follow, true);
    return () => {
      for (const type of types) window.removeEventListener(type, follow, true);
    };
  }, [mistyped]);

  const commit = () => {
    if (text === null) return;
    const parsed = parseDateText(text);
    if (parsed === 'invalid') {
      // The message pushes down what is below the box. Left by pressing a button, it waits for the end of the press: the
      // button would move from under the pointer or the finger and the press would not count.
      if (pressing.current) window.addEventListener('mouseup', () => setTimeout(() => setBad(true)), { once: true });
      else setBad(true);
      return;
    }
    setBad(false);
    setText(null);
    if (parsed !== value) onChange(parsed);
  };

  const openCalendar = () => {
    if (disabled) return;
    const parsed = text !== null ? parseDateText(text) : null;
    const seed = parsed && parsed !== 'invalid' ? parsed : (value ?? today);
    setViewMonth(startOfMonth(seed));
    setFocusedDay(seed);
    setOpen(true);
  };

  const closeCalendar = (refocus = false) => {
    setOpen(false);
    if (refocus) inputRef.current?.focus();
  };

  const pickDay = (iso: string) => {
    setBad(false);
    setText(null);
    onDraftChange?.(iso);
    if (iso !== value) onChange(iso);
    closeCalendar(true);
  };

  // Focus the active day when the popup opens or keyboard navigation moves focus to another day.
  useEffect(() => {
    if (!open) return;
    const btn = popRef.current?.querySelector<HTMLButtonElement>(`button[data-day="${focusedDay}"]`);
    btn?.focus();
  }, [open, focusedDay, viewMonth]);

  // Close when clicking outside the input wrapper and the popup.
  useEffect(() => {
    if (!open) return;
    const onDown = (e: PointerEvent) => {
      const target = e.target as Node | null;
      if (target && (wrapRef.current?.contains(target) || popRef.current?.contains(target))) return;
      setOpen(false);
    };
    document.addEventListener('pointerdown', onDown);
    return () => document.removeEventListener('pointerdown', onDown);
  }, [open]);

  const moveFocus = (next: string) => {
    setFocusedDay(next);
    if (startOfMonth(next) !== viewMonth) setViewMonth(startOfMonth(next));
  };

  const onGridKeyDown = (e: KeyboardEvent<HTMLDivElement>) => {
    const rtl = (wrapRef.current && getComputedStyle(wrapRef.current).direction === 'rtl') || document.documentElement.dir === 'rtl';
    let next: string | null = null;
    if (e.key === 'Escape') {
      e.preventDefault();
      closeCalendar(true);
      return;
    }
    if (e.key === 'ArrowRight') next = addDays(focusedDay, rtl ? -1 : 1);
    else if (e.key === 'ArrowLeft') next = addDays(focusedDay, rtl ? 1 : -1);
    else if (e.key === 'ArrowDown') next = addDays(focusedDay, 7);
    else if (e.key === 'ArrowUp') next = addDays(focusedDay, -7);
    else if (e.key === 'Home') next = startOfWeek(focusedDay);
    else if (e.key === 'End') next = addDays(startOfWeek(focusedDay), 6);
    else if (e.key === 'PageDown') {
      const m = addMonths(viewMonth, e.shiftKey ? 12 : 1);
      setViewMonth(m);
      next = `${m.slice(0, 7)}-${focusedDay.slice(8)}`;
      const last = new Date(Date.UTC(Number(m.slice(0, 4)), Number(m.slice(5, 7)), 0)).getUTCDate();
      if (Number(focusedDay.slice(8)) > last) next = `${m.slice(0, 7)}-${String(last).padStart(2, '0')}`;
    } else if (e.key === 'PageUp') {
      const m = addMonths(viewMonth, e.shiftKey ? -12 : -1);
      setViewMonth(m);
      next = `${m.slice(0, 7)}-${focusedDay.slice(8)}`;
      const last = new Date(Date.UTC(Number(m.slice(0, 4)), Number(m.slice(5, 7)), 0)).getUTCDate();
      if (Number(focusedDay.slice(8)) > last) next = `${m.slice(0, 7)}-${String(last).padStart(2, '0')}`;
    }
    if (next) {
      e.preventDefault();
      moveFocus(next);
    }
  };

  const weeks = monthGrid(viewMonth);
  const monthFmt = new Intl.DateTimeFormat(locale, { month: 'long', year: 'numeric', timeZone: 'UTC' });
  const wdNarrow = new Intl.DateTimeFormat(locale, { weekday: 'narrow', timeZone: 'UTC' });
  const wdLong = new Intl.DateTimeFormat(locale, { weekday: 'long', timeZone: 'UTC' });
  const fullDay = new Intl.DateTimeFormat(locale, { dateStyle: 'long', timeZone: 'UTC' });

  return (
    <>
      <div className="o-date" ref={wrapRef}>
        <input
          ref={inputRef}
          id={id}
          className="o-field__input o-date__input"
          type="text"
          inputMode="numeric"
          autoComplete="off"
          dir="ltr"
          placeholder={formatHint ? t('form.datePlaceholder') : EMPTY}
          disabled={disabled}
          aria-label={ariaLabel}
          aria-invalid={invalid || told || undefined}
          aria-required={required || undefined}
          aria-describedby={[told ? `${id}-bad` : undefined, describedBy].filter(Boolean).join(' ') || undefined}
          data-bad-date={mistyped && !disabled && stops !== 'nothing' ? stops : undefined}
          value={shown}
          onChange={(e) => {
            setText(e.target.value);
            onDraftChange?.(parseDateText(e.target.value));
            setBad(false);
          }}
          onBlur={commit}
          onKeyDown={(e) => {
            if (e.key === 'Enter') {
              e.preventDefault();
              commit();
            } else if (e.key === 'ArrowDown' && e.altKey) {
              e.preventDefault();
              openCalendar();
            }
          }}
        />
        <button
          type="button"
          className="o-date__btn"
          disabled={disabled}
          aria-label={t('form.pickDate')}
          title={t('form.pickDate')}
          aria-expanded={open}
          aria-haspopup="dialog"
          aria-controls={open ? popId : undefined}
          onClick={() => (open ? closeCalendar(false) : openCalendar())}
        >
          <CalendarViewIcon />
        </button>
      </div>
      {open && (
        <div
          ref={popRef}
          id={popId}
          className="o-date__pop"
          popover={floating ? 'manual' : undefined}
          role="dialog"
          aria-label={t('form.calendarTitle')}
          onKeyDown={(e) => {
            if (e.key === 'Escape') {
              e.preventDefault();
              closeCalendar(true);
            }
          }}
        >
          <div className="o-date__head">
            <span className="o-date__month">{monthFmt.format(noon(viewMonth))}</span>
            <span className="o-date__nav">
              <button
                type="button"
                className="o-date__arrow"
                aria-label={t('calendar.prev')}
                onClick={() => setViewMonth((m) => step('month', m, -1))}
              >
                <ChevronIcon className="o-pager__prev" />
              </button>
              <button
                type="button"
                className="o-date__arrow"
                aria-label={t('calendar.next')}
                onClick={() => setViewMonth((m) => step('month', m, 1))}
              >
                <ChevronIcon />
              </button>
            </span>
          </div>
          <div className="o-date__grid" role="grid" aria-label={t('form.calendarTitle')} onKeyDown={onGridKeyDown}>
            <div className="o-date__row" role="row">
              {weeks[0]!.map((d) => (
                <span key={`h-${d}`} className="o-date__wd" role="columnheader" aria-label={wdLong.format(noon(d))}>
                  {wdNarrow.format(noon(d)).toUpperCase()}
                </span>
              ))}
            </div>
            {weeks.map((w, wi) => (
              <div key={wi} className="o-date__row" role="row">
                {w.map((d) => (
                  <span key={d} role="gridcell">
                    <button
                      type="button"
                      className="o-date__day"
                      data-day={d}
                      data-today={d === today || undefined}
                      data-selected={d === value || undefined}
                      data-muted={d.slice(0, 7) !== viewMonth.slice(0, 7) || undefined}
                      tabIndex={d === focusedDay ? 0 : -1}
                      aria-label={fullDay.format(noon(d))}
                      aria-pressed={d === value}
                      onClick={() => pickDay(d)}
                    >
                      {Number(d.slice(8))}
                    </button>
                  </span>
                ))}
              </div>
            ))}
          </div>
          <div className="o-date__foot">
            <button type="button" className="o-btn o-btn--secondary o-date__today" onClick={() => pickDay(today)}>
              {t('calendar.today')}
            </button>
          </div>
        </div>
      )}
      {name !== undefined && <input type="hidden" name={name} value={value ?? ''} />}
      {told && (
        <div className="o-field__error o-date__bad" id={`${id}-bad`} role="alert">
          {t('form.invalidDate')}
        </div>
      )}
    </>
  );
}
