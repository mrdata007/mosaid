// « Tout activer en une fois » (docs/owner-setup.md): the whole path, and the bad cases.
import { companyIndustryGet, companySetIndustry, companySetTeamChat, planStatus } from '@erp/contract';
import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { createMemoryRouter, RouterProvider } from 'react-router';
import { afterEach, describe, expect, it } from 'vitest';
import { createQueryClient } from '../../api/query';
import { fixture, fixtureTransport, type Answer } from '../../api/transport';
import { demoPlan } from '../../apps/fixtures';
import { SessionGate } from '../../auth/SessionGate';
import { setLanguage } from '../../i18n';
import { appRoutes } from '../../router';
import { SESSION_PROOF_HEADER } from '../eligibility';
import { GUIDE_TEST_PROOF, guideServer } from '../fixtures';
import { consentLines, safeLines, type SetupFacts } from '../setup/features';
import { setupServer, type SetupSwitches } from '../setup/fixtures';

const WRITES = /^company\.(set_|enable_)/;

function open(path = '/premiers-pas/activer', init: {
  on?: Partial<SetupSwitches>; owner?: boolean; access?: 'full' | 'read_only'; tier?: 'atelier' | 'pro' | 'marches'; refuse?: (op: string) => Answer | undefined; pin?: () => Answer; portalAvailable?: boolean; hidden?: boolean;
} = {}) {
  const server = setupServer(init.on, { owner: init.owner, refuse: init.refuse, portalAvailable: init.portalAvailable });
  const plan = { ...demoPlan({ access: init.access ?? 'full', isOwner: init.owner ?? true }), tier: init.tier ?? 'pro' } as const;
  const transport = fixtureTransport([fixture(planStatus, plan), ...server.entries, ...guideServer({ isOwner: init.owner ?? true, hidden: init.hidden })], {
    'GET /v1/web/session': { status: 200, body: { state: 'signed_in', displayName: 'Samir Démo' }, headers: new Headers({ [SESSION_PROOF_HEADER]: GUIDE_TEST_PROOF }) },
    'POST /v1/web/step-up': () => init.pin?.() ?? { status: 200, body: { ok: true } },
  });
  const router = createMemoryRouter(appRoutes(), { initialEntries: [path] });
  render(
    <SessionGate transport={transport} queryClient={createQueryClient()}>
      <RouterProvider router={router} />
    </SessionGate>,
  );
  const writes = () => transport.calls.filter((c) => WRITES.test(c.name) && c.name !== companySetIndustry.name).map((c) => c.name);
  return { ...server, router, writes, calls: transport.calls, user: userEvent.setup() };
}
const ALL_YES = '/premiers-pas/activer?etape=activate&internet=oui&messages=oui&photos=oui';
const button = (name: string | RegExp) => screen.findByRole('button', { name });
const line = (name: string) => screen.getByText(name).closest('li')!;

afterEach(async () => {
  localStorage.clear();
  await setLanguage('fr');
});

