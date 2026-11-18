// Many2one: a text box that searches as you type and offers the matching records in a list
// (catalogue V-04: "Tapez pour trouver un client...", teal caret). Arrow keys move, Enter picks, Esc closes.
import { useId, useState, type KeyboardEvent } from 'react';
import { useTranslation } from 'react-i18next';
import { CaretDownIcon } from '../icons';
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
}: {
  id: string;
  value: Option | null;
  onChange: (o: Option | null) => void;
  source: Many2OneSource;
  placeholder?: string;
  invalid?: boolean;
  required?: boolean;
  label?: string;
}) {
  const { t } = useTranslation('views');
  const [text, setText] = useState<string | null>(null); // null = not typing: show the value
  const [open, setOpen] = useState(false);
  const [active, setActive] = useState(0);
  const query = text ?? '';
  const { options, loading } = source.useOptions(open ? query : '');
  const listId = useId();

  const pick = (o: Option) => {
    onChange(o);
    setText(null);
    setOpen(false);
  };

  function onKey(e: KeyboardEvent<HTMLInputElement>) {
    if (e.key === 'ArrowDown') {
      e.preventDefault();
      if (!open) setOpen(true);
      else setActive((active + 1) % Math.max(1, options.length));
    } else if (e.key === 'ArrowUp' && open) {
      e.preventDefault();
      setActive((active - 1 + options.length) % Math.max(1, options.length));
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
        id={id}
        className="o-field__input"
        role="combobox"
        aria-label={label}
        aria-expanded={open}
        aria-controls={listId}
        aria-autocomplete="list"
        aria-invalid={invalid || undefined}
        aria-required={required || undefined}
        aria-activedescendant={open && options[active] ? `${listId}-${active}` : undefined}
        autoComplete="off"
        placeholder={placeholder}
        value={text ?? value?.label ?? ''}
        onChange={(e) => {
          setText(e.target.value);
          setOpen(true);
          setActive(0);
          if (e.target.value === '') onChange(null);
        }}
        onFocus={() => setOpen(true)}
        onBlur={() => {
          setOpen(false);
          setText(null);
        }}
        onKeyDown={onKey}
      />
      <CaretDownIcon className="o-m2o__caret" />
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
          {!loading && options.length === 0 && <li className="o-m2o__empty">{t('form.noResult')}</li>}
        </ul>
      )}
    </div>
  );
}
