// Every Mosaid Finance screen has one h1 with the page's name, whatever its content is doing (loading, refused, empty).
import '../../../i18n/ns/accueil';
import { render, screen } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { financePage } from '../home';

describe('finance page title', () => {
  it('is the one h1, on the page tokens of the other apps', () => {
    const Page = financePage(() => <p role="status">…</p>, 'margins.title');
    const { container } = render(<Page />);
    expect(screen.getAllByRole('heading', { level: 1 }).map((h) => h.textContent)).toEqual(['Marges et prix d’achat']);
    expect(container.firstElementChild).toHaveAttribute('data-bureau', 'journal');
  });
});
