// W4-8: MonthInput replaces browser <input type="month"> with FR/AR month dropdown + year input.
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { useState } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { setLanguage } from '../../../i18n';
import { MonthInput } from '../MonthInput';

afterEach(async () => {
  await setLanguage('fr', document, '');
});

function Harness({ initial = '2026-11', onYm }: { initial?: string; onYm?: (ym: string) => void }) {
  const [v, setV] = useState(initial);
  return (
    <div>
      <label htmlFor="m">Mois</label>
      <MonthInput
        id="m"
        value={v}
        onChange={(next) => {
          setV(next);
          onYm?.(next);
        }}
      />
      <output data-testid="ym">{v}</output>
    </div>
  );
}

describe('MonthInput (FR + AR)', () => {
  it('shows French month names and emits yyyy-mm when month or year changes', async () => {
    const user = userEvent.setup();
    const onYm = vi.fn();
    render(<Harness onYm={onYm} />);
    const select = screen.getByLabelText('Mois');
    const year = screen.getByLabelText('Année');
    expect(select).toHaveValue('11');
    expect(year).toHaveValue('2026');
    await user.selectOptions(select, '03');
    expect(onYm).toHaveBeenLastCalledWith('2026-03');
    await user.clear(year);
    expect(onYm).toHaveBeenLastCalledWith('');
    await user.type(year, '2027');
    expect(onYm).toHaveBeenLastCalledWith('2027-03');
    expect(screen.getByTestId('ym')).toHaveTextContent('2027-03');
  });

  it('shows Arabic month names and accepts Arabic-Indic year digits in RTL', async () => {
    await setLanguage('ar', document, '');
    const user = userEvent.setup();
    const onYm = vi.fn();
    render(<Harness initial="2026-01" onYm={onYm} />);
    const select = screen.getByLabelText('Mois');
    expect(screen.getByRole('option', { name: 'يناير' })).toBeInTheDocument();
    expect(screen.getByRole('option', { name: 'دجنبر' })).toBeInTheDocument();
    await user.selectOptions(select, '12');
    expect(onYm).toHaveBeenLastCalledWith('2026-12');
    const year = screen.getByLabelText('السنة');
    await user.clear(year);
    await user.type(year, '٢٠٢٨');
    expect(onYm).toHaveBeenLastCalledWith('2028-12');
  });
});
