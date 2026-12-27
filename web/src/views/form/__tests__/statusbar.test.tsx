import { render, screen } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { Statusbar } from '../Statusbar';

describe('Statusbar', () => {
  it('draws one solid button when several actions are marked primary (UI audit M14)', () => {
    const actions = [{ id: 'order', labelKey: 'a', primary: true }, { id: 'transfer', labelKey: 'b', primary: true }] as never;
    render(<Statusbar actions={actions} steps={[]} current="" busy={false} onAction={() => undefined} />);
    expect(screen.getAllByRole('button').map((b) => b.classList.contains('o-btn--primary'))).toEqual([true, false]);
  });
});
