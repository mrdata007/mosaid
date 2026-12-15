// Shared by the guide-return component tests: one file per render. Each test file runs in its own module context; two
// trips through the lazy screens rendered one after the other in one file stall in jsdom (the built app does not:
// e2e/guide-return.spec.ts runs every step link one after the other).
import { peopleList } from '@erp/contract';
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { createMemoryRouter, RouterProvider } from 'react-router';
import { createQueryClient } from '../../api/query';
import { fixture, fixtureTransport, type FixtureEntry } from '../../api/transport';
import { companyServer, demoPlan, planFixtures } from '../../apps/fixtures';
import { demoPeople } from '../../apps/parametres/fixtures';
import { SessionGate } from '../../auth/SessionGate';
import { appRoutes } from '../../router';
import { SESSION_PROOF_HEADER } from '../eligibility';
import { GUIDE_TEST_PROOF, guideServer, guideSteps } from '../fixtures';

const PERMS = ['users.manage', 'sales.view', 'sales.manage', 'partners.view', 'partners.edit', 'data.import', 'company.manage'];

export function renderAt(path: string, steps = guideSteps()) {
  const entries: FixtureEntry[] = [
    // the owner's own card (the phone step) needs him manageable; first, so it answers before any other people list
    fixture(peopleList, demoPeople().map((p, i) => (i === 0 ? { ...p, manageable: true } : p))),
    ...planFixtures(demoPlan({ access: 'full', isOwner: true })),
    ...companyServer({ permissions: PERMS, isOwner: true }),
    ...guideServer({ steps }),
  ];
  const transport = fixtureTransport(entries, {
    'GET /v1/web/session': { status: 200, body: { state: 'signed_in', displayName: 'Samir Démo' }, headers: new Headers({ [SESSION_PROOF_HEADER]: GUIDE_TEST_PROOF }) },
  });
  const router = createMemoryRouter(appRoutes(), { initialEntries: [path] });
  render(
    <SessionGate transport={transport} queryClient={createQueryClient()}>
      <RouterProvider router={router} />
    </SessionGate>,
  );
  return { router, user: userEvent.setup() };
}

/** End every test on a fully drawn guide: a screen left suspended at cleanup stalls the next test's render. */
export const settled = async (name = 'Ajouter une personne') => {
  await stepLink(name);
  await stepLink(name === 'Ajouter une personne' ? 'Configurer un appareil' : 'إعداد جهاز').catch(() => undefined);
};


export const stepLink = async (name: string) => screen.findByRole('link', { name }, { timeout: 10_000 });
export const bar = () => screen.queryByTestId('guide-return');
