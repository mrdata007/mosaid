import { companySetPricesIncludeVat, meCompany } from '@erp/contract';
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { createMemoryRouter, RouterProvider } from 'react-router';
import { afterEach, describe, expect, it } from 'vitest';
import { createQueryClient } from '../../api/query';
import { fixture, fixtureTransport } from '../../api/transport';
import { companyServer, demoPlan, planFixtures } from '../../apps/fixtures';
import { SessionGate } from '../../auth/SessionGate';
import { setLanguage } from '../../i18n';
import { appRoutes } from '../../router';
import { SESSION_PROOF_HEADER } from '../eligibility';
import { GUIDE_TEST_PROOF, guideServer } from '../fixtures';

afterEach(async () => {
  await setLanguage('fr');
});

function renderGuideWithPermissions(permissions: string[], pricesIncludeVat = false) {
  const transport = fixtureTransport(
    [
      ...planFixtures(demoPlan({ access: 'full', isOwner: true })),
      ...companyServer({ permissions, isOwner: true, pricesIncludeVat }),
      ...guideServer({ isOwner: true }),
      fixture(companySetPricesIncludeVat, () => ({ ok: true as const })),
    ],
    {
      'GET /v1/web/session': {
        status: 200,
        body: { state: 'signed_in', displayName: 'Samir Démo' },
        headers: new Headers({ [SESSION_PROOF_HEADER]: GUIDE_TEST_PROOF }),
      },
    },
  );
  const router = createMemoryRouter(appRoutes(), { initialEntries: ['/premiers-pas'] });
  render(
    <SessionGate transport={transport} queryClient={createQueryClient()}>
      <RouterProvider router={router} />
    </SessionGate>,
  );
  return { user: userEvent.setup(), calls: transport.calls };
}

describe('PriceBasisPicker in first-day guide', () => {
  it('asks HT or TTC for company.edit and calls company.set_prices_include_vat', async () => {
    const { user, calls } = renderGuideWithPermissions(['company.edit', 'users.manage'], false);
    expect(await screen.findByText('Vos prix sont-ils HT ou TTC ?')).toBeInTheDocument();
    const ht = screen.getByRole('button', { name: 'HT (hors taxe)' });
    const ttc = screen.getByRole('button', { name: 'TTC (taxe comprise)' });
    expect(ht).toHaveAttribute('aria-pressed', 'true');
    expect(ttc).toHaveAttribute('aria-pressed', 'false');

    await user.click(ttc);
    await waitFor(() => expect(calls.filter((c) => c.name === companySetPricesIncludeVat.name)).toHaveLength(1));
    expect(calls.find((c) => c.name === companySetPricesIncludeVat.name)?.input).toEqual({ on: true });
    expect(await screen.findByText('Enregistré.')).toBeInTheDocument();
    expect(calls.filter((c) => c.name === meCompany.name).length).toBeGreaterThanOrEqual(2);
  });

  it('renders in Arabic and hides the question without company.edit', async () => {
    await setLanguage('ar');
    renderGuideWithPermissions(['company.edit', 'users.manage'], false);
    expect(await screen.findByText('هل أسعاركم دون ضريبة (HT) أم شاملة لها (TTC)؟')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'HT (دون ضريبة)' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'TTC (شاملة للضريبة)' })).toBeInTheDocument();

    document.body.innerHTML = '';
    renderGuideWithPermissions(['users.manage'], false);
    await screen.findByRole('heading', { name: 'هاتفك' });
    expect(screen.queryByText('هل أسعاركم دون ضريبة (HT) أم شاملة لها (TTC)؟')).toBeNull();
  });
});