describe('owner setup', () => {
  it('goes from the trade to a ready company, and turns nothing on before the owner taps', async () => {
    const { user, writes, on, router } = open();
    expect(await screen.findByRole('heading', { level: 1, name: 'Votre métier' })).toBeInTheDocument();
    expect(await button('Continuer')).toBeDisabled();
    await user.click(await button('Services'));
    await waitFor(() => expect(screen.getByRole('button', { name: 'Continuer' })).toBeEnabled());
    // one trade saved: still here, free to pick a second
    expect(screen.getByRole('heading', { level: 1, name: 'Votre métier' })).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Continuer' }));

    expect(await screen.findByRole('heading', { level: 1, name: 'Quelques questions' })).toHaveFocus();
    for (const q of [/Internet coupe/, /s’écrire/, /photographier/]) {
      expect(screen.getByRole('button', { name: 'Continuer' })).toBeDisabled();
      await user.click(within(screen.getByRole('group', { name: q })).getByRole('button', { name: 'Oui' }));
    }
    await user.click(screen.getByRole('button', { name: 'Continuer' }));
    expect(writes()).toEqual([]);

    // hiding the building apps is offered to a service company, never ticked for it
    expect(screen.getByRole('checkbox', { name: /Masquer Chantiers/ })).not.toBeChecked();
    await user.click(screen.getByRole('checkbox', { name: /Messages entre collègues/ }));
    await user.click(await button('Tout activer (3)'));
    await waitFor(() => expect(writes()).toEqual(['company.enable_finance_agent', 'company.set_cash_forecast', 'company.set_install_app']));
    expect(within(line('Travail sans internet')).getByText('Activé')).toBeInTheDocument();
    expect(on).toMatchObject({ finance: true, forecast: true, offline: true, messages: false, pack: true, photos: false, text: false });

    // the unticked one is still a choice; « Continuer » is there
    await user.click(await button('Continuer'));
    expect(await screen.findByRole('heading', { level: 1, name: 'Ceci demande votre accord' })).toBeInTheDocument();
    expect(writes()).toHaveLength(3);
    await user.click(await button('Oui, activer : Photos de factures et reçus'));
    await waitFor(() => expect(on.photos).toBe(true));
    await user.click(await button('Continuer'));

    expect(await screen.findByRole('heading', { level: 1, name: 'Mosaid est prêt' })).toBeInTheDocument();
    const active = screen.getByRole('region', { name: 'Activé' });
    expect(within(active).getAllByRole('listitem').map((x) => x.textContent)).toEqual(['Alertes et lettre de la semaine', 'Trésorerie à venir', 'Travail sans internet', 'Photos de factures et reçus']);
    expect(on).toMatchObject({ text: false, voice: false, portal: false, links: false });
    // the phone's Back button goes one step back
    await router.navigate(-1);
    expect(await screen.findByRole('heading', { level: 1, name: 'Ceci demande votre accord' })).toBeInTheDocument();
  });

  it('shows the full Google notice before the assistant goes on, and « Annuler » turns nothing on', async () => {
    const { user, on, writes } = open(ALL_YES.replace('activate', 'consent'));
    await user.click(await button('Oui, activer : Écrire à Mosaid IA'));
    const dialog = await screen.findByRole('dialog');
    expect(dialog).toHaveTextContent('en dehors du Maroc');
    await user.click(within(dialog).getByRole('button', { name: 'Annuler' }));
    expect(writes()).toEqual([]);
    await user.click(await button('Oui, activer : Écrire à Mosaid IA'));
    await user.click(within(await screen.findByRole('dialog')).getByRole('button', { name: 'Oui, activer' }));
    await waitFor(() => expect(on.text).toBe(true));
    expect(on.voice).toBe(false);
  });

  it('keeps the others on when one fails, and « Réessayer » repairs that one alone', async () => {
    let cut = true;
    const { user, on, writes } = open(ALL_YES, { refuse: (op) => (cut && op === companySetTeamChat.name ? { status: 500, body: { code: 'internal' } } : undefined) });
    await user.click(await button('Tout activer (4)'));
    const failed = await waitFor(() => {
      const l = line('Messages entre collègues');
      expect(l).toHaveTextContent('Pas activé.');
      return l;
    });
    expect(on).toMatchObject({ finance: true, forecast: true, offline: true, messages: false });
    expect(await button('Continuer')).toBeEnabled();
    cut = false;
    const before = writes().length;
    await user.click(within(failed).getByRole('button', { name: 'Réessayer' }));
    await waitFor(() => expect(on.messages).toBe(true));
    expect(writes().slice(before)).toEqual([companySetTeamChat.name]);
  });

  it('asks the PIN once; without it that line alone stays off and says why', async () => {
    const { user, on } = open(ALL_YES, { refuse: (op) => (op === 'company.enable_finance_agent' ? { status: 401, body: { code: 'pin_required' } } : undefined) });
    await user.click(await button('Tout activer (4)'));
    await user.click(await button('Annuler'));
    await waitFor(() => expect(line('Alertes et lettre de la semaine')).toHaveTextContent('Code PIN non saisi.'));
    await waitFor(() => expect(on.messages).toBe(true));
    expect(on).toMatchObject({ finance: false, offline: true, forecast: true });
  });

  it('shows what is already on when the owner comes back, and answers « yes » for it', async () => {
    const { writes } = open('/premiers-pas/activer?etape=questions', { on: { offline: true, messages: true, photos: true } });
    for (const q of [/Internet coupe/, /s’écrire/, /photographier/]) {
      expect(within(await screen.findByRole('group', { name: q })).getByRole('button', { name: 'Oui' })).toHaveAttribute('aria-pressed', 'true');
    }
    expect(screen.getByRole('button', { name: 'Continuer' })).toBeEnabled();
    expect(writes()).toEqual([]);
  });

  it('on Atelier says which plan has the forecast and the customer area, and never calls them', async () => {
    const { user, writes } = open(ALL_YES, { tier: 'atelier', portalAvailable: false });
    await user.click(await button('Tout activer (3)'));
    expect(within(line('Trésorerie à venir')).getByRole('link', { name: 'Disponible avec Pro' })).toHaveAttribute('href', '/abonnement');
    await waitFor(() => expect(writes()).toHaveLength(3));
    expect(writes()).not.toContain('company.set_cash_forecast');
    await user.click(await button('Continuer'));
    await waitFor(() => expect(within(line('Espace client')).getByRole('link', { name: 'Disponible avec Pro' })).toBeInTheDocument());
  });

  it('is refused to anyone but the owner, and to an owner who can only read', async () => {
    const { calls } = open(ALL_YES, { owner: false });
    expect(await screen.findByRole('alert')).toHaveTextContent('Seul le propriétaire');
    expect(screen.queryByRole('button', { name: /Tout activer/ })).toBeNull();
    expect(calls.some((c) => c.name === companyIndustryGet.name)).toBe(false);
  });

  it('says so when the subscription only allows reading', async () => {
    open(ALL_YES, { access: 'read_only' });
    expect(await screen.findByText(/Votre abonnement ne permet pas/)).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /Tout activer/ })).toBeNull();
  });

  it('speaks Arabic', async () => {
    await setLanguage('ar');
    open(ALL_YES);
    expect(await button('تفعيل الكل (4)')).toBeInTheDocument();
  });

  it('invites on Accueil an owner whose guide is put away, until they hide it', async () => {
    const { user } = open('/a/accueil/accueil', { hidden: true });
    expect(await screen.findByRole('link', { name: /Tout activer en une fois/ })).toHaveAttribute('href', '/premiers-pas/activer');
    await user.click(await button('Masquer'));
    expect(screen.queryByRole('link', { name: /Tout activer en une fois/ })).toBeNull();
  });

  it('does not invite when nothing is left off', async () => {
    const { calls } = open('/a/accueil/accueil', { hidden: true, on: { finance: true, messages: true, offline: true } });
    await waitFor(() => expect(calls.some((c) => c.name === 'finance_agent.status')).toBe(true));
    await screen.findAllByRole('heading');
    expect(screen.queryByRole('link', { name: /Tout activer en une fois/ })).toBeNull();
  });
});

