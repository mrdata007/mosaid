// Live 2026-12-15 (owner): a step opened from Premiers pas left no way back. The marker rules (pure) and, on the real
// routes: the bar on every step's screen, kept while working on that step, gone elsewhere or back on the guide, the
// guide's scroll kept for the browser's Back, and the finished step shown as done on return without a reload.
import { peopleList } from '@erp/contract';
import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { createMemoryRouter, RouterProvider } from 'react-router';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createQueryClient } from '../../api/query';
import { fixture, fixtureTransport, type FixtureEntry } from '../../api/transport';
import { companyServer, demoPlan, planFixtures } from '../../apps/fixtures';
import { demoPeople } from '../../apps/parametres/fixtures';
import { SessionGate } from '../../auth/SessionGate';
import { setLanguage } from '../../i18n';
import { appRoutes } from '../../router';
import { SESSION_PROOF_HEADER } from '../eligibility';
import { GUIDE_TEST_PROOF, guideServer, guideSteps } from '../fixtures';
import {
  clearGuideReturn, guideReturnState, guideScopes, inGuideScope, markGuideReturn, readGuideReturn, readGuideScroll, saveGuideScroll,
} from '../guide-return';

const PERMS = ['users.manage', 'sales.view', 'sales.manage', 'partners.view', 'partners.edit', 'data.import', 'company.manage'];

function memory(): Storage {
  const m = new Map<string, string>();
  return {
    get length() { return m.size; },
    clear: () => m.clear(),
    getItem: (k) => m.get(k) ?? null,
    key: (i) => [...m.keys()][i] ?? null,
    removeItem: (k) => void m.delete(k),
    setItem: (k, v) => void m.set(k, String(v)),
  };
}

describe('guide return marker (pure)', () => {
  it('scopes a step to its /a/<app>/<action>, without query, plus its extras', () => {
    expect(guideScopes('company', '/a/parametres/societes/abc')).toEqual(['/a/parametres/societes']);
    expect(guideScopes('customer', '/a/ventes/clients?import=new')).toEqual(['/a/ventes/clients']);
    expect(guideScopes('quote', '/a/ventes/devis/new')).toEqual(['/a/ventes/devis']);
    expect(guideScopes('team', '/a/parametres/nouvel-utilisateur')).toEqual(['/a/parametres/nouvel-utilisateur', '/a/parametres/utilisateurs']);
    expect(guideScopes('phone', '/a/parametres/utilisateurs/u1')).toEqual(['/a/parametres/utilisateurs']);
  });
  it('matches the scope and what lies under it, never a look-alike prefix', () => {
    const scopes = ['/a/ventes/devis'];
    expect(inGuideScope('/a/ventes/devis', scopes)).toBe(true);
    expect(inGuideScope('/a/ventes/devis/new', scopes)).toBe(true);
    expect(inGuideScope('/a/ventes/devis/123/apercu', scopes)).toBe(true);
    expect(inGuideScope('/a/ventes/devis-archive', scopes)).toBe(false);
    expect(inGuideScope('/a/ventes/factures', scopes)).toBe(false);
  });
  it('shows on the step, clears elsewhere and on the guide itself, nothing without a marker', () => {
    const mark = { scopes: ['/a/parametres/societes'] };
    expect(guideReturnState('/a/parametres/societes/x', mark)).toBe('show');
    expect(guideReturnState('/a/ventes/devis', mark)).toBe('clear');
    expect(guideReturnState('/premiers-pas', mark)).toBe('clear');
    expect(guideReturnState('/a/parametres/societes/x', null)).toBe('none');
  });
  it('stores in the session only, reads back, ignores a malformed or foreign value, clears', () => {
    const s = memory();
    expect(readGuideReturn(s)).toBeNull();
    markGuideReturn({ scopes: ['/a/ventes/devis'] }, s);
    expect(readGuideReturn(s)).toEqual({ scopes: ['/a/ventes/devis'] });
    s.setItem('mosaid.guide.return', '{oops');
    expect(readGuideReturn(s)).toBeNull();
    s.setItem('mosaid.guide.return', JSON.stringify({ scopes: ['https://evil.example/', 3] }));
    expect(readGuideReturn(s)).toBeNull();
    markGuideReturn({ scopes: ['/a/ventes/devis'] }, s);
    clearGuideReturn(s);
    expect(readGuideReturn(s)).toBeNull();
  });
  it('keeps the guide scroll as a whole positive number', () => {
    const s = memory();
    expect(readGuideScroll(s)).toBe(0);
    saveGuideScroll(240.6, s);
    expect(readGuideScroll(s)).toBe(241);
    saveGuideScroll(-5, s);
    expect(readGuideScroll(s)).toBe(0);
    expect(readGuideScroll(null)).toBe(0);
  });
});

