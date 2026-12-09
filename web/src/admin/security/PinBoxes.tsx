// Six boxes for a six-digit code (one-time-code style). Western digits 0-9 only: anything else typed or pasted is
// ignored (never Arabic-Indic digits, letters or spaces). A digit moves to the next box; Backspace in an empty box
// goes back and clears the one before; arrows move; pasting six digits fills them all; a numeric keyboard opens
// on phones (inputmode="numeric"). The value is a plain string of the digits typed so far (no gaps).
import { useEffect, useImperativeHandle, useRef, type ClipboardEvent, type KeyboardEvent, type Ref } from 'react';
import { useT } from './t';
import './security.css';

export const PIN_LENGTH = 6;

/** Only the ASCII digits of a text, at most PIN_LENGTH of them. */
export const asciiDigits = (s: string): string => s.replace(/[^0-9]/g, '').slice(0, PIN_LENGTH);

export interface PinBoxesHandle {
  /** Puts the cursor in the first empty box (or the last one when full). */
  focus(): void;
}

export function PinBoxes({
  value,
  onChange,
  disabled,
  invalid,
  label,
  describedBy,
  handleRef,
}: {
  value: string;
  onChange: (next: string) => void;
  disabled?: boolean;
  invalid?: boolean;
  /** Accessible name of the group (default: "Code PIN à 6 chiffres"). */
  label?: string;
  describedBy?: string;
  handleRef?: Ref<PinBoxesHandle>;
}) {
  const t = useT();
  const boxes = useRef<(HTMLInputElement | null)[]>([]);
  const focusAt = (i: number) => {
    const el = boxes.current[Math.max(0, Math.min(PIN_LENGTH - 1, i))];
    el?.focus();
    el?.select();
  };
  useImperativeHandle(handleRef, () => ({ focus: () => focusAt(value.length) }), [value.length]);

  // when the parent clears the value (a wrong code), the cursor goes back to the first box as soon as the boxes are enabled
  const prev = useRef(value);
  const wantFocus = useRef(false);
  useEffect(() => {
    if (prev.current.length > 0 && value.length === 0) wantFocus.current = true;
    prev.current = value;
    if (wantFocus.current && !disabled) {
      wantFocus.current = false;
      focusAt(0);
    }
  }, [value, disabled]);

  const typed = (i: number, raw: string) => {
    const d = asciiDigits(raw);
    if (d === '') return; // a letter, a space, an Arabic-Indic digit: nothing happens
    const at = Math.min(i, value.length);
    const next = asciiDigits(value.slice(0, at) + d + value.slice(at + d.length));
    onChange(next);
    focusAt(Math.min(at + d.length, PIN_LENGTH - 1));
  };

  const key = (i: number, e: KeyboardEvent<HTMLInputElement>) => {
    if (e.key === 'Backspace') {
      e.preventDefault();
      if (i < value.length) {
        onChange(value.slice(0, i) + value.slice(i + 1));
        focusAt(i);
      } else if (i > 0) {
        onChange(value.slice(0, i - 1));
        focusAt(i - 1);
      }
    } else if (e.key === 'Delete') {
      e.preventDefault();
      if (i < value.length) onChange(value.slice(0, i) + value.slice(i + 1));
    } else if (e.key === 'ArrowLeft') {
      e.preventDefault();
      focusAt(i - 1);
    } else if (e.key === 'ArrowRight') {
      e.preventDefault();
      focusAt(Math.min(i + 1, value.length));
    }
  };

  const paste = (e: ClipboardEvent<HTMLInputElement>) => {
    e.preventDefault();
    const d = asciiDigits(e.clipboardData.getData('text'));
    if (d === '') return;
    onChange(d);
    focusAt(Math.min(d.length, PIN_LENGTH - 1));
  };

  return (
    <div className="mo-pin" role="group" aria-label={label ?? t('pin.groupLabel')} aria-describedby={describedBy} data-invalid={invalid || undefined}>
      {Array.from({ length: PIN_LENGTH }, (_, i) => (
        <input
          key={i}
          ref={(el) => {
            boxes.current[i] = el;
          }}
          className="mo-pin__box"
          type="password"
          inputMode="numeric"
          pattern="[0-9]*"
          autoComplete="off"
          enterKeyHint="done"
          maxLength={PIN_LENGTH}
          size={1}
          aria-label={t('pin.digit', { n: i + 1, total: PIN_LENGTH })}
          aria-invalid={invalid || undefined}
          disabled={disabled}
          value={value[i] ?? ''}
          onChange={(e) => typed(i, e.target.value)}
          onKeyDown={(e) => key(i, e)}
          onPaste={paste}
          onFocus={(e) => e.currentTarget.select()}
        />
      ))}
    </div>
  );
}
