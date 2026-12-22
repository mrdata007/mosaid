// Many2one: a text box that searches as you type and offers the matching records in a list
// (catalogue V-04: "Tapez pour trouver un client...", teal caret). Arrow keys move, Enter picks, Esc closes.
import { useEffect, useId, useLayoutEffect, useRef, useState, type KeyboardEvent, type RefObject } from 'react';
import { useTranslation } from 'react-i18next';
import { i18n } from '../../i18n';
import { useLabel, usePermissions } from '../../shell/context';
import type { Many2OneSource, Option } from './types';

/** The browser can draw the list in the top layer (popover): no scroll box around the field can clip it. */
const canFloat = (): boolean => typeof HTMLElement !== 'undefined' && typeof HTMLElement.prototype.showPopover === 'function';
/** Room kept between the list and the window's edge. */
const EDGE = 8;
/** The list's narrowest width: a product name stays readable under a narrow cell (a phone's lines table). */
const MIN_WIDTH = 288;

/**
 * Ali 2026-11-30 (a new quote: "the list of products does not appear"): a field inside a sideways scroll box (the
 * lines table, .o-lines overflow-x: auto, so its overflow-y is auto too) had its list drawn, then clipped under the
 * one-line table, out of sight. The open list is now a popover in the top layer, placed on the field's box (under
 * it, or over it when the window has more room there). It keeps its place in the page tree, so the theme, the
 * direction and the clicks are the field's. Without popover support (old browser, jsdom) it stays under the field.
 */
/** Puts the open list on the field's box: under it, or over it when the window has more room there. */
function placeList(el: HTMLElement, at: HTMLElement): void {
  const r = at.getBoundingClientRect();
  const below = window.innerHeight - r.bottom - EDGE;
  const above = r.top - EDGE;
  const up = below < el.scrollHeight && above > below;
  // as wide as the field, at least MIN_WIDTH, never wider than the window; on the field's start side (its left
  // edge in French, its right edge in Arabic), kept inside the window. Geometry from the field's own box.
  const room = document.documentElement.clientWidth || window.innerWidth;
  const width = Math.min(Math.max(r.width, MIN_WIDTH), room - 2 * EDGE);
  const rtl = getComputedStyle(at).direction === 'rtl';
  const start = rtl ? r.right - width : r.left;
  const s = el.style;
  s.left = `${Math.max(EDGE, Math.min(start, room - width - EDGE))}px`;
  s.width = `${width}px`;
  s.top = up ? 'auto' : `${r.bottom}px`;
  s.bottom = up ? `${window.innerHeight - r.top}px` : 'auto';
  s.setProperty('--o-m2o-room', `${Math.max(0, up ? above : below)}px`);
}

function useFloatingList(open: boolean, box: RefObject<HTMLElement | null>, list: RefObject<HTMLElement | null>): boolean {
  const floating = canFloat();
  useLayoutEffect(() => {
    const el = list.current;
    const at = box.current;
    if (!open || !floating || !el || !at) return;
    try {
      el.showPopover();
    } catch {
      return;
    }
    placeList(el, at);
    const follow = () => placeList(el, at);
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
  }, [open, floating, box, list]);
  // the options change the list's height: placed again after each drawing while open
  useLayoutEffect(() => {
    if (open && floating && list.current && box.current) placeList(list.current, box.current);
  });
  return floating;
}

