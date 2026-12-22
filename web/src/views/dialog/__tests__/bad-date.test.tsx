// 2026-12-22: "Enregistrer le paiement" pressed with 31/11/2026 in the date box sent the payment with the date that stood
// there before, without a word. A window holds its save buttons back itself: no window has to think of it.
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { useState } from 'react';
import { expect, it, vi } from 'vitest';
import '../../../i18n';
import { DateInput } from '../../form/DateInput';
import { Dialog } from '../Dialog';

function Payment({ save, close }: { save: (how: string, day: string | null) => void; close: () => void }) {
  const [day, setDay] = useState<string | null>('2026-12-15');
  return (
    <Dialog
      title="Paiement"
      onClose={close}
      buttons={[
        { label: 'Enregistrer', primary: true, onClick: () => save('close', day) },
        { label: 'Enregistrer et créer', saves: true, onClick: () => save('next', day) },
        { label: 'Annuler', onClick: close },
      ]}
    >
      <label htmlFor="d">Date</label>
      <DateInput id="d" value={day} onChange={setDay} />
    </Dialog>
  );
}

function open() {
  const save = vi.fn();
  const close = vi.fn();
  render(<Payment save={save} close={close} />);
  return { user: userEvent.setup(), save, close, box: screen.getByLabelText('Date') };
}

it.each([
  { button: 'Enregistrer', how: 'close' },
  { button: 'Enregistrer et créer', how: 'next' },
])('a mistyped date holds "$button" back, with the cursor in the box; corrected, it saves that date', async ({ button, how }) => {
  const { user, save, box } = open();
  await user.clear(box);
  await user.type(box, '31/11/2026');
  await user.click(screen.getByRole('button', { name: button }));
  expect(save).not.toHaveBeenCalled();
  expect(box).toHaveFocus();
  expect(box).toHaveValue('31/11/2026');
  expect(screen.getByRole('alert')).toHaveTextContent('Date invalide (jj/mm/aaaa)');
  await user.clear(box);
  await user.type(box, '30/11/2026');
  await user.click(screen.getByRole('button', { name: button }));
  expect(save.mock.calls).toEqual([[how, '2026-11-30']]);
});

it.each(['Annuler', 'Fermer'])('a mistyped date never stops "%s"', async (button) => {
  const { user, save, close, box } = open();
  await user.clear(box);
  await user.type(box, '31/11/2026');
  await user.click(screen.getByRole('button', { name: button }));
  expect(close).toHaveBeenCalledOnce();
  expect(save).not.toHaveBeenCalled();
});
