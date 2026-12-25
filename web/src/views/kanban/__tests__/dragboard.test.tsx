import { render, screen } from '@testing-library/react';
import { expect, it, vi } from 'vitest';
import '../../../i18n';
import { DragBoard } from '../DragBoard';

function board(canDrag: boolean) {
  return (
    <DragBoard
      columns={[{ id: 'new', head: 'Nouveau', items: ['Cuisine'] }]}
      columnLabel={() => 'Nouveau'}
      idOf={(name) => name}
      card={(name) => <a href="/opportunity">{name}</a>}
      canDrag={canDrag}
      onMove={vi.fn()}
    />
  );
}

it('read-only cards keep their links enabled without exposing a drag control', () => {
  const view = render(board(false));
  const link = screen.getByRole('link', { name: 'Cuisine' });
  expect(link.closest('[aria-disabled="true"]')).toBeNull();
  expect(link.closest('[role="button"]')).toBeNull();
  expect(screen.queryByRole('button')).toBeNull();

  view.rerender(board(true));
  // focusable and draggable, but never a button around the card's own links
  const item = screen.getByRole('link', { name: 'Cuisine' }).closest('[aria-roledescription]');
  expect(item).toHaveAttribute('tabindex', '0');
  expect(item).toHaveAttribute('role', 'group');
  expect(screen.queryByRole('button')).toBeNull();
});
