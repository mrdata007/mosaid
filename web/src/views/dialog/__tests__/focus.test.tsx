import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { expect, it, vi } from 'vitest';
import '../../../i18n';
import { Dialog } from '../Dialog';

it('contains focus while loading, when controls change and on close', async () => {
  const close = vi.fn();
  const opener = document.createElement('button');
  document.body.append(opener);
  opener.focus();
  const modal = (ready: boolean) => (
    <Dialog title="Commande" onClose={close} buttons={[]}>
      <input disabled />
      <div hidden><button>Hidden</button></div>
      <input type="hidden" />
      {ready && <input aria-label="Nom" />}
    </Dialog>
  );
  const view = render(modal(false));
  const dialog = screen.getByRole('dialog', { name: 'Commande' });
  expect(document.activeElement).toBe(dialog);
  view.rerender(modal(true));
  const input = screen.getByRole('textbox', { name: 'Nom' });
  await waitFor(() => expect(document.activeElement).toBe(input));
  fireEvent.keyDown(input, { key: 'Tab' });
  expect(document.activeElement).toBe(dialog.querySelector('.o-dialog__close'));
  fireEvent.keyDown(document.activeElement!, { key: 'Tab', shiftKey: true });
  expect(document.activeElement).toBe(input);
  opener.focus();
  expect(document.activeElement).toBe(input);
  view.rerender(modal(false));
  await waitFor(() => expect(document.activeElement).toBe(dialog));
  fireEvent.keyDown(dialog, { key: 'Escape' });
  expect(close).toHaveBeenCalledTimes(1);
  view.unmount();
  expect(document.activeElement).toBe(opener);
  opener.remove();
});

it('hands keyboard input to the separate PIN dialog during step-up', () => {
  const view = render(
    <>
      <Dialog title="Fiche" buttons={[]} onClose={() => {}}><input aria-label="Fiche" /></Dialog>
      <div role="dialog" aria-modal="true" aria-label="Code"><input aria-label="PIN" /></div>
    </>,
  );
  const pin = screen.getByRole('textbox', { name: 'PIN' });
  pin.focus();
  expect(document.activeElement).toBe(pin);
  view.unmount();
});
