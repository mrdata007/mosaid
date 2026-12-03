// Our own month picker (W4-8): localized month dropdown (FR/AR) + 4-digit year input, replacing the browser's
// <input type="month"> (which follows Windows language and varies by browser). Value is ISO "yyyy-mm" or "".
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import './month-input.css';

const MONTHS = ['01', '02', '03', '04', '05', '06', '07', '08', '09', '10', '11', '12'] as const;
const YEAR_MIN = 1900;
const YEAR_MAX = 2999;

function normalizeYear(raw: string): string | null {
  const s = raw.trim().replace(/[٠-٩۰-۹]/g, (c) => String(c.charCodeAt(0) & 0xf));
  if (!/^\d{4}$/.test(s)) return null;
  const y = Number(s);
  return y >= YEAR_MIN && y <= YEAR_MAX ? s : null;
}

export function MonthInput({
  id,
  value,
  onChange,
  invalid = false,
  required,
  disabled,
}: {
  id: string;
  value: string;
  onChange: (ym: string) => void;
  invalid?: boolean | undefined;
  required?: boolean | undefined;
  disabled?: boolean | undefined;
}) {
  const { t } = useTranslation('views');
  const m = /^(\d{4})-(0[1-9]|1[0-2])$/.exec(value);
  const [localMonth, setLocalMonth] = useState(() => (m ? m[2]! : '01'));
  const [yearText, setYearText] = useState<string | null>(null);
  const shownMonth = m ? m[2]! : localMonth;
  const shownYear = yearText ?? (m ? m[1]! : '');
  const yearInvalid = invalid || (yearText !== null && normalizeYear(yearText) === null);

  return (
    <div className="o-month">
      <select
        id={id}
        className="o-field__input o-month__select"
        disabled={disabled}
        aria-invalid={invalid || undefined}
        aria-required={required || undefined}
        value={shownMonth}
        onChange={(e) => {
          const mm = e.target.value;
          setLocalMonth(mm);
          const y = normalizeYear(shownYear);
          onChange(y ? `${y}-${mm}` : '');
        }}
      >
        {MONTHS.map((mm) => (
          <option key={mm} value={mm}>
            {t(`form.months.${Number(mm)}` as 'form.months.1')}
          </option>
        ))}
      </select>
      <input
        type="text"
        inputMode="numeric"
        autoComplete="off"
        dir="ltr"
        maxLength={4}
        className="o-field__input o-month__year"
        disabled={disabled}
        aria-label={t('form.year')}
        aria-invalid={yearInvalid || undefined}
        aria-required={required || undefined}
        value={shownYear}
        onChange={(e) => {
          const raw = e.target.value;
          setYearText(raw);
          const y = normalizeYear(raw);
          onChange(y ? `${y}-${shownMonth}` : '');
        }}
        onBlur={() => {
          if (yearText !== null && normalizeYear(yearText) !== null) setYearText(null);
        }}
      />
    </div>
  );
}
