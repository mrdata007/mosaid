// Our own date field (plan W-D4b §5): a text input that always shows dd/mm/yyyy, whatever Windows or the
// browser is set to; strict parsing on blur / Enter (also d/m/yy and ddmmyyyy); the value stays ISO
// yyyy-mm-dd. An invalid date is refused (the value is not changed, the field says why). The calendar
// popover comes when the cataloguer has measured the reference one; until then typing only.
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { dateText, parseDateText } from './parse';

const EMPTY = '—';

export function DateInput({
  id,
  value,
  onChange,
  invalid,
  required,
}: {
  id: string;
  value: string | null;
  onChange: (iso: string | null) => void;
  invalid: boolean;
  required?: boolean | undefined;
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
        placeholder={EMPTY}
        aria-invalid={invalid || bad || undefined}
        aria-required={required || undefined}
        aria-describedby={bad ? `${id}-bad` : undefined}
        value={shown}
        onChange={(e) => {
          setText(e.target.value);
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
      {bad && (
        <div className="o-field__error" id={`${id}-bad`} role="alert">
          {t('form.invalidDate')}
        </div>
      )}
    </>
  );
}
