import { companySetIndustry, onboardingHide, onboardingSetLater, onboardingStatus, type OnboardingStatus } from '@erp/contract';
import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { createMemoryRouter, RouterProvider } from 'react-router';
import { describe, expect, it } from 'vitest';
import { createQueryClient } from '../../api/query';
import { failure, fixture, fixtureTransport, type FixtureEntry } from '../../api/transport';
import { companyServer, demoPlan, planFixtures } from '../../apps/fixtures';
import { APPS } from '../../apps/registry';
import { SessionGate } from '../../auth/SessionGate';
import { setLanguage } from '../../i18n';
import { appRoutes } from '../../router';
import { guideDestination } from '../destinations';
import { fetchGuideStatus, SESSION_PROOF_HEADER, showsGuideCard } from '../eligibility';
import { GUIDE_TEST_PROOF, guideServer, guideSteps } from '../fixtures';
import { QuoteGuideHint } from '../../apps/ventes/QuoteGuideHint';
import { readGuideStatus, shouldDismiss } from '../status';

const COMPLETE: OnboardingStatus = { isOwner: true, hidden: false, steps: guideSteps('done'), done: 6, total: 6 };

function renderGuide(initialPath: string, { blocked = false, owner = true, permissions = ['users.manage'], entries = guideServer({ isOwner: owner }) }: {
  blocked?: boolean;
  owner?: boolean;
  permissions?: string[];
  entries?: FixtureEntry[];
} = {}) {
  const transport = fixtureTransport(
    [...planFixtures(demoPlan({ access: blocked ? 'blocked' : 'full', isOwner: owner })), ...companyServer({ permissions, isOwner: owner }), ...entries],
    {
      'GET /v1/web/session': {
        status: 200,
        body: { state: 'signed_in', displayName: 'Samir Démo' },
        headers: new Headers({ [SESSION_PROOF_HEADER]: GUIDE_TEST_PROOF }),
      },
    },
  );
  const router = createMemoryRouter(appRoutes(), { initialEntries: [initialPath] });
  render(
    <SessionGate transport={transport} queryClient={createQueryClient()}>
      <RouterProvider router={router} />
    </SessionGate>,
  );
  return { router, user: userEvent.setup(), calls: transport.calls };
}

