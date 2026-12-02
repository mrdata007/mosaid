// FW4 (MOS-UI-016): the last crumb of a view is its one H1 (list and dashboard views had none); a screen that draws
// its own H1 passes heading={false}.
import { render, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router';
import { describe, expect, it } from 'vitest';
import '../../i18n';
import { Breadcrumbs } from '../ActionPage';

const crumbs = [{ label: 'Comptabilité', to: '/a/comptabilite' }, { label: 'Factures clients' }];

describe('Breadcrumbs heading', () => {
  it('draws the title crumb as the only H1', () => {
    render(<MemoryRouter><Breadcrumbs crumbs={crumbs} /></MemoryRouter>);
    const h1 = screen.getAllByRole('heading', { level: 1 });
    expect(h1).toHaveLength(1);
    expect(h1[0]).toHaveTextContent('Factures clients');
    // the parent stays a plain link, the title keeps aria-current
    expect(screen.getByRole('link', { name: 'Comptabilité' }).closest('h1')).toBeNull();
    expect(screen.getByText('Factures clients')).toHaveAttribute('aria-current', 'page');
  });

  it('a title crumb that is a link is still the H1', () => {
    render(<MemoryRouter><Breadcrumbs crumbs={[{ label: 'Paie', to: '/a/paie' }]} /></MemoryRouter>);
    expect(screen.getByRole('heading', { level: 1, name: 'Paie' })).toContainElement(screen.getByRole('link', { name: 'Paie' }));
  });

  it('heading={false}: no H1 (the screen has its own)', () => {
    render(<MemoryRouter><Breadcrumbs crumbs={crumbs} heading={false} /></MemoryRouter>);
    expect(screen.queryByRole('heading', { level: 1 })).toBeNull();
    expect(screen.getByText('Factures clients')).toBeInTheDocument();
  });
});
