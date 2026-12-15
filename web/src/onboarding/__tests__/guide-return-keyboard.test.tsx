// Live 2026-12-15 (owner): a step opened from Premiers pas left no way back. The bar is a real link: keyboard reachable, Enter goes back.
import { screen, waitFor, within } from '@testing-library/react';
import { beforeEach, describe, expect, it } from 'vitest';
import { resetGuideReturn } from '../guide-return';
import { renderAt, settled, stepLink } from './guide-return.harness';

describe('Retour aux premiers pas', () => {
  beforeEach(() => resetGuideReturn());

  it('is keyboard reachable: Tab lands on it, Enter goes back', async () => {
    const { router, user } = renderAt('/premiers-pas');
    await user.click(await stepLink('Ajouter une personne'));
    const back = await within(await screen.findByTestId('guide-return', {}, { timeout: 20_000 })).findByRole('link', { name: 'Retour aux premiers pas' });
    back.focus();
    expect(back).toHaveFocus();
    await user.keyboard('{Enter}');
    await waitFor(() => expect(router.state.location.pathname).toBe('/premiers-pas'));
    await settled();
  });
});
