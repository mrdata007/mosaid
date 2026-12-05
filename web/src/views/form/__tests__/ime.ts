// Test helper (#366 / #374): type into an input the way an Android Arabic keyboard does. The browser fires
// compositionstart, then input events carrying the pre-edit text, then compositionend. The field must keep exactly
// the text it is given until the composition is committed: rewriting the value of a controlled input while the
// IME composes is what doubled the phone (`0612345678` -> `06123456780612345678`).
import { fireEvent } from '@testing-library/react';
import { expect } from 'vitest';

/** Arabic-Indic digits of 0612345678. */
export const PHONE_AR = '٠٦١٢٣٤٥٦٧٨';

/**
 * Compose `steps` (each one the whole pre-edit text at that moment) and commit. After every step the DOM value must
 * be exactly the step text: a handler that rewrote the value while composing would show here (React puts the
 * rewritten value back into the field).
 */
export function compose(input: HTMLElement, steps: string[]): void {
  fireEvent.compositionStart(input);
  for (const text of steps) {
    fireEvent.change(input, { target: { value: text } });
    expect((input as HTMLInputElement).value).toBe(text);
  }
  fireEvent.compositionEnd(input);
  expect((input as HTMLInputElement).value).toBe(steps[steps.length - 1]);
}

/** Replace the whole content of the field in one change (a select-all + paste, or clearing it). */
export function setValue(input: HTMLElement, text: string): void {
  fireEvent.change(input, { target: { value: text } });
}
