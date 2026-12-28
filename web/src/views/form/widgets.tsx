// Field widgets (plan W11): char, text, many2one, date, money, selection, boolean, tags.
// Each one: label + value; read-only shows text; invalid shows the reason under the field.
import { Fragment, useId, useState, type ComponentProps } from 'react';
import { Link } from 'react-router';
import { useTranslation } from 'react-i18next';
import { formatNumber2, formatPhone } from '../../i18n/format';
import { Money } from '../../i18n/Money';
import { apiBase } from '../../api/transport';
import { grantedRecordPath } from '../../apps/record-links';
import { useLabel, usePermissions, useShellConfig } from '../../shell/context';
import { ArrowRightIcon, CloseIcon } from '../icons';
import { formatDateValue } from '../list/widgets';
import { InfoHint } from '../info/InfoHint';
import { showStubs } from '../replica';
import { DateInput } from './DateInput';
import { FilePicker } from './FilePicker';
import { parseMoney } from './parse';
import { Many2One } from './Many2One';
import type { FieldDef, Option } from './types';
import './m2o-link.css';

export function FieldRow<D, R>({
  def,
  draft,
  rec,
  editable,
  error,
  blocked = false,
  onChange,
  focusOnArrival = false,
}: {
  def: FieldDef<D, R>;
  draft: D;
  rec: R | null;
  editable: boolean;
  error?: string | undefined;
  /**
   * The save is blocked on this field but its own line says why (a key "<id>!" in the form's errors, e.g. the legal ids
   * of a partner): the field is marked invalid and that line is drawn as the error (FW4, MOS-UI-003).
   */
  blocked?: boolean;
  onChange: (d: D) => void;
  /** Focus the field once when the screen opens (many2one only today: the first field of a new record). */
  focusOnArrival?: boolean;
}) {
  const { t } = useTranslation('views');
  const label = useLabel();
  const id = useId();
  const granted = usePermissions();
  const value = def.get(draft, rec);
  const readOnly = !editable || !def.set || (def.readOnly?.(rec) ?? false) || def.stub === true || !(def.editNeeds ?? []).every((c) => granted.has(c));
  const set = (v: unknown) => def.set && onChange(def.set(draft, v));
  const hint = def.useHint?.(draft, rec);
  const gone = def.useHidden?.(draft, rec) ?? false;
  const suffix = def.suffix?.(draft, rec) ?? null;
  const name = label(def.labelKey);
  // FW4 (MOS-UI-003): an invalid field says so to assistive tech (aria-invalid) and its messages are linked to it
  const invalid = Boolean(error) || blocked;
  const hintId = `${id}-hint`;
  const errorId = `${id}-error`;
  const useOwnError = typeof def.ownErrorText === 'function' ? def.ownErrorText(draft, rec) : def.ownErrorText === true;
  const suppressGenericError = useOwnError && error === 'invalidNumber' && Boolean(hint);
  const hintIsError = (blocked && !error && Boolean(hint)) || suppressGenericError;
  const showError = Boolean(error) && !suppressGenericError;
  // Ali 2026-12-17: a hint lives behind the "i" next to the label; it stays written under the field while the field is
  // invalid (error or blocked: it may be the reason) or when the field asks for it (FieldDef.hintAlways).
  const hintInPopup = Boolean(hint) && !invalid && def.hintAlways !== true;
  const describedBy = [hint ? hintId : null, showError ? errorId : null].filter(Boolean).join(' ') || undefined;

  if (gone) return null;
  return (
    <div className="o-field" data-field={def.id} data-readonly={readOnly || undefined} data-stub={def.stub || undefined}>
      {hintInPopup ? (
        <div className="o-field__head">
          <FieldLabel id={id} name={name} required={def.required === true && !readOnly} />
          <InfoHint label={name} id={hintId} className={def.hintStyle === 'note' ? 'o-field__info o-field__info--note' : 'o-field__info'}>
            {def.hintStyle === 'note' ? hint : <BidiLines text={hint!} />}
          </InfoHint>
        </div>
      ) : (
        <FieldLabel id={id} name={name} required={def.required === true && !readOnly} />
      )}
      <div className="o-field__value">
        <Widget def={def} draft={draft} rec={rec} id={id} name={name} value={value} readOnly={readOnly} locked={!editable} invalid={invalid} describedBy={describedBy} onChange={set} focusOnArrival={focusOnArrival && !readOnly} />
        {suffix && <span className="o-field__suffix" data-sign={['%', '‰', 'DH'].includes(suffix) || undefined}>{suffix}</span>}
        {hint && !hintInPopup && (
          <div id={hintId} className={hintIsError ? 'o-field__error' : def.hintStyle === 'note' ? 'o-field__hint o-field__hint--note' : 'o-field__hint'} role={hintIsError ? 'alert' : undefined}>
            {hintIsError || def.hintStyle === 'note' ? hint : <BidiLines text={hint} />}
          </div>
        )}
        {showError && (
          <div id={errorId} className="o-field__error" role="alert">
            {t(`form.${error}` as 'form.required')}
          </div>
        )}
      </div>
    </div>
  );
}

