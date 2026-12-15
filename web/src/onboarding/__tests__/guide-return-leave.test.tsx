// Live 2026-12-15 (owner): a step opened from Premiers pas left no way back. Going elsewhere on his own drops the way back.
import { act, screen, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it } from 'vitest';
import { readGuideReturn, resetGuideReturn } from '../guide-return';
import { bar, renderAt, settled, stepLink } from './guide-return.harness';

describe('Retour aux premiers pas', () => {
  beforeEach(() => resetGuideReturn());

  it('disappears when the person goes elsewhere on his own, and stays gone when he comes back to that screen', async () => {
    const { router, user } = renderAt('/premiers-pas');
    const link = await stepLink('Créer un devis');
    await user.click(link);
    expect(await screen.findByTestId('guide-return', {}, { timeout: 20_000 })).toBeInTheDocument();
    await act(() => router.navigate('/a/ventes/factures'));
    await waitFor(() => expect(bar()).toBeNull());
    expect(readGuideReturn()).toBeNull();
    await act(() => router.navigate('/a/ventes/devis'));
    expect(bar()).toBeNull();
    await act(() => router.navigate('/premiers-pas'));
    await settled();
  });
});
