// G2 (2026-12-01): our date box and our file picker replace the browser's <input type="date"> (mm/dd/yyyy on an
// English Windows) and <input type="file"> ("Choose File / No file chosen"): jj/mm/aaaa shown and typed, the ISO
// value sent, French and Arabic words, the field's own label still naming the real input.
import { act, fireEvent, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { useState } from 'react';
import { afterEach, describe, expect, it, onTestFinished, vi } from 'vitest';
import { setLanguage } from '../../../i18n';
import { DateInput } from '../DateInput';
import { FilePicker } from '../FilePicker';

afterEach(async () => {
  await setLanguage('fr', document, '');
});

function DateHarness({ initial = null, onIso, name }: { initial?: string | null; onIso?: (v: string | null) => void; name?: string }) {
  const [v, setV] = useState<string | null>(initial);
  return (
    <form data-testid="form">
      <label htmlFor="d">Du</label>
      <DateInput
        id="d"
        value={v}
        name={name}
        formatHint
        onChange={(iso) => {
          setV(iso);
          onIso?.(iso);
        }}
      />
      <output data-testid="iso">{v ?? ''}</output>
    </form>
  );
}

describe('DateInput: jj/mm/aaaa on screen, ISO in the value', () => {
  it('shows an ISO value as jj/mm/aaaa (never mm/dd/yyyy) and hints jj/mm/aaaa when empty', () => {
    const { unmount } = render(<DateHarness initial="2026-03-05" />);
    const box = screen.getByLabelText('Du');
    expect(box).toHaveValue('05/03/2026');
    expect(box).toHaveAttribute('type', 'text');
    expect(box).toHaveAttribute('dir', 'ltr');
    unmount();
    render(<DateHarness />);
    expect(screen.getByLabelText('Du')).toHaveValue('');
    expect(screen.getByLabelText('Du')).toHaveAttribute('placeholder', 'jj/mm/aaaa');
  });

  it('typed 05/03/2026 is sent as 2026-03-05 (on leaving the box and on Enter)', async () => {
    const user = userEvent.setup();
    const onIso = vi.fn();
    render(<DateHarness onIso={onIso} />);
    await user.type(screen.getByLabelText('Du'), '05/03/2026');
    expect(onIso).not.toHaveBeenCalled(); // nothing is sent while typing
    await user.tab();
    expect(onIso).toHaveBeenLastCalledWith('2026-03-05');
    expect(screen.getByTestId('iso')).toHaveTextContent('2026-03-05');
    expect(screen.getByLabelText('Du')).toHaveValue('05/03/2026');
    await user.clear(screen.getByLabelText('Du'));
    await user.type(screen.getByLabelText('Du'), '1/4/26{Enter}');
    expect(onIso).toHaveBeenLastCalledWith('2026-04-01');
    expect(screen.getByLabelText('Du')).toHaveValue('01/04/2026');
  });

  it('a day that does not exist is refused in French and nothing is sent', async () => {
    const user = userEvent.setup();
    const onIso = vi.fn();
    render(<DateHarness onIso={onIso} />);
    await user.type(screen.getByLabelText('Du'), '31/02/2026{Enter}');
    expect(screen.getByRole('alert')).toHaveTextContent('Date invalide (jj/mm/aaaa)');
    expect(screen.getByLabelText('Du')).toHaveAttribute('aria-invalid', 'true');
    expect(onIso).not.toHaveBeenCalled();
  });

  // 2026-12-22: a payment typed 31/11/2026 was saved with the date that stood there before. While its text is not a
  // date the box marks itself (data-bad-date), and every way to save looks for the mark (lib/bad-date.ts).
  it('a mistyped date marks the box, already while it is typed, until it is emptied, corrected or picked', async () => {
    const user = userEvent.setup();
    render(<DateHarness initial="2026-12-15" />);
    const box = screen.getByLabelText('Du');
    expect(box).not.toHaveAttribute('data-bad-date');
    await user.clear(box);
    await user.type(box, '31/11/2026');
    expect(box).toHaveAttribute('data-bad-date', 'page');
    await user.tab();
    expect(box).toHaveAttribute('data-bad-date', 'page');
    expect(screen.getByTestId('iso')).toHaveTextContent('2026-12-15'); // what the caller still holds, and would save
    await user.clear(box);
    expect(box).not.toHaveAttribute('data-bad-date');
    await user.type(box, '30/11/2026');
    expect(box).not.toHaveAttribute('data-bad-date');
    await user.clear(box);
    await user.type(box, '31/11/2026');
    await user.click(screen.getByRole('button', { name: 'Choisir une date' }));
    await user.click(screen.getByRole('dialog', { name: 'Calendrier' }).querySelector('button[data-day="2026-12-13"]')!);
    expect(box).not.toHaveAttribute('data-bad-date');
    expect(screen.getByTestId('iso')).toHaveTextContent('2026-12-13');
  });

  it('a mistyped date left by pressing a button: the message waits for the end of the press, or it would push the button away', async () => {
    const user = userEvent.setup();
    render(<><DateHarness initial="2026-12-15" /><button type="button">Enregistrer</button></>);
    const box = screen.getByLabelText('Du');
    const save = screen.getByRole('button', { name: 'Enregistrer' });
    await user.clear(box);
    await user.type(box, '31/11/2026');
    await user.pointer({ keys: '[MouseLeft>]', target: save });
    expect(save).toHaveFocus();
    expect(screen.queryByRole('alert')).toBeNull();
    await user.pointer({ keys: '[/MouseLeft]', target: save });
    expect(await screen.findByRole('alert')).toHaveTextContent('Date invalide (jj/mm/aaaa)');
  });

  // A finger leaves the box after pointerup, during the mousedown the browser sends for the tap (seen in Chrome).
  it('the same with a finger: no message yet when the tap reaches the button', async () => {
    const user = userEvent.setup();
    const shown: boolean[] = [];
    render(<><DateHarness initial="2026-12-15" /><button type="button" onClick={() => shown.push(screen.queryByRole('alert') !== null)}>Enregistrer</button></>);
    const box = screen.getByLabelText('Du');
    await user.clear(box);
    await user.type(box, '31/11/2026');
    await user.pointer({ keys: '[TouchA]', target: screen.getByRole('button', { name: 'Enregistrer' }) });
    expect(shown).toEqual([false]);
    expect(await screen.findByRole('alert')).toHaveTextContent('Date invalide (jj/mm/aaaa)');
  });

  // On a busy machine the end of the press is handled late: the message came under the corrected date, then left during
  // the next press, which did not count.
  it('a date put right before the message comes: no message under it', () => {
    vi.useFakeTimers();
    onTestFinished(() => void vi.useRealTimers());
    render(<><DateHarness initial="2026-12-15" /><button type="button">Enregistrer</button></>);
    const box = screen.getByLabelText('Du');
    const save = screen.getByRole('button', { name: 'Enregistrer' });
    const press = () => {
      fireEvent.change(box, { target: { value: '31/11/2026' } });
      fireEvent.mouseDown(save);
      fireEvent.blur(box);
      fireEvent.mouseUp(save);
    };
    press();
    act(() => void vi.runAllTimers());
    expect(screen.getByRole('alert')).toHaveTextContent('Date invalide (jj/mm/aaaa)');
    press();
    fireEvent.change(box, { target: { value: '10/12/2026' } });
    act(() => void vi.runAllTimers());
    expect(screen.queryByRole('alert')).toBeNull();
    expect(box).not.toHaveAttribute('aria-invalid');
  });

  it.each([
    { stops: 'form', mark: 'form', why: 'only the form around it, which looks itself' },
    { stops: 'nothing', mark: null, why: 'a filter: nothing is saved from it' },
  ] as const)('a mistyped date with stops="$stops" is marked $mark ($why); a disabled box never is', async ({ stops, mark }) => {
    const user = userEvent.setup();
    const box = (disabled: boolean) => <DateInput id="d" ariaLabel="Du" value={null} onChange={() => {}} stops={stops} disabled={disabled} />;
    const { rerender } = render(box(false));
    await user.type(screen.getByLabelText('Du'), '31/11/2026');
    expect(screen.getByLabelText('Du').getAttribute('data-bad-date')).toBe(mark);
    rerender(box(true));
    expect(screen.getByLabelText('Du')).not.toHaveAttribute('data-bad-date');
  });

  it('with a name, a <form> read by FormData carries the ISO value ("" when empty)', async () => {
    const user = userEvent.setup();
    render(<DateHarness name="start" />);
    const form = () => new FormData(screen.getByTestId('form') as HTMLFormElement);
    expect(form().get('start')).toBe('');
    await user.type(screen.getByLabelText('Du'), '30/11/2026');
    await user.tab();
    expect(form().get('start')).toBe('2026-11-30');
    expect(form().getAll('start')).toHaveLength(1); // the visible box has no name: one value only
  });

  it('in Arabic: the hint and the refusal are Arabic, the date still reads jj/mm/aaaa left to right, Arabic digits are read', async () => {
    await setLanguage('ar', document, '');
    const user = userEvent.setup();
    const onIso = vi.fn();
    render(<DateHarness onIso={onIso} />);
    const box = screen.getByLabelText('Du');
    expect(box).toHaveAttribute('placeholder', 'يوم/شهر/سنة');
    expect(box).toHaveAttribute('dir', 'ltr');
    await user.type(box, '٠٥/٠٣/٢٠٢٦{Enter}');
    expect(onIso).toHaveBeenLastCalledWith('2026-03-05');
    expect(box).toHaveValue('05/03/2026');
    await user.clear(box);
    await user.type(box, '31/02/2026{Enter}');
    expect(screen.getByRole('alert').textContent).toMatch(/[؀-ۿ]/);
  });

  it('calendar pop-up: Monday first, picks a day as jj/mm/aaaa (ISO out), keyboard and RTL work', async () => {
    const user = userEvent.setup();
    const onIso = vi.fn();
    render(<DateHarness initial="2026-03-05" onIso={onIso} />);
    const box = screen.getByLabelText('Du');
    const toggle = screen.getByRole('button', { name: 'Choisir une date' });
    await user.click(toggle);
    const cal = screen.getByRole('dialog', { name: 'Calendrier' });
    // Monday first: headers start with Monday (lundi) and end with Sunday (dimanche)
    const headers = [...cal.querySelectorAll('[role="columnheader"]')].map((el) => el.getAttribute('aria-label') ?? el.textContent);
    expect(headers).toHaveLength(7);
    expect(headers[0]?.toLowerCase()).toMatch(/^l/);
    expect(headers[6]?.toLowerCase()).toMatch(/^d/);
    // Navigate keyboard: focused day starts on 5 mars 2026; ArrowRight -> 6, ArrowDown -> 13, Enter picks 2026-03-13
    const d5 = cal.querySelector('button[data-day="2026-03-05"]') as HTMLButtonElement;
    expect(d5).toHaveFocus();
    await user.keyboard('{ArrowRight}{ArrowDown}{Enter}');
    expect(onIso).toHaveBeenLastCalledWith('2026-03-13');
    expect(box).toHaveValue('13/03/2026');
    expect(screen.queryByRole('dialog', { name: 'Calendrier' })).toBeNull();
    expect(box).toHaveFocus();

    // Escape closes without changing
    await user.click(toggle);
    await user.keyboard('{Escape}');
    expect(screen.queryByRole('dialog', { name: 'Calendrier' })).toBeNull();
    expect(box).toHaveValue('13/03/2026');

    // Arabic RTL: ArrowLeft advances one day (+1), ArrowRight goes back (-1)
    await setLanguage('ar', document, '');
    await user.click(screen.getByRole('button', { name: 'اختيار تاريخ' }));
    const arCal = screen.getByRole('dialog', { name: 'التقويم' });
    expect(arCal.querySelector('button[data-day="2026-03-13"]')).toHaveFocus();
    await user.keyboard('{ArrowLeft}{Enter}');
    expect(onIso).toHaveBeenLastCalledWith('2026-03-14');
    expect(box).toHaveValue('14/03/2026');
  });

  it('onDraftChange fires while typing and on a calendar pick; aria-describedby lists the bad-date id and the caller id', async () => {
    const user = userEvent.setup();
    const onDraft = vi.fn();
    render(
      <>
        <DateInput id="dd" value={null} onChange={() => undefined} onDraftChange={onDraft} describedBy="why" ariaLabel="Date" />
        <p id="why">aide</p>
      </>,
    );
    const box = screen.getByLabelText('Date');
    expect(box).toHaveAttribute('aria-describedby', 'why');
    await user.type(box, '05/03/2026');
    expect(onDraft).toHaveBeenLastCalledWith('2026-03-05');
    await user.clear(box);
    await user.type(box, '31/02/2026');
    expect(onDraft).toHaveBeenLastCalledWith('invalid');
    await user.tab();
    expect(box).toHaveAttribute('aria-describedby', 'dd-bad why');
    await user.click(screen.getByRole('button', { name: 'Choisir une date' }));
    const cal = screen.getByRole('dialog', { name: 'Calendrier' });
    const day = cal.querySelector('button[data-day][tabindex="0"]') as HTMLButtonElement;
    await user.click(day);
    expect(onDraft).toHaveBeenLastCalledWith(day.dataset.day);
  });
});

function FileHarness({ onFile, disabled }: { onFile?: (f: File | null) => void; disabled?: boolean }) {
  return (
    <>
      <label htmlFor="f">Photo du visage</label>
      <FilePicker id="f" accept="image/png" disabled={disabled} onChange={(e) => onFile?.(e.target.files?.[0] ?? null)} />
    </>
  );
}

describe('FilePicker: our words, the real input under the field label', () => {
  it('says "Choisir un fichier" / "Aucun fichier choisi", then the picked file name', async () => {
    const user = userEvent.setup();
    const onFile = vi.fn();
    render(<FileHarness onFile={onFile} />);
    expect(screen.getByText('Choisir un fichier')).toBeInTheDocument();
    expect(screen.getByText('Aucun fichier choisi')).toBeInTheDocument();
    const input = screen.getByLabelText('Photo du visage');
    expect(input).toHaveAttribute('type', 'file');
    expect(input).toHaveAttribute('accept', 'image/png');
    const face = new File(['png'], 'visage.png', { type: 'image/png' });
    await user.upload(input, face);
    expect(onFile).toHaveBeenCalledWith(face);
    expect(screen.getByText('visage.png')).toBeInTheDocument();
    expect(screen.queryByText('Aucun fichier choisi')).toBeNull();
    // the name is read with the box (aria-describedby)
    expect(input).toHaveAccessibleDescription('visage.png');
  });

  it('the visible button opens the real input; disabled disables both', () => {
    const { unmount } = render(<FileHarness />);
    const input = screen.getByLabelText('Photo du visage');
    const click = vi.spyOn(input, 'click');
    fireEvent.click(screen.getByText('Choisir un fichier'));
    expect(click).toHaveBeenCalledTimes(1);
    unmount();
    render(<FileHarness disabled />);
    expect(screen.getByLabelText('Photo du visage')).toBeDisabled();
    expect(screen.getByText('Choisir un fichier').closest('button')).toBeDisabled();
  });

  it('a name given by the screen wins (null -> no file), e.g. after "Supprimer le logo"', () => {
    const { rerender } = render(<FilePicker id="f" fileName="logo.png" onChange={() => undefined} />);
    expect(screen.getByText('logo.png')).toBeInTheDocument();
    rerender(<FilePicker id="f" fileName={null} onChange={() => undefined} />);
    expect(screen.getByText('Aucun fichier choisi')).toBeInTheDocument();
  });

  it('in Arabic: the button and the empty state are Arabic (never the browser English)', async () => {
    await setLanguage('ar', document, '');
    render(<FileHarness />);
    expect(screen.getByText('اختيار ملف')).toBeInTheDocument();
    expect(screen.getByText('لم يتم اختيار أي ملف')).toBeInTheDocument();
    expect(screen.queryByText(/Choose File|No file chosen/)).toBeNull();
  });
});
