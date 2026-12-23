// Owner rule, 2026-12-22: blue is never the dangerous answer. The window itself keeps it, so no screen has to think of it.
import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { expect, it, vi } from 'vitest';
import '../../../i18n';
import { Dialog, type DialogButton } from '../Dialog';

const noop = () => undefined;
const open = (buttons: DialogButton[], onClose = noop) => {
  render(
    <Dialog title="Question" onClose={onClose} buttons={buttons}>
      <p>?</p>
    </Dialog>,
  );
  const footer = screen.getByRole('dialog').querySelector('footer')!;
  return within(footer as HTMLElement).getAllByRole('button');
};
const blue = (b: HTMLElement) => b.classList.contains('o-btn--primary');

it('puts the way out first, blue and focused, and the danger after it, in red, even when the screen says primary', async () => {
  const cancel = vi.fn();
  const close = vi.fn();
  const [back, danger] = open([
    { label: 'Annuler le devis', primary: true, destructive: true, onClick: cancel },
    { label: 'Annuler', onClick: close },
  ]);
  expect(back).toHaveTextContent('Retour');
  expect(blue(back!)).toBe(true);
  expect(danger).toHaveTextContent('Annuler le devis');
  expect(blue(danger!)).toBe(false);
  expect(danger).toHaveAttribute('data-destructive');
  expect(back).toHaveFocus();
  await userEvent.keyboard('{Enter}');
  expect(close).toHaveBeenCalledOnce();
  expect(cancel).not.toHaveBeenCalled();
});

it('keeps a way out that has its own words', () => {
  const [keep] = open([{ label: 'Annuler le brouillon', destructive: true, onClick: noop }, { label: 'Garder', onClick: noop }]);
  expect(keep).toHaveTextContent('Garder');
});

it('puts saving first, staying next and losing the work last', () => {
  const buttons = open([
    { label: 'Enregistrer', primary: true, onClick: noop },
    { label: 'Ignorer', destructive: true, onClick: noop },
    { label: 'Rester', onClick: noop },
  ]);
  expect(buttons.map((b) => b.textContent)).toEqual(['Enregistrer', 'Rester', 'Ignorer']);
  expect(buttons.map(blue)).toEqual([true, false, false]);
});

it('never gives the main place to a button that is not drawn', () => {
  const buttons = open([
    { label: 'Extourner', destructive: true, onClick: noop },
    { label: 'Extourner et créer une facture', stub: true, onClick: noop },
    { label: 'Ignorer', onClick: noop },
  ]);
  expect(buttons.map((b) => b.textContent)).toEqual(['Ignorer', 'Extourner']);
  expect(buttons.map(blue)).toEqual([true, false]);
});

it('leaves an ordinary window as it is', () => {
  const buttons = open([{ label: 'Enregistrer', primary: true, onClick: noop }, { label: 'Annuler', onClick: noop }]);
  expect(buttons.map((b) => b.textContent)).toEqual(['Enregistrer', 'Annuler']);
  expect(buttons.map(blue)).toEqual([true, false]);
});