describe('what the setup offers', () => {
  const facts: SetupFacts = {
    industries: ['services'], tier: 'pro', constructionPack: true, finance: 'off', forecast: 'off', offline: 'off', messages: 'off',
    photos: 'off', text: 'off', voice: 'off', portal: 'off', links: 'off',
  };
  const ids = (f: Partial<SetupFacts>) => safeLines({ ...facts, ...f }, {}).map((l) => l.id);

  it('never puts in the one button what leaves the company', () => {
    const yes = { internet: true, messages: true, photos: true };
    expect(safeLines(facts, yes).map((l) => l.id)).toEqual(['finance', 'forecast', 'offline', 'messages', 'hideConstruction']);
    expect(consentLines(facts, yes).map((l) => l.id)).toEqual(['photos', 'text', 'voice', 'portal', 'links']);
    expect(consentLines(facts, {}).map((l) => l.id)).not.toContain('photos');
  });

  it('offers to hide the building apps only to a company that surely does not build', () => {
    expect(ids({})).toContain('hideConstruction');
    expect(ids({ industries: [] })).not.toContain('hideConstruction');
    expect(ids({ industries: ['services', 'autre'] })).not.toContain('hideConstruction');
    expect(ids({ tier: 'marches' })).not.toContain('hideConstruction');
    expect(ids({ industries: ['services', 'peinture'] })).toEqual(['finance', 'forecast', 'construction']);
  });

  it('leaves out what this server does not offer', () => {
    expect(ids({ finance: 'absent', forecast: 'absent', constructionPack: false })).toEqual([]);
  });
});

