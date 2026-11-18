// Field widgets (plan W11): char, text, many2one, date, money, selection, boolean, tags.
// Each one: label + value; read-only shows text; invalid shows the reason under the field.
import { useId } from 'react';
import { useTranslation } from 'react-i18next';
import { Money } from '../../i18n/Money';
import { useLabel } from '../../shell/context';
import { CloseIcon } from '../icons';
import { formatDateValue } from '../list/widgets';
import { DateInput } from './DateInput';
import { Many2One } from './Many2One';
import type { FieldDef, Option } from './types';

export function FieldRow<D, R>({
  def,
  draft,
  rec,
  editable,
  error,
  onChange,
  focusOnArrival = false,
}: {
  def: FieldDef<D, R>;
  draft: D;
  rec: R | null;
  editable: boolean;
  error?: string | undefined;
  onChange: (d: D) => void;
  /** Focus the field once when the screen opens (many2one only today: the first field of a new record). */
  focusOnArrival?: boolean;
}) {
  const { t } = useTranslation('views');
  const label = useLabel();
  const id = useId();
  const value = def.get(draft, rec);
  const readOnly = !editable || !def.set || (def.readOnly?.(rec) ?? false) || def.stub === true;
  const set = (v: unknown) => def.set && onChange(def.set(draft, v));
  const hint = def.useHint?.(draft, rec);
  const suffix = def.suffix?.(draft, rec) ?? null;
  const name = label(def.labelKey);

  return (
    <div className="o-field" data-field={def.id} data-readonly={readOnly || undefined} data-stub={def.stub || undefined}>
      <label className="o-field__label" htmlFor={id}>
        {name}
      </label>
      <div className="o-field__value">
        <Widget def={def} id={id} name={name} value={value} readOnly={readOnly} locked={!editable} invalid={Boolean(error)} onChange={set} focusOnArrival={focusOnArrival && !readOnly} />
        {suffix && <span className="o-field__suffix">{suffix}</span>}
        {hint && <div className={def.hintStyle === 'note' ? 'o-field__hint o-field__hint--note' : 'o-field__hint'}>{hint}</div>}
        {error && (
          <div className="o-field__error" role="alert">
            {t(`form.${error}` as 'form.required')}
          </div>
        )}
      </div>
    </div>
  );
}

function Widget<D, R>({
  def,
  id,
  name,
  value,
  readOnly,
  locked,
  invalid,
  onChange,
  focusOnArrival,
}: {
  def: FieldDef<D, R>;
  id: string;
  name: string;
  value: unknown;
  readOnly: boolean;
  /** The whole record is read-only (V-03-cancelled: many2one values then read as teal links). */
  locked: boolean;
  invalid: boolean;
  onChange: (v: unknown) => void;
  focusOnArrival: boolean;
}) {
  const label = useLabel();
  const { t } = useTranslation('views');
  const options = def.useOptions?.() ?? [];
  const placeholder = def.placeholderKey ? label(def.placeholderKey) : undefined;
  const common = { id, 'aria-invalid': invalid || undefined, 'aria-required': def.required || undefined };

  switch (def.widget) {
    case 'many2one': {
      const v = (value as Option | null) ?? null;
      if (readOnly || !def.source)
        return (
          <span className={locked ? 'o-field__text o-field__text--link' : 'o-field__text'} id={id}>
            {v?.label ?? ''}
          </span>
        );
      return <Many2One id={id} label={name} value={v} onChange={onChange} source={def.source} placeholder={placeholder} invalid={invalid} required={def.required} focusOnArrival={focusOnArrival} />;
    }
    case 'date': {
      const v = typeof value === 'string' ? value : '';
      if (readOnly) return <span className="o-field__text" id={id} dir="ltr">{v ? formatDateValue(v) : ''}</span>;
      return <DateInput id={id} value={v || null} onChange={onChange} invalid={invalid} required={def.required} />;
    }
    case 'money': {
      if (readOnly) return typeof value === 'number' ? <Money centimes={value} /> : <span className="o-field__text" id={id} />;
      return <input {...common} className="o-field__input" inputMode="decimal" value={typeof value === 'string' ? value : ''} onChange={(e) => onChange(e.target.value)} />;
    }
    case 'selection': {
      const v = typeof value === 'string' ? value : '';
      if (readOnly) return <span className="o-field__text" id={id}>{options.find((o) => o.value === v)?.label ?? ''}</span>;
      return (
        <select {...common} className="o-field__input" value={v} onChange={(e) => onChange(e.target.value || null)}>
          <option value="" />
          {options.map((o) => (
            <option key={o.value} value={o.value}>
              {o.label}
            </option>
          ))}
        </select>
      );
    }
    case 'boolean':
      return <input {...common} type="checkbox" className="o-check" checked={value === true} disabled={readOnly} onChange={(e) => onChange(e.target.checked)} />;
    case 'tags': {
      const v = Array.isArray(value) ? (value as string[]) : [];
      return (
        <div className="o-tags" id={id}>
          {v.map((tag) => (
            <span key={tag} className="o-tag">
              {options.find((o) => o.value === tag)?.label ?? tag}
              {!readOnly && (
                <button type="button" className="o-tag__remove" aria-label={t('form.removeTag', { tag })} onClick={() => onChange(v.filter((x) => x !== tag))}>
                  <CloseIcon />
                </button>
              )}
            </span>
          ))}
          {!readOnly && (
            <select className="o-field__input o-tags__add" aria-label={t('form.addTag')} value="" onChange={(e) => e.target.value && onChange([...v, e.target.value])}>
              <option value="" />
              {options
                .filter((o) => !v.includes(o.value))
                .map((o) => (
                  <option key={o.value} value={o.value}>
                    {o.label}
                  </option>
                ))}
            </select>
          )}
        </div>
      );
    }
    case 'text': {
      const v = typeof value === 'string' ? value : '';
      if (readOnly) return <span className="o-field__text" id={id}>{v}</span>;
      return <textarea {...common} className="o-field__input o-field__textarea" value={v} placeholder={placeholder} onChange={(e) => onChange(e.target.value)} />;
    }
    case 'char': {
      const v = typeof value === 'string' ? value : '';
      if (readOnly) return <span className="o-field__text" id={id}>{v}</span>;
      return <input {...common} className="o-field__input" value={v} placeholder={placeholder} onChange={(e) => onChange(e.target.value)} />;
    }
  }
}
