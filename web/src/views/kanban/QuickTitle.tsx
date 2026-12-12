import { useId, useState } from 'react';
import { useLabel } from '../../shell/context';
import './quick-title.css';

/** A board's quick-create title. Show the field error in the app language, even on a foreign-language browser. */
export function QuickTitle({ label, placeholder, value, onChange }: {
  label: string;
  placeholder: string;
  value: string;
  onChange: (value: string) => void;
}) {
  const text = useLabel();
  const id = useId();
  const [invalid, setInvalid] = useState(false);
  return (
    <div className="o-quick-title">
      <label htmlFor={id}>{label}</label>
      <input
        id={id}
        className="o-field__input"
        autoFocus
        required
        pattern=".*\S.*"
        aria-invalid={invalid || undefined}
        aria-describedby={invalid ? id + '-error' : undefined}
        placeholder={placeholder}
        value={value}
        onInvalid={(event) => {
          event.preventDefault();
          setInvalid(true);
          event.currentTarget.focus();
        }}
        onChange={(event) => {
          if (event.currentTarget.validity.valid) setInvalid(false);
          onChange(event.currentTarget.value);
        }}
      />
      {invalid && <span className="o-field__error" id={id + '-error'} role="alert">{text('views:form.required')}</span>}
    </div>
  );
}