export function Many2One({
  id,
  value,
  onChange,
  source,
  placeholder,
  invalid,
  describedBy,
  required,
  label,
  focusOnArrival = false,
  disabled = false,
  onEnterText,
}: {
  id: string;
  value: Option | null;
  onChange: (o: Option | null) => void;
  source: Many2OneSource;
  placeholder?: string;
  invalid?: boolean;
  /** Ids of the messages about this field (hint, error). */
  describedBy?: string | undefined;
  required?: boolean;
  label?: string;
  focusOnArrival?: boolean;
  disabled?: boolean;
  /** Enter on typed text that matches no choice (e.g. a scanned barcode); the text is kept until it answers. */
  onEnterText?: (text: string) => void;
}) {
  const { t } = useTranslation('views');
  const [text, setText] = useState<string | null>(null); // null = not typing: show the value
  const [open, setOpen] = useState(false);
  const [active, setActive] = useState(0);
  const query = text ?? '';
  const granted = usePermissions();
  const translate = useLabel();
  const create = source.create;
  const listId = useId();
  const input = useRef<HTMLInputElement>(null);
  const box = useRef<HTMLDivElement>(null);
  const list = useRef<HTMLUListElement>(null);
  const floating = useFloatingList(open, box, list);
  // a new value from outside (e.g. a scanned code filled the line): show it, not the typed text
  useEffect(() => setText(null), [value?.value]);
  useEffect(() => {
    if (focusOnArrival) input.current?.focus();
    // once, when the field appears
    // oxlint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const pick = (o: Option) => {
    onChange(o);
    setText(null);
    setOpen(false);
  };

  // the list's openness too: a source that asks the server (items.pick) asks nothing while closed (GA-04)
  const { options, loading, hint, openCreate, dialog } = source.useOptions(open ? query : '', pick, open);
  // G7: "Créer un fournisseur" is the list's last choice, never a button beside the field: as a button it was the
  // next Tab stop, so the letters meant for the next field were lost and a Space or Enter opened the popup
  const mayCreate = Boolean(create && openCreate && granted.has(create.permission));
  const count = options.length + (mayCreate ? 1 : 0);
  // the create choice is the active one (arrows, or nothing found); never while the typed text is still being asked
  const onCreate = mayCreate && !loading && active === options.length;
  const startCreate = () => {
    openCreate?.(query.trim());
    setOpen(false);
  };
  // Enter while the server is still answering the typed text: decided once the answer is in (the first choice, or
  // the typed code for onEnterText, e.g. a scanned barcode), never on the previous text's choices
  const [enterFor, setEnterFor] = useState<string | null>(null);
  useEffect(() => {
    if (enterFor === null || loading) return;
    setEnterFor(null);
    if (enterFor !== query) return;
    const o = options[active] ?? options[0];
    if (o) pick(o);
    else if (onEnterText && query.trim() !== '') {
      setOpen(false);
      onEnterText(query.trim());
    }
    // runs when the answer lands
    // oxlint-disable-next-line react-hooks/exhaustive-deps
  }, [enterFor, loading]);

  useEffect(() => {
    if (disabled) setOpen(false);
  }, [disabled]);
  useEffect(() => {
    if (!open) return;
    list.current?.querySelector<HTMLElement>(`[id="${listId}-${active}"]`)?.scrollIntoView?.({ block: 'nearest' });
  }, [open, active, listId]);
  function onKey(e: KeyboardEvent<HTMLInputElement>) {
    if (disabled) return;
    if (e.key === 'ArrowDown') {
      e.preventDefault();
      if (!open) setOpen(true);
      else setActive((active + 1) % Math.max(1, count));
    } else if (e.key === 'ArrowUp' && open) {
      e.preventDefault();
      setActive((active - 1 + count) % Math.max(1, count));
    } else if (e.key === 'Enter' && open && loading && query.trim() !== '') {
      e.preventDefault();
      setEnterFor(query);
    } else if (e.key === 'Enter' && onEnterText && query.trim() !== '' && (!open || (!loading && options.length === 0))) {
      e.preventDefault();
      setOpen(false);
      onEnterText(query.trim());
    } else if (e.key === 'Enter' && open && onCreate) {
      e.preventDefault();
      startCreate();
    } else if (e.key === 'Enter' && open) {
      e.preventDefault();
      const o = options[active];
      if (o) pick(o);
    } else if (e.key === 'Escape' && open) {
      e.stopPropagation();
      setOpen(false);
      setText(null);
    }
  }

  return (
    <div className="o-m2o" ref={box} data-disabled={disabled || undefined}>
      <input
        ref={input}
        id={id}
        name={id}
        className="o-field__input"
        role="combobox"
        disabled={disabled}
        aria-label={label}
        aria-expanded={open}
        aria-controls={listId}
        aria-autocomplete="list"
        aria-invalid={invalid || undefined}
        aria-describedby={describedBy}
        aria-required={required || undefined}
        aria-activedescendant={open && (options[active] || onCreate) ? `${listId}-${active}` : undefined}
        autoComplete="off"
        placeholder={placeholder}
        value={text ?? value?.label ?? ''}
        onChange={(e) => {
          if (disabled) return;
          setText(e.target.value);
          setOpen(true);
          setActive(0);
          if (e.target.value === '') onChange(null);
        }}
        // the list opens on a click, typing or ArrowDown; not on focus, so a field focused on arrival
        // (first field of a new record, as the reference) shows its teal underline without a list over the form
        onClick={() => {
          if (!disabled) setOpen(true);
        }}
        onBlur={() => {
          setOpen(false);
          setText(null);
        }}
        onKeyDown={onKey}
      />
      {/* V-04: a small teal triangle at the end of the underline (drawn with borders, as the reference) */}
      <span className="o-m2o__caret" aria-hidden="true" />
      {create && granted.has(create.permission) && dialog}
      {open && (
        <ul ref={list} id={listId} role="listbox" className="o-m2o__list" popover={floating ? 'manual' : undefined}>
          {options.map((o, i) => (
            // oxlint-disable-next-line jsx-a11y/click-events-have-key-events -- keyboard is on the input (combobox)
            <li
              key={o.value}
              id={`${listId}-${i}`}
              role="option"
              aria-selected={i === active}
              data-chosen={(value !== null && o.value === value.value) || undefined}
              className="o-m2o__option"
              onMouseDown={(e) => {
                e.preventDefault();
                pick(o);
              }}
            >
              {o.label}
            </li>
          ))}
          {!loading && options.length === 0 && <li role="presentation" className="o-m2o__empty">{hint ?? (create && !granted.has(create.permission) ? translate(create.help) : t('form.noResult'))}</li>}
          {/* a cell that takes a scanned code (onEnterText): one line says a barcode goes there, then Enter */}
          {onEnterText && <li role="presentation" className="o-m2o__empty o-m2o__hint">{t('form.scanHint')}</li>}
          {mayCreate && create && (
            // oxlint-disable-next-line jsx-a11y/click-events-have-key-events -- keyboard is on the input (combobox)
            <li
              id={`${listId}-${options.length}`}
              role="option"
              aria-selected={onCreate}
              className="o-m2o__option o-m2o__create"
              onMouseDown={(e) => e.preventDefault()}
              onClick={startCreate}
            >
              {create.labelNamed && query.trim() !== '' ? i18n.t(create.labelNamed as unknown as 'app.name', { name: query.trim() }) : translate(create.label)}
            </li>
          )}
        </ul>
      )}
    </div>
  );
}