function FieldLabel({ id, name, required }: { id: string; name: string; required: boolean }) {
  return (
    <label className="o-field__label" htmlFor={id}>
      {name}
      {required && <span className="o-field__required" aria-hidden="true" />}
    </label>
  );
}

function Widget<D, R>({
  def,
  draft,
  rec,
  id,
  name,
  value,
  readOnly,
  locked,
  invalid,
  describedBy,
  onChange,
  focusOnArrival,
}: {
  def: FieldDef<D, R>;
  draft: D;
  rec: R | null;
  id: string;
  name: string;
  value: unknown;
  readOnly: boolean;
  /** The whole record is read-only (V-03-cancelled: many2one values then read as teal links). */
  locked: boolean;
  invalid: boolean;
  describedBy: string | undefined;
  onChange: (v: unknown) => void;
  focusOnArrival: boolean;
}) {
  const label = useLabel();
  const { t } = useTranslation('views');
  const options = def.useOptions?.(draft) ?? [];
  const placeholder = def.placeholderKey ? label(def.placeholderKey) : undefined;
  const common = { id, 'aria-invalid': invalid || undefined, 'aria-required': def.required || undefined, 'aria-describedby': describedBy };
  const typing = { inputMode: def.inputMode, maxLength: def.maxLength };

  switch (def.widget) {
    case 'many2one':
      return <Many2OneField def={def} rec={rec} id={id} name={name} value={(value as Option | null) ?? null} readOnly={readOnly} locked={locked} invalid={invalid} describedBy={describedBy} onChange={onChange} placeholder={placeholder} focusOnArrival={focusOnArrival} />;
    case 'date': {
      const v = typeof value === 'string' ? value : '';
      if (readOnly) return <span className="o-field__text" id={id} dir="ltr">{v ? formatDateValue(v) : '—'}</span>;
      return <DateInput id={id} value={v || null} onChange={onChange} invalid={invalid} required={def.required} describedBy={describedBy} stops="form" />;
    }
    case 'file':
      if (readOnly) {
        if (typeof value === 'string') {
          return <a id={id} href={`${apiBase()}/v1/files/${encodeURIComponent(value)}`} target="_blank" rel="noopener">{name}</a>;
        }
        return <span id={id} className="o-field__text">{value instanceof File ? value.name : ''}</span>;
      }
      // G2: our French / Arabic picker (the browser's said "Choose File / No file chosen"); the name shows beside it
      return <FilePicker id={id} accept={def.accept} invalid={invalid} required={def.required} fileName={value instanceof File ? value.name : null} onChange={(e) => onChange(e.target.files?.[0] ?? null)} />;
    case 'money': {
      if (readOnly) {
        // a number from the record, or the draft's typed text (a field editable for others, read-only here)
        const centimes = typeof value === 'number' ? value : typeof value === 'string' ? parseMoney(value) : null;
        return centimes !== null ? <Money centimes={centimes} /> : <span className="o-field__text" id={id} />;
      }
      return <MoneyInput {...common} className="o-field__input" value={typeof value === 'string' ? value : ''} onText={onChange} />;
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
          {v.map((tag, index) => {
            const name = options.find((o) => o.value === tag)?.label ?? tag;
            const text = /^[\da-f]{8}-(?:[\da-f]{4}-){3}[\da-f]{12}$/i.test(name)
              ? t('form.unnamedTag', { position: index + 1 })
              : name;
            return (
              <span key={tag} className="o-tag">
                <bdi>{text}</bdi>
                {!readOnly && (
                  <button type="button" className="o-tag__remove" aria-label={t('form.removeTag', { tag: text })} onClick={() => onChange(v.filter((x) => x !== tag))}>
                    <CloseIcon />
                  </button>
                )}
              </span>
            );
          })}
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
      if (readOnly) return <span className="o-field__text" id={id} dir="auto">{v}</span>;
      return <textarea {...common} dir="auto" className="o-field__input o-field__textarea" value={v} placeholder={placeholder} onChange={(e) => onChange(e.target.value)} />;
    }
    case 'phone': {
      const phone = typeof value === 'string' ? value : '';
      if (readOnly) return <bdi className="o-field__text" id={id} dir="ltr">{formatPhone(phone)}</bdi>;
      return <input {...common} className="o-field__input" type="tel" dir="ltr" value={phone} onChange={(e) => onChange(e.target.value)} />;
    }
    case 'char': {
      const v = typeof value === 'string' ? value : '';
      if (def.id === 'phone') return readOnly
        ? <bdi className="o-field__text" dir="ltr" id={id}>{v}</bdi>
        : <input {...common} type="tel" dir="ltr" className="o-field__input" value={v} placeholder={placeholder} onChange={(e) => onChange(e.target.value)} />;
      // dir="auto": a Latin value typed in an Arabic page ("20 Rue Client") keeps its own order
      if (readOnly) return <span className="o-field__text" id={id} dir="auto">{v}</span>;
      return <input {...common} {...typing} dir="auto" className="o-field__input" value={v} placeholder={placeholder} onChange={(e) => onChange(e.target.value)} />;
    }
  }
}

