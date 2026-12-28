// A record that does not exist offers the way back to its list instead of a retry that cannot succeed.
import { cleanup, render, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router';
import { afterEach, describe, expect, it } from 'vitest';
import { ApiFailure } from '../../../api/errors';
import '../../../i18n';
import { ErrorState } from '../states';

afterEach(cleanup);
const show = (status: number, code: 'not_found' | 'network') => render(
  <MemoryRouter><ErrorState error={new ApiFailure(status, code)} onRetry={() => undefined} back="/a/marches/dossiers" /></MemoryRouter>,
);

describe('ErrorState with a list to go back to', () => {
  it('not found: the way back, no retry', () => {
    show(404, 'not_found');
    expect(screen.getByRole('link', { name: 'Retour à la liste' }).getAttribute('href')).toBe('/a/marches/dossiers');
    expect(screen.queryByRole('button')).toBeNull();
  });

  it('any other failure keeps its retry', () => {
    show(0, 'network');
    expect(screen.queryByRole('link')).toBeNull();
    expect(screen.getByRole('button', { name: 'Réessayer' })).toBeTruthy();
  });
});
