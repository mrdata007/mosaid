import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';
import '../../../i18n';
import { Empty } from '../states';

describe('Empty', () => {
  it('plain: title + help, no button (backwards compatible)', () => {
    render(<Empty title="Rien" help="Aide" />);
    expect(screen.getByText('Rien')).toBeTruthy();
    expect(screen.getByText('Aide')).toBeTruthy();
    expect(screen.queryByRole('button')).toBeNull();
  });

  it('action + secondary + icon: two buttons that call back', async () => {
    const go = vi.fn();
    const imp = vi.fn();
    render(<Empty title="Rien" action={{ label: 'Nouveau', onClick: go }} secondary={{ label: 'Importer depuis Excel', onClick: imp }} icon={<svg data-testid="ic" />} />);
    expect(screen.getByTestId('ic')).toBeTruthy();
    const user = userEvent.setup();
    await user.click(screen.getByRole('button', { name: 'Nouveau' }));
    await user.click(screen.getByRole('button', { name: 'Importer depuis Excel' }));
    expect(go).toHaveBeenCalledTimes(1);
    expect(imp).toHaveBeenCalledTimes(1);
  });

  it('secondary alone is allowed', () => {
    render(<Empty secondary={{ label: 'Importer', onClick: () => undefined }} />);
    expect(screen.getAllByRole('button')).toHaveLength(1);
  });
});
