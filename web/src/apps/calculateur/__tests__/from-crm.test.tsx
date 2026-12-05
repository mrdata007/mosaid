// A calculation started from the CRM card's « Calculer » (phase 2d): the models open with the card's name, choosing one
// calls opportunities.create_calc with the card id and NOT calc.create (the server reads the customer and the title from
// the card; the client sends neither), and then the calculation opens. From Ventes nothing changes.
import { calcCreate, calcHome, mePermissions, opportunitiesCreateCalc } from '@erp/contract';
import { cleanup, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { createMemoryRouter, RouterProvider } from 'react-router';
import { afterEach, describe, expect, it } from 'vitest';
import { createQueryClient } from '../../../api/query';
import { fixture, fixtureTransport } from '../../../api/transport';
import { SessionGate } from '../../../auth/SessionGate';
import { setLanguage } from '../../../i18n';
import { appRoutes } from '../../../router';
import { ShellConfigProvider } from '../../../shell/context';
import { companyServer } from '../../fixtures';
import { APPS } from '../../registry';

const OPP = 'aaaaaaaa-0000-4000-8000-000000000001';
const NEW_ID = 'eeeeeeee-0000-4000-8000-000000000009';

const HOME = {
  orderedBy: 'none' as const,
  recent: [],
  templates: [
    { id: 'f0000000-0000-4000-8000-000000000001', key: 'libre', version: 1, name: { fr: 'Calcul libre', ar: 'حساب حر' }, description: null, picture: 'libre', industries: ['commun' as const], shipped: true, rank: 'free' as const },
  ],
};

function open(state: object) {
  const transport = fixtureTransport(
    [
      fixture(mePermissions, ['calc.use', 'crm.view', 'crm.manage']),
      ...companyServer({ isOwner: false }),
      fixture(calcHome, HOME),
      fixture(opportunitiesCreateCalc, { id: NEW_ID }),
      fixture(calcCreate, { id: NEW_ID }),
    ],
    { 'GET /v1/web/session': { status: 200, body: { state: 'signed_in', displayName: 'Samir' } } },
  );
  const router = createMemoryRouter(appRoutes(), { initialEntries: [{ pathname: '/a/calculateur/calculs', state }] });
  render(
    <SessionGate transport={transport} queryClient={createQueryClient()}>
      <ShellConfigProvider apps={APPS} views={{}}>
        <RouterProvider router={router} />
      </ShellConfigProvider>
    </SessionGate>,
  );
  return { router, calls: (name: string) => transport.calls.filter((c) => c.name === name) };
}

afterEach(async () => {
  cleanup();
  await setLanguage('fr', document, '');
});

describe('Calculateur: arriving from a CRM card', () => {
  it('names the card, creates through opportunities.create_calc with the card id only, then opens the calculation', async () => {
    const h = open({ calcNew: { customerId: 'bbbbbbbb-0000-4000-8000-000000000002', customerName: 'Riad SARL', title: 'Cuisine Riad', origin: 'crm', opportunityId: OPP } });
    expect(await screen.findByText(/Cuisine Riad/, undefined, { timeout: 15000 })).toBeTruthy();
    await userEvent.click(await screen.findByRole('button', { name: /Calcul libre/ }));
    await waitFor(() => expect(h.calls('opportunities.create_calc')).toHaveLength(1));
    const sent = h.calls('opportunities.create_calc')[0]!.input as Record<string, unknown>;
    expect(sent).toMatchObject({ opportunityId: OPP, templateKey: 'libre', lang: 'fr' });
    expect(Object.keys(sent).sort()).toEqual(['clientEventId', 'lang', 'opportunityId', 'templateKey']);
    expect(h.calls('calc.create')).toHaveLength(0);
    await waitFor(() => expect(h.router.state.location.search).toBe(`?id=${NEW_ID}`));
  });

  it('from Ventes nothing changes: calc.create with the customer and the title', async () => {
    const h = open({ calcNew: { customerId: 'bbbbbbbb-0000-4000-8000-000000000002', customerName: 'Riad SARL', title: null, origin: 'ventes' } });
    await userEvent.click(await screen.findByRole('button', { name: /Calcul libre/ }, { timeout: 15000 }));
    await waitFor(() => expect(h.calls('calc.create')).toHaveLength(1));
    expect(h.calls('calc.create')[0]!.input).toMatchObject({ customerId: 'bbbbbbbb-0000-4000-8000-000000000002', origin: 'ventes', templateKey: 'libre' });
    expect(h.calls('opportunities.create_calc')).toHaveLength(0);
  });

  it('Arabic: the card name is announced in Arabic', async () => {
    await setLanguage('ar', document, '');
    open({ calcNew: { customerId: null, customerName: null, title: 'مطبخ', origin: 'crm', opportunityId: OPP } });
    expect(await screen.findByText(/للفرصة التجارية «مطبخ»/, undefined, { timeout: 15000 })).toBeTruthy();
  });
});