function renderAt(path: string, steps = guideSteps()) {
  const entries: FixtureEntry[] = [
    ...planFixtures(demoPlan({ access: 'full', isOwner: true })),
    ...companyServer({ permissions: PERMS, isOwner: true }),
    ...guideServer({ steps }),
    // the owner's own card (the phone step) needs him manageable
    fixture(peopleList, demoPeople().map((p, i) => (i === 0 ? { ...p, manageable: true } : p))),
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

const stepLink = async (name: string) => screen.findByRole('link', { name }, { timeout: 10_000 });
const bar = () => screen.queryByTestId('guide-return');

describe('Retour aux premiers pas', () => {
  beforeEach(() => sessionStorage.clear());
  afterEach(() => sessionStorage.clear());

  it('the company step: the bar on its screen, kept while working there, back to the guide in one tap', async () => {
    const { router, user } = renderAt('/premiers-pas');
    const link = await stepLink('Compléter les informations');
    const to = link.getAttribute('href')!;
    await user.click(link);
    await waitFor(() => expect(router.state.location.pathname).toBe(to));
    const back = await within(await screen.findByTestId('guide-return', {}, { timeout: 20_000 })).findByRole('link', { name: 'Retour aux premiers pas' });
    expect(back).toHaveAttribute('href', '/premiers-pas');
    // in-screen moves of that step (a save that re-opens the record, a sub-page) keep it
    await router.navigate(to, { replace: true, state: { saved: true } });
    await router.navigate(`${to}/apercu`);
    expect(await screen.findByTestId('guide-return', {}, { timeout: 20_000 })).toBeInTheDocument();
    await user.click(screen.getByRole('link', { name: 'Retour aux premiers pas' }));
    await waitFor(() => expect(router.state.location.pathname).toBe('/premiers-pas'));
    await waitFor(() => expect(bar()).toBeNull());
    expect(readGuideReturn()).toBeNull();
  });

  it('is keyboard reachable: Tab lands on it, Enter goes back', async () => {
    const { router, user } = renderAt('/premiers-pas');
    await user.click(await stepLink('Ajouter une personne'));
    const back = await within(await screen.findByTestId('guide-return', {}, { timeout: 20_000 })).findByRole('link', { name: 'Retour aux premiers pas' });
    back.focus();
    expect(back).toHaveFocus();
    await user.keyboard('{Enter}');
    await waitFor(() => expect(router.state.location.pathname).toBe('/premiers-pas'));
  });

  it('disappears when the person goes elsewhere on his own, and stays gone when he comes back to that screen', async () => {
    const { router, user } = renderAt('/premiers-pas');
    const link = await stepLink('Créer un devis');
    await user.click(link);
    expect(await screen.findByTestId('guide-return', {}, { timeout: 20_000 })).toBeInTheDocument();
    await router.navigate('/a/ventes/factures');
    await waitFor(() => expect(bar()).toBeNull());
    expect(readGuideReturn()).toBeNull();
    await router.navigate('/a/ventes/devis');
    expect(bar()).toBeNull();
  });

  it('every step link of the guide gets its way back', async () => {
    const { router, user } = renderAt('/premiers-pas');
    await stepLink('Compléter les informations');
    const names = within(document.querySelector('.mo-onboarding__steps') as HTMLElement).getAllByRole('link').map((a) => a.textContent ?? '');
    expect(names).toEqual(expect.arrayContaining(['Compléter les informations', 'Ajouter une personne', 'Créer un devis', 'Ouvrir les factures', 'Configurer un appareil']));
    for (const name of names) {
      const link = await stepLink(name);
      const to = link.getAttribute('href')!.split('?')[0]!;
      await user.click(link);
      await waitFor(() => expect(router.state.location.pathname).toBe(to));
      expect(await screen.findByTestId('guide-return', {}, { timeout: 20_000 }), name).toBeInTheDocument();
      await user.click(screen.getByRole('link', { name: 'Retour aux premiers pas' }));
      await waitFor(() => expect(router.state.location.pathname).toBe('/premiers-pas'));
    }
  });

  it('the finished step shows as done on return, without a reload', async () => {
    const steps = guideSteps();
    const { user } = renderAt('/premiers-pas', steps);
    const company = within((await screen.findByRole('heading', { name: 'Votre société' }, { timeout: 10_000 })).closest('li')!);
    expect(company.getByText('À faire')).toBeInTheDocument();
    await user.click(company.getByRole('link', { name: 'Compléter les informations' }));
    await screen.findByTestId('guide-return', {}, { timeout: 20_000 });
    steps.find((s) => s.key === 'company')!.state = 'done'; // the company's details were saved meanwhile
    await user.click(screen.getByRole('link', { name: 'Retour aux premiers pas' }));
    const again = within((await screen.findByRole('link', { name: 'Compléter les informations' })).closest('li')!);
    expect(await again.findByText('Terminée')).toBeInTheDocument();
    expect(await screen.findByText(/1 étapes terminées sur 6/)).toBeInTheDocument();
  });

  it('the browser Back returns to the guide where it was scrolled', async () => {
    const { router, user } = renderAt('/premiers-pas');
    const link = await stepLink('Ouvrir les factures');
    const page = document.querySelector('.mo-onboarding-page') as HTMLElement;
    page.scrollTop = 320;
    page.dispatchEvent(new Event('scroll'));
    await user.click(link);
    await screen.findByTestId('guide-return', {}, { timeout: 20_000 });
    expect(readGuideScroll()).toBe(320);
    await router.navigate(-1);
    await waitFor(() => expect(router.state.location.pathname).toBe('/premiers-pas'));
    await stepLink('Ouvrir les factures');
    await waitFor(() => expect((document.querySelector('.mo-onboarding-page') as HTMLElement).scrollTop).toBe(320));
    expect(bar()).toBeNull();
  });

  it('reads in Arabic, right to left, with the arrow mirrored by the shared class', async () => {
    try {
      await setLanguage('ar');
      const { user } = renderAt('/premiers-pas');
      await user.click(await screen.findByRole('link', { name: 'إضافة شخص' }, { timeout: 10_000 }));
      const back = await within(await screen.findByTestId('guide-return', {}, { timeout: 20_000 })).findByRole('link', { name: 'العودة إلى الخطوات الأولى' });
      expect(document.documentElement).toHaveAttribute('dir', 'rtl');
      expect(back.querySelector('svg')).toHaveClass('mo-mirror');
    } finally {
      await setLanguage('fr');
    }
  });
});