/**
 * The path a many2one value opens (FieldDef.opens, audit L1): a record kind goes through the central map and the
 * person's rights (no link when the target app or action is not granted); a path function is taken as given.
 */
export function useOpensPath<D, R>(def: FieldDef<D, R>, value: Option | null, rec: R | null): string | null {
  const { apps } = useShellConfig();
  const granted = usePermissions();
  if (!def.opens || !value || !value.value) return null;
  return typeof def.opens === 'function' ? def.opens(value, rec) : grantedRecordPath(apps, granted, def.opens, value.value);
}

function Many2OneField<D, R>({
  def,
  rec,
  id,
  name,
  value,
  readOnly,
  locked,
  invalid,
  describedBy,
  onChange,
  placeholder,
  focusOnArrival,
}: {
  def: FieldDef<D, R>;
  rec: R | null;
  id: string;
  name: string;
  value: Option | null;
  readOnly: boolean;
  locked: boolean;
  invalid: boolean;
  describedBy: string | undefined;
  onChange: (v: unknown) => void;
  placeholder: string | undefined;
  focusOnArrival: boolean;
}) {
  const { t } = useTranslation('views');
  const to = useOpensPath(def, value, rec);
  if (readOnly || !def.source) {
    if (to)
      return (
        <Link className="o-field__text o-field__text--link" id={id} to={to}>
          {value?.label ?? ''}
        </Link>
      );
    // nothing to open: it reads as a value, not as a link (the replica keeps the reference's link colour)
    return (
      <span className={locked && showStubs() ? 'o-field__text o-field__text--link' : 'o-field__text'} id={id}>
        {value?.label ?? ''}
      </span>
    );
  }
  return (
    <div className="o-m2o-row">
      <Many2One id={id} label={name} value={value} onChange={onChange} source={def.source} placeholder={placeholder} invalid={invalid} describedBy={describedBy} required={def.required} focusOnArrival={focusOnArrival} />
      {/* G7: not a Tab stop (as the reference's internal link): Tab goes from the picker to the next field */}
      {to && (
        <Link className="o-m2o__open" to={to} tabIndex={-1} aria-label={t('form.openRecord', { name: value?.label ?? '' })} title={t('form.openRecord', { name: value?.label ?? '' })}>
          <ArrowRightIcon />
        </Link>
      )}
    </div>
  );
}

/**
 * UI sweep A (2026-12-11): an amount box shows "1 481 481,47" like the read-only figure while it is not being edited, and
 * the raw typed text while it has the focus. The draft value (what is sent) is always the raw text, never the grouped one.
 */
export function MoneyInput({ value, onText, ...rest }: Omit<ComponentProps<'input'>, 'value' | 'onChange'> & { value: string; onText: (v: string) => void }) {
  const [focused, setFocused] = useState(false);
  const cents = parseMoney(value);
  const shown = focused || cents === null ? value : formatNumber2(cents / 100);
  return (
    <input
      {...rest}
      inputMode="decimal"
      value={shown}
      onFocus={() => setFocused(true)}
      onBlur={() => setFocused(false)}
      onChange={(e) => onText(e.target.value)}
    />
  );
}

/**
 * Text typed by a person (a customer's address: "20 Rue Client\nCasablanca"), one <bdi> per line: each line takes its
 * own direction, so Latin text with a leading number reads in order inside an Arabic page ("20 Rue Client", not
 * "Rue Client 20") while the block keeps the page's side.
 */
function BidiLines({ text }: { text: string }) {
  return (
    <>
      {text.split('\n').map((line, i) => (
        <Fragment key={i}>
          {i > 0 && '\n'}
          <bdi>{line}</bdi>
        </Fragment>
      ))}
    </>
  );
}
