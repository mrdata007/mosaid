import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import '../i18n';
import { Dialog } from '../views/dialog/Dialog';
import { guardOpenSelectKeys } from './open-select-keys';

// jsdom has no styled list: the test says whether it is open.
let open = false;
let stop: () => void;
beforeEach(() => {
  open = false;
  const matches = Element.prototype.matches;
  vi.spyOn(Element.prototype, 'matches').mockImplementation(function (this: Element, s: string) {
    return s === ':open' ? open && this.tagName === 'SELECT' : matches.call(this, s);
  });
  stop = guardOpenSelectKeys();
});
afterEach(() => {
  stop();
  cleanup();
  vi.restoreAllMocks();
});

function setup() {
  const onClose = vi.fn();
  render(
    <Dialog title="Fiche" buttons={[]} onClose={onClose}>
      <select aria-label="Type"><option>A</option><option>B</option></select>
      <input aria-label="Nom" />
    </Dialog>,
  );
  return onClose;
}

it('Escape in an open list is left to the browser: the dialog stays', () => {
  const onClose = setup();
  open = true;
  // true: nobody cancelled the key, so the browser closes the list
  expect(fireEvent.keyDown(screen.getByRole('option', { name: 'B' }), { key: 'Escape' })).toBe(true);
  expect(onClose).not.toHaveBeenCalled();
  open = false;
  fireEvent.keyDown(screen.getByRole('combobox', { name: 'Type' }), { key: 'Escape' });
  expect(onClose).toHaveBeenCalledTimes(1);
});

it('a list open elsewhere does not take the keys of another field', () => {
  const onClose = setup();
  open = true;
  fireEvent.keyDown(screen.getByRole('textbox', { name: 'Nom' }), { key: 'Escape' });
  expect(onClose).toHaveBeenCalledTimes(1);
});
