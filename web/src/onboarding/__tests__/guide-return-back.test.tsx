// Live 2026-12-15 (owner): a step opened from Premiers pas left no way back. The browser Back keeps the guide's scroll.
import { act, screen, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it } from 'vitest';
import { readGuideScroll, resetGuideReturn } from '../guide-return';
import { bar, renderAt, settled, stepLink } from './guide-return.harness';

describe('Retour aux premiers pas', () => {
  beforeEach(() => resetGuideReturn());

  it('the browser Back returns to the guide where it was scrolled', async () => {
    const { router, user } = renderAt('/premiers-pas');
    const link = await stepLink('Ouvrir les factures');
    const page = document.querySelector('.mo-onboarding-page') as HTMLElement;
    page.scrollTop = 320;
    page.dispatchEvent(new Event('scroll'));
    await user.click(link);
    await screen.findByTestId('guide-return', {}, { timeout: 20_000 });
    expect(readGuideScroll()).toBe(320);
    await act(() => router.navigate(-1));
    await waitFor(() => expect(router.state.location.pathname).toBe('/premiers-pas'));
    await stepLink('Ouvrir les factures');
    await waitFor(() => expect((document.querySelector('.mo-onboarding-page') as HTMLElement).scrollTop).toBe(320));
    expect(bar()).toBeNull();
    await settled();
  });
});
