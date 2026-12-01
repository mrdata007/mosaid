// Our own date field (plan W-D4b §5): a text input that always shows dd/mm/yyyy, whatever Windows or the
// browser is set to; strict parsing on blur / Enter (also d/m/yy and ddmmyyyy); the value stays ISO
// yyyy-mm-dd. An invalid date is refused (the value is not changed, the field says why). The calendar
// popover comes when the cataloguer has measured the reference one; until then typing only.
// G2 (2026-12-01): it also replaces every browser <input type="date"> (those showed mm/dd/yyyy on an English
// Windows): `name` adds a hidden input carrying the ISO value for a <form> read with FormData, `formatHint`
// shows "jj/mm/aaaa" where an empty box would say nothing.
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { dateText, parseDateText } from './parse';

const EMPTY = '—';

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
}) {
  const { t } = useTranslation('views');
  const [text, setText] = useState<string | null>(null); // null = not being typed: show the value
  const [bad, setBad] = useState(false);
  const shown = text ?? dateText(value);

  const commit = () => {
    if (text === null) return;
    const parsed = parseDateText(text);
    if (parsed === 'invalid') {
      setBad(true);
      return;
    }
    setBad(false);
    setText(null);
    if (parsed !== value) onChange(parsed);
  };

  return (
    <>
      <input
        id={id}
        className="o-field__input"
        type="text"
        inputMode="numeric"
        autoComplete="off"
        dir="ltr"
        placeholder={formatHint ? t('form.datePlaceholder') : EMPTY}
        disabled={disabled}
        aria-label={ariaLabel}
        aria-invalid={invalid || bad || undefined}
        aria-required={required || undefined}
        aria-describedby={[bad ? `${id}-bad` : undefined, describedBy].filter(Boolean).join(' ') || undefined}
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
          }
        }}
      />
      {name !== undefined && <input type="hidden" name={name} value={value ?? ''} />}
      {bad && (
        <div className="o-field__error" id={`${id}-bad`} role="alert">
          {t('form.invalidDate')}
        </div>
      )}
    </>
  );
}