describe('first-day guide', () => {
  it('shows the card at the top of Accueil and uses live progress', async () => {
    const steps = guideSteps();
    steps[0]!.state = 'done';
    renderGuide('/a/accueil/accueil', { entries: guideServer({ steps }) });
    const workspace = await screen.findByText('1 étapes terminées sur 6');
    // the card sits at the top of Accueil: inside the page, right under its title row, before the figures
    const home = workspace.closest('.o-homepage');
    expect(home).toBeTruthy();
    const card = workspace.closest('.mo-onboarding__card') as HTMLElement;
    expect(card.previousElementSibling).toHaveClass('o-home__head');
    const today = home!.querySelector('.o-home__today');
    if (today) expect(card.compareDocumentPosition(today) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(screen.getByRole('link', { name: /Premiers pas/ })).toHaveAttribute('href', '/premiers-pas');
  });

  // Live 2026-12-14: in the shell, main.o-action-manager clips (it never scrolls), so the guide must sit in its own
  // .o-content scroller like every other screen, or the steps under the first one are unreachable at 1280 x 631.
  // The layout itself (scroll to the last step and its button) is measured in e2e/premiers-pas-scroll.spec.ts.
  it.each([false, true])('puts the guide inside the scrolling .o-content (blocked access: %s), last step included', async (blocked) => {
    renderGuide('/premiers-pas', { blocked });
    const last = await screen.findByRole('heading', { name: 'Votre téléphone' });
    const scroller = last.closest('.o-content');
    expect(scroller).toBeTruthy();
    expect(scroller!.querySelector('h1#onboarding-title')).toBeTruthy();
    if (!blocked) expect(scroller!.parentElement?.closest('.o-action-manager')).toBeTruthy();
  });

  it('dismisses the owner’s completed card on Accueil without opening the guide', async () => {
    const { calls } = renderGuide('/a/accueil/accueil', { entries: guideServer({ steps: guideSteps('done') }) });
    await waitFor(() => expect(calls.filter(({ name }) => name === onboardingHide.name)).toHaveLength(1));
    expect(screen.queryByRole('link', { name: /Premiers pas/ })).toBeNull();
  });

  it('leaves a manager’s completed subset suppressed locally', async () => {
    const steps = guideSteps('done').filter(({ key }) => key === 'team');
    const { calls } = renderGuide('/a/accueil/accueil', { owner: false, entries: guideServer({ isOwner: false, steps }) });
    await waitFor(() => expect(calls.filter(({ name }) => name === onboardingStatus.name)).toHaveLength(1));
    expect(screen.queryByRole('link', { name: /Premiers pas/ })).toBeNull();
    expect(calls.filter(({ name }) => name === onboardingHide.name)).toHaveLength(0);
  });

  it('makes the locked guide reachable and keeps later/reset and hide available', async () => {
    const { user, calls } = renderGuide('/', { blocked: true });
    expect(await screen.findByRole('link', { name: 'Voir les offres' })).toBeInTheDocument();
    await user.click(await screen.findByRole('link', { name: 'Premiers pas' }));
    expect(await screen.findByRole('heading', { name: 'Premiers pas' })).toBeInTheDocument();
    expect(await screen.findByText(/Les actions de configuration sont indisponibles/)).toBeInTheDocument();
    expect(screen.queryByRole('link', { name: 'Créer un devis' })).toBeNull();

    const data = within(screen.getByRole('heading', { name: 'Vos données' }).closest('li')!);
    await user.click(data.getByRole('button', { name: 'Faire plus tard' }));
    expect(await data.findByText('Plus tard')).toBeInTheDocument();
    await user.click(data.getByRole('button', { name: 'Reprendre' }));
    expect(await data.findByText('À faire')).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Masquer' }));
    await waitFor(() => expect(screen.queryByRole('button', { name: 'Masquer' })).toBeNull());
    expect(await screen.findByRole('heading', { name: 'Vos données' })).toBeInTheDocument();
    expect(calls.filter(({ name }) => name === 'onboarding.hide')).toEqual([
      { name: 'onboarding.hide', input: {}, headers: { [SESSION_PROOF_HEADER]: GUIDE_TEST_PROOF } },
    ]);
    expect(calls.filter(({ name }) => name === onboardingSetLater.name)).toEqual([
      { name: onboardingSetLater.name, input: { key: 'data', later: true }, headers: { [SESSION_PROOF_HEADER]: GUIDE_TEST_PROOF } },
      { name: onboardingSetLater.name, input: { key: 'data', later: false }, headers: { [SESSION_PROOF_HEADER]: GUIDE_TEST_PROOF } },
    ]);
    expect(calls.some(({ name }) => name.includes('step_up') || name === 'people.list')).toBe(false);
  });

  it('leaves a step unchanged when the cookie switches after the guide loads', async () => {
    const { user, calls } = renderGuide('/premiers-pas', {
      blocked: true,
      entries: [failure(onboardingSetLater, 409, 'stale'), ...guideServer()],
    });
    const heading = await screen.findByRole('heading', { name: 'Vos données' });
    const data = within(heading.closest('li')!);
    await user.click(data.getByRole('button', { name: 'Faire plus tard' }));
    expect(await screen.findByText('La modification n’a pas été enregistrée.')).toBeInTheDocument();
    expect(data.getByText('À faire')).toBeInTheDocument();
    expect(calls.filter(({ name }) => name === onboardingSetLater.name)).toEqual([
      { name: onboardingSetLater.name, input: { key: 'data', later: true }, headers: { [SESSION_PROOF_HEADER]: GUIDE_TEST_PROOF } },
    ]);
  });

  it('probes a completed company on the lock screen and dismisses only once the guide opens', async () => {
    const { user, calls } = renderGuide('/', { blocked: true, entries: guideServer({ steps: guideSteps('done') }) });
    const link = await screen.findByRole('link', { name: 'Premiers pas' });
    expect(calls.filter(({ name }) => name.startsWith('onboarding.')).map(({ name }) => name)).toEqual([onboardingStatus.name]);
    await user.click(link);
    expect(await screen.findByText('6 étapes terminées sur 6')).toBeInTheDocument();
    expect(calls.filter(({ name }) => name === onboardingHide.name)).toHaveLength(1);
  });

  it('lets an eligible manager reopen a hidden guide from general settings', async () => {
    const { user, calls } = renderGuide('/a/parametres/general', {
      owner: false,
      entries: guideServer({ isOwner: false, hidden: true, steps: [{ key: 'team', state: 'open', destinations: ['team'] }] }),
    });
    await user.click(await screen.findByRole('link', { name: 'Ouvrir le guide' }));
    expect(await screen.findByRole('heading', { name: 'Votre équipe' })).toBeInTheDocument();
    expect(screen.queryByRole('heading', { name: 'Votre société' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Masquer' })).toBeNull();
    expect(calls.some(({ name }) => name === 'onboarding.hide')).toBe(false);
  });

  it('does not disclose steps when a workshop person tries a locked guide deep link', async () => {
    renderGuide('/premiers-pas', { blocked: true, owner: false, permissions: [], entries: [failure(onboardingStatus, 403, 'forbidden_role')] });
    expect(await screen.findByText(/Ce guide est réservé/)).toBeInTheDocument();
    expect(screen.queryByRole('heading', { name: 'Votre société' })).toBeNull();
  });

  it('localizes the guide and guides quote creation only when arriving from it', async () => {
    try {
      await setLanguage('ar');
      renderGuide('/premiers-pas', { blocked: true });
      expect(await screen.findByRole('heading', { name: 'الخطوات الأولى' })).toBeInTheDocument();
      expect(document.documentElement).toHaveAttribute('dir', 'rtl');
      const { rerender } = render(<QuoteGuideHint state={null} />);
      expect(await screen.findAllByText(/اختر زبونًا/)).toHaveLength(1);
      rerender(<QuoteGuideHint state={{ onboarding: true }} />);
      await waitFor(() => expect(screen.getAllByText(/اختر زبونًا/)).toHaveLength(2));
    } finally {
      await setLanguage('fr');
    }
  });

  it('finds a permitted import alias', () => {
    const granted = new Set(['data.import', 'partners.view', 'partners.edit', 'contacts.use']);
    expect(guideDestination('customer', APPS.filter((app) => app.id !== 'ventes'), granted, undefined, undefined)).toBe('/a/contacts/contacts?import=new');
    granted.delete('data.import');
    expect(guideDestination('customer', APPS, granted, undefined, undefined)).toBeUndefined();
  });
});

describe('industry step (1370)', () => {
  const stepOf = async (name: string) => within((await screen.findByRole('heading', { name })).closest('li')!);

  it('asks the trade first, saves on one tap, counts it in the progress and lets the owner add more', async () => {
    const { user, calls } = renderGuide('/premiers-pas');
    const headings = await screen.findAllByRole('heading', { level: 2 });
    expect(headings[0]).toHaveTextContent('Votre métier');
    expect(await screen.findByText('0 étapes terminées sur 6')).toBeInTheDocument();
    const step = await stepOf('Votre métier');
    await user.click(await step.findByRole('button', { name: 'Menuiserie' }));
    expect(await screen.findByText('1 étapes terminées sur 6')).toBeInTheDocument();
    expect(calls.filter(({ name }) => name === companySetIndustry.name).map(({ input }) => input)).toEqual([
      { industries: ['menuiserie'], primary: 'menuiserie' },
    ]);
    expect(await step.findByText('Terminée')).toBeInTheDocument();
    await user.click(step.getByRole('button', { name: 'Peinture' }));
    await waitFor(() => expect(calls.filter(({ name }) => name === companySetIndustry.name).at(-1)?.input).toEqual({ industries: ['menuiserie', 'peinture'], primary: 'menuiserie' }));
    expect(step.getByRole('group', { name: 'Activité principale' })).toBeInTheDocument();
  });

  it('can be skipped and resumed like the other steps, without counting as done', async () => {
    const { user, calls } = renderGuide('/premiers-pas');
    const step = await stepOf('Votre métier');
    await user.click(await step.findByRole('button', { name: 'Faire plus tard' }));
    expect(await step.findByText('Plus tard')).toBeInTheDocument();
    expect(screen.getByText('0 étapes terminées sur 6')).toBeInTheDocument();
    await user.click(step.getByRole('button', { name: 'Reprendre' }));
    expect(await step.findByText('À faire')).toBeInTheDocument();
    expect(calls.filter(({ name }) => name === onboardingSetLater.name).map(({ input }) => input)).toEqual([
      { key: 'industry', later: true }, { key: 'industry', later: false },
    ]);
  });

  it('shows the converted request trade preselected and stores nothing until the owner confirms', async () => {
    const { user, calls } = renderGuide('/premiers-pas', { entries: guideServer({ suggested: 'btp_gros_oeuvre' }) });
    const step = await stepOf('Votre métier');
    expect(await step.findByText(/D’après votre demande : BTP, gros œuvre/)).toBeInTheDocument();
    expect(step.getByRole('button', { name: 'BTP, gros œuvre' })).toHaveAttribute('aria-pressed', 'true');
    expect(step.getByRole('button', { name: 'Menuiserie' })).toHaveAttribute('aria-pressed', 'false');
    expect(calls.some(({ name }) => name === companySetIndustry.name)).toBe(false);
    expect(screen.getByText('0 étapes terminées sur 6')).toBeInTheDocument();
    await user.click(step.getByRole('button', { name: 'Oui, confirmer' }));
    expect(await screen.findByText('1 étapes terminées sur 6')).toBeInTheDocument();
    expect(calls.filter(({ name }) => name === companySetIndustry.name).map(({ input }) => input)).toEqual([
      { industries: ['btp_gros_oeuvre'], primary: 'btp_gros_oeuvre' },
    ]);
    expect(step.queryByText(/D’après votre demande/)).toBeNull();
  });

  it('offers the tiles in Arabic, right to left', async () => {
    try {
      await setLanguage('ar');
      const { user, calls } = renderGuide('/premiers-pas');
      expect(await screen.findByRole('heading', { name: 'نشاطكم' })).toBeInTheDocument();
      expect(document.documentElement).toHaveAttribute('dir', 'rtl');
      await user.click(await screen.findByRole('button', { name: 'النجارة' }));
      await waitFor(() => expect(calls.filter(({ name }) => name === companySetIndustry.name).map(({ input }) => input)).toEqual([
        { industries: ['menuiserie'], primary: 'menuiserie' },
      ]));
      expect(await screen.findByRole('button', { name: 'النجارة', pressed: true })).toBeInTheDocument();
    } finally {
      await setLanguage('fr');
    }
  });

  it('keeps the tiles off a locked account but still lets the owner skip the step', async () => {
    renderGuide('/premiers-pas', { blocked: true });
    const step = await stepOf('Votre métier');
    expect(await step.findByRole('button', { name: 'Faire plus tard' })).toBeInTheDocument();
    expect(step.queryByRole('button', { name: 'Menuiserie' })).toBeNull();
  });
});

describe('permanent dismissal after the owner observes completion', () => {
  it('rejects subsets, duplicate steps, later steps, previously hidden status and managers', () => {
    expect(shouldDismiss(COMPLETE)).toBe(true);
    expect(shouldDismiss({ ...COMPLETE, steps: COMPLETE.steps.slice(1) })).toBe(false);
    expect(shouldDismiss({ ...COMPLETE, steps: [...COMPLETE.steps.slice(1), COMPLETE.steps[1]!] })).toBe(false);
    expect(shouldDismiss({ ...COMPLETE, steps: [{ ...COMPLETE.steps[0]!, state: 'later' }, ...COMPLETE.steps.slice(1)] })).toBe(false);
    expect(shouldDismiss({ ...COMPLETE, hidden: true })).toBe(false);
    expect(shouldDismiss({ ...COMPLETE, isOwner: false })).toBe(false);
    expect(showsGuideCard({ ...COMPLETE, isOwner: false })).toBe(false);
  });

  it('coalesces owner observations and rereads the current status', async () => {
    const transport = fixtureTransport(guideServer({ steps: guideSteps('done') }));
    const identity = {};
    const observe = () => readGuideStatus(transport, identity, GUIDE_TEST_PROOF, () => true);
    const statuses = await Promise.all([observe(), observe()]);
    expect(statuses.every(({ hidden }) => hidden)).toBe(true);
    expect(transport.calls.filter(({ name }) => name === onboardingHide.name)).toHaveLength(1);
    expect(transport.calls.at(-1)?.name).toBe(onboardingStatus.name);
  });

  it('skips a stale result and retries a failed hide only on a fresh observation', async () => {
    const transport = fixtureTransport([failure(onboardingHide, 503, 'network'), ...guideServer({ steps: guideSteps('done') })]);
    const identity = {};
    let current = true;
    const previous = readGuideStatus(transport, identity, GUIDE_TEST_PROOF, () => current);
    current = false;
    expect((await previous).hidden).toBe(false);
    expect(transport.calls.map(({ name }) => name)).toEqual([onboardingStatus.name]);
    expect((await readGuideStatus(transport, identity, GUIDE_TEST_PROOF, () => true)).hidden).toBe(false);
    expect((await readGuideStatus(transport, identity, GUIDE_TEST_PROOF, () => true)).hidden).toBe(true);
    expect(transport.calls.filter(({ name }) => name === onboardingHide.name)).toHaveLength(2);
  });

  it('keeps an already hidden company suppressed when progress regresses', async () => {
    const status = { ...COMPLETE, hidden: true, steps: guideSteps(), done: 0 };
    const transport = fixtureTransport([fixture(onboardingStatus, status)]);
    expect(showsGuideCard(await readGuideStatus(transport, {}, null, () => true))).toBe(false);
    expect(transport.calls.map(({ name }) => name)).toEqual([onboardingStatus.name]);
  });

  it('keeps eligibility checks read-only and requires a session proof for an observed dismissal', async () => {
    const probe = fixtureTransport(guideServer({ steps: guideSteps('done') }));
    expect(await fetchGuideStatus(probe, GUIDE_TEST_PROOF)).toMatchObject({ hidden: false });
    expect(probe.calls.map(({ name }) => name)).toEqual([onboardingStatus.name]);
    const noProof = fixtureTransport([fixture(onboardingStatus, COMPLETE)]);
    expect(await readGuideStatus(noProof, {}, null, () => true)).toMatchObject({ hidden: false });
    expect(noProof.calls.map(({ name }) => name)).toEqual([onboardingStatus.name]);
  });

  it('rejects status fetched with a different tab’s cookie before attempting to dismiss', async () => {
    const switched = fixtureTransport(guideServer({ steps: guideSteps('done'), proof: 'other-session-proof' }));
    await expect(readGuideStatus(switched, {}, GUIDE_TEST_PROOF, () => true)).rejects.toMatchObject({ code: 'stale' });
    expect(switched.calls.map(({ name }) => name)).toEqual([onboardingStatus.name]);
  });

  it('sends only the observed proof if the cookie switches after a status response', async () => {
    const switched = fixtureTransport([failure(onboardingHide, 409, 'stale'), ...guideServer({ steps: guideSteps('done') })]);
    await expect(readGuideStatus(switched, {}, GUIDE_TEST_PROOF, () => true)).rejects.toMatchObject({ code: 'stale' });
    expect(switched.calls).toEqual([
      { name: onboardingStatus.name, input: {} },
      { name: onboardingHide.name, input: {}, headers: { [SESSION_PROOF_HEADER]: GUIDE_TEST_PROOF } },
    ]);
  });
});
