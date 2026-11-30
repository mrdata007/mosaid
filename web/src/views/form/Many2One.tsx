// Many2one: a text box that searches as you type and offers the matching records in a list
// (catalogue V-04: "Tapez pour trouver un client...", teal caret). Arrow keys move, Enter picks, Esc closes.
import { useEffect, useId, useRef, useState, type KeyboardEvent } from 'react';
import { useTranslation } from 'react-i18next';
import { useLabel, usePermissions } from '../../shell/context';
import type { Many2OneSource, Option } from './types';

export function Many2One({
  id,
  value,
  onChange,
  source,
  placeholder,
  invalid,
  required,
  label,
  focusOnArrival = false,
  onEnterText,
}: {
  id: string;
  value: Option | null;
  onChange: (o: Option | null) => void;
  source: Many2OneSource;
  placeholder?: string;
  invalid?: boolean;
  required?: boolean;
  label?: string;
  focusOnArrival?: boolean;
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

  function onKey(e: KeyboardEvent<HTMLInputElement>) {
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
    <div className="o-m2o">
      <input
        ref={input}
        id={id}
        className="o-field__input"
        role="combobox"
        aria-label={label}
        aria-expanded={open}
        aria-controls={listId}
        aria-autocomplete="list"
        aria-invalid={invalid || undefined}
        aria-required={required || undefined}
        aria-activedescendant={open && (options[active] || onCreate) ? `${listId}-${active}` : undefined}
        autoComplete="off"
        placeholder={placeholder}
        value={text ?? value?.label ?? ''}
        onChange={(e) => {
          setText(e.target.value);
          setOpen(true);
          setActive(0);
          if (e.target.value === '') onChange(null);
        }}
        // the list opens on a click, typing or ArrowDown; not on focus, so a field focused on arrival
        // (first field of a new record, as the reference) shows its teal underline without a list over the form
        onClick={() => setOpen(true)}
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
        <ul id={listId} role="listbox" className="o-m2o__list">
          {options.map((o, i) => (
            // oxlint-disable-next-line jsx-a11y/click-events-have-key-events -- keyboard is on the input (combobox)
            <li
              key={o.value}
              id={`${listId}-${i}`}
              role="option"
              aria-selected={i === active}
              className="o-m2o__option"
              onMouseDown={(e) => {
                e.preventDefault();
                pick(o);
              }}
            >
              {o.label}
            </li>
          ))}
          {!loading && options.length === 0 && <li className="o-m2o__empty">{hint ?? (create && !granted.has(create.permission) ? translate(create.help) : t('form.noResult'))}</li>}
          {/* a cell that takes a scanned code (onEnterText): one line says a barcode goes there, then Enter */}
          {onEnterText && <li className="o-m2o__empty o-m2o__hint">{t('form.scanHint')}</li>}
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
              {translate(create.label)}
            </li>
          )}
        </ul>
      )}
    </div>
  );
}
