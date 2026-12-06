import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it, vi } from 'vitest';
import '../../i18n';
import { ViewSwitcher } from '../ViewSwitcher';

function phone(matches: boolean) {
  vi.stubGlobal('matchMedia', (q: string) => ({ matches, media: q, addEventListener() {}, removeEventListener() {} }));
}

afterEach(() => vi.unstubAllGlobals());

describe('ViewSwitcher', () => {
  it('desktop: one button per view', () => {
    phone(false);
    render(<ViewSwitcher views={['list', 'kanban']} active="list" onChange={() => {}} />);
    expect(screen.getAllByRole('button')).toHaveLength(2);
  });

  it('phone: one labelled button opens a menu of the live views', async () => {
    phone(true);
    const onChange = vi.fn();
    render(<ViewSwitcher views={['list', 'kanban']} active="list" onChange={onChange} />);
    const btn = screen.getByRole('button');
    expect(btn.textContent).toContain('Liste');
    expect(btn.getAttribute('aria-haspopup')).toBe('menu');
    await userEvent.click(btn);
    const items = screen.getAllByRole('menuitemradio');
    expect(items).toHaveLength(2);
    expect(items[0]!.getAttribute('aria-checked')).toBe('true');
    await userEvent.keyboard('{ArrowDown}{Enter}');
    expect(onChange).toHaveBeenCalledWith('kanban');
    expect(screen.queryByRole('menu')).toBeNull();
  });
});
