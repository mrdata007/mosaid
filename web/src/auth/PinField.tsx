// A 6-digit PIN input. Value lives in the parent's state only; the input has no `name`, so even a
// native form submit could not put it in a URL. Digits only, masked, no autofill / password manager.
import { useId, type Ref } from 'react';
import { normalizeDigits } from '../views/form/parse';

export const PIN_LENGTH = 6;

export function PinField({
  label,
  value,
  onChange,
  invalid = false,
  inputRef,
  autoFocus = false,
}: {
  label: string;
  value: string;
  onChange: (v: string) => void;
  invalid?: boolean;
  inputRef?: Ref<HTMLInputElement>;
  autoFocus?: boolean;
}) {
  const id = useId();
  return (
    <div className="mo-auth__field">
      <label htmlFor={id}>{label}</label>
      <input
        id={id}
        ref={inputRef}
        className="mo-auth__pin"
        type="password"
        inputMode="numeric"
        autoComplete="off"
        maxLength={PIN_LENGTH}
        pattern="[0-9]*"
        aria-invalid={invalid}
        // oxlint-disable-next-line jsx-a11y/no-autofocus -- the PIN is the only thing on the card
        autoFocus={autoFocus}
        value={value}
        onChange={(e) => onChange(normalizeDigits(e.target.value).replace(/\D/g, '').slice(0, PIN_LENGTH))}
      />
    </div>
  );
}
