// Plan 4b Brief W (trial screens): the gold trial strip (owner only, N = 30 / 7 / 1 / 0, hidden for the day
// only above 7, never a negative N), the red read-only strip per role, the lock page with sign-out, the
// /abonnement cards (Western digits, contact link only when configured) and the two account_* codes handled in
// one place (client hook -> plan.status read again, toast with the plain sentence, never a code).
import { aiCreditsStatus, mePermissions, ordersCancel, planStatus } from '@erp/contract';
import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { createMemoryRouter, RouterProvider } from 'react-router';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { createClient } from '../../api/client';
import { ApiFailure } from '../../api/errors';
import { createQueryClient } from '../../api/query';
import { failure, fixture, fixtureTransport, type FixtureEntry } from '../../api/transport';
import { companyServer, demoPlan, type DemoPlan } from '../../apps/fixtures';
import { FORM_ORDERS, ordersServer } from '../../apps/ventes/commandes.fixtures';
import { salesServer } from '../../apps/ventes/fixtures';
import { chatterServer } from '../../apps/chatter-fixtures';
import { SessionGate } from '../../auth/SessionGate';
import '../../i18n';
import { i18n, setLanguage } from '../../i18n';
import { appRoutes } from '../../router';
import { ShellConfigProvider, type ViewRenderers } from '../../shell/context';
import { FormView } from '../../views/form/FormView';
import { contactHref, CONTACT_PLACEHOLDER } from '../contact';
import { trialKey } from '../context';
import { todayKey } from '../PlanShell';
import { creditFixture, withOffers } from './offers.fixtures';

const VIEWS: ViewRenderers = {
  form: (p) => (p.action.form && p.recordId ? <FormView def={p.action.form} recordId={p.recordId} /> : null),
};

function renderAt(path: string, plans: DemoPlan[], opts: { ops?: FixtureEntry[]; permissions?: string[] } = {}) {
  // like the server: signed in until logout, then signed out (logout reads the session again, 0155)
  let signedIn = true;
  const transport = fixtureTransport(
    [
      fixture(mePermissions, opts.permissions ?? ['sales.view', 'sales.manage']),
      ...plans.map((p) => fixture(planStatus, p)),
      ...(opts.ops ?? []),
      fixture(aiCreditsStatus, creditFixture()),
      ...companyServer(),
      ...ordersServer(),
      ...salesServer().entries,
      ...chatterServer().entries,
    ],
    {
      'GET /v1/web/session': () => ({ status: 200, body: { state: signedIn ? 'signed_in' : 'signed_out', displayName: 'Samir' } }),
      'POST /v1/web/logout': () => {
        signedIn = false;
        return { status: 200, body: { ok: true } };
      },
    },
  );
  const router = createMemoryRouter(appRoutes(), { initialEntries: [path] });
  render(
    <SessionGate transport={transport} queryClient={createQueryClient()}>
      <ShellConfigProvider views={VIEWS}>
        <RouterProvider router={router} />
      </ShellConfigProvider>
    </SessionGate>,
  );
  return { router, user: userEvent.setup(), calls: (name: string) => transport.calls.filter((c) => c.name === name) };
}

const strip = () => document.querySelector('.o-plan-strip');

beforeEach(() => localStorage.clear());
afterEach(() => vi.unstubAllEnvs());

describe('indigo trial bar (owner, trial, full access)', () => {
  it.each([
    [30, 'Essai gratuit : encore 30 jours.', true],
    [7, 'Essai gratuit : encore 7 jours.', true],
    [3, 'Essai gratuit : encore 3 jours.', true],
    [2, 'Dans 2 jours, votre compte passera en lecture seule. Vous pourrez consulter vos documents, sans pouvoir les modifier.', false],
    [1, 'Demain, votre compte passera en lecture seule. Vous pourrez consulter vos documents, sans pouvoir les modifier.', false],
  ])('N = %i: "%s"; may be hidden for the day: %s', async (n, text, hideable) => {
    renderAt('/', [demoPlan({ daysLeft: n })]);
    expect(await screen.findByText(text)).toBeInTheDocument();
    expect(strip()).toHaveAttribute('data-tone', 'trial');
    // above the navbar, inside the frame
    expect(strip()!.nextElementSibling).toHaveClass('o-navbar');
    const offers = within(strip() as HTMLElement).getByRole('link', { name: 'Voir les offres' });
    expect(offers).toHaveAttribute('href', '/abonnement');
    // the indigo bar's nudging arrow sits after the words, hidden from screen readers (the name stays the same)
    expect(offers.querySelector('svg.o-plan-strip__arrow')).toHaveAttribute('aria-hidden', 'true');
    expect(!!within(strip() as HTMLElement).queryByRole('button', { name: "Masquer pour aujourd'hui" })).toBe(hideable);
  });

  it('hidden for the day (kept in this browser, keyed by the date); back the next day', async () => {
    const { user } = renderAt('/', [demoPlan({ daysLeft: 20 })]);
    await user.click(await screen.findByRole('button', { name: "Masquer pour aujourd'hui" }));
    expect(strip()).toBeNull();
    expect(localStorage.getItem('mosaid.v1.trialStrip.hiddenOn')).toBe(JSON.stringify(todayKey()));
    expect(todayKey(new Date(2026, 10, 18, 23, 59))).toBe('2026-11-18');
  });

  it('a hide stored for today does not hide the strip once 2 days or less are left', async () => {
    localStorage.setItem('mosaid.v1.trialStrip.hiddenOn', JSON.stringify(todayKey()));
    renderAt('/', [demoPlan({ daysLeft: 2 })]);
    expect(await screen.findByText('Dans 2 jours, votre compte passera en lecture seule. Vous pourrez consulter vos documents, sans pouvoir les modifier.')).toBeInTheDocument();
  });

  it('a 7-day trial (new companies, 1560 / 1574): days 1-5 are calm and dismissible, last 2 days warn', async () => {
    for (let n = 7; n >= 3; n--) {
      expect(trialKey(demoPlan({ daysLeft: n }))).toEqual({ key: 'trial.days', n });
    }
    expect(trialKey(demoPlan({ daysLeft: 2 }))).toEqual({ key: 'warning.beforeEdit', n: 2 });
    expect(trialKey(demoPlan({ daysLeft: 1 }))).toEqual({ key: 'warning.tomorrowEdit', n: 1 });
    renderAt('/', [demoPlan({ daysLeft: 7 })]);
    expect(await screen.findByText('Essai gratuit : encore 7 jours.')).toBeInTheDocument();
    expect(within(strip() as HTMLElement).getByRole('button', { name: "Masquer pour aujourd'hui" })).toBeInTheDocument();
  });

  it('a non-owner sees no gold strip; an active company none; a negative N is never printed', async () => {
    renderAt('/', [demoPlan({ daysLeft: 12, isOwner: false })]);
    await screen.findByRole('link', { name: /^Menu d'accueil/ });
    expect(strip()).toBeNull();
    expect(trialKey(demoPlan({ state: 'active' }))).toBeNull();
    // Day 0 is the first read-only day: the server never sends it with full access, so there is no text for it.
    expect(trialKey({ state: 'trial', access: 'full', daysLeft: 0, trialEndsOn: '2026-11-18', isOwner: true })).toBeNull();
    expect(trialKey({ state: 'trial', access: 'full', daysLeft: -1, trialEndsOn: '2026-11-17', isOwner: true })).toBeNull();
    expect(trialKey({ state: 'trial', access: 'full', daysLeft: null, trialEndsOn: null, isOwner: true })).toBeNull();
  });
});

describe('red read-only strip (everyone)', () => {
  it('owner: the owner sentence + Voir les offres; no day count', async () => {
    renderAt('/', [demoPlan({ access: 'read_only', daysLeft: -3 })]);
    expect(await screen.findByText('Essai terminé. Vous pouvez consulter et imprimer vos documents, mais vous ne pouvez plus rien ajouter.')).toBeInTheDocument();
    expect(strip()).toHaveAttribute('data-tone', 'read-only');
    expect(within(strip() as HTMLElement).getByRole('link', { name: 'Voir les offres' })).toBeInTheDocument();
    expect(strip()!.querySelector('.o-plan-strip__arrow')).toBeNull(); // the arrow belongs to the trial bar only
    expect(strip()!.textContent).not.toMatch(/\d/);
  });

  it('others: "Compte en lecture seule. Parlez-en au propriétaire." and no link', async () => {
    renderAt('/', [demoPlan({ access: 'read_only', isOwner: false })]);
    expect(await screen.findByText('Compte en lecture seule. Parlez-en au propriétaire.')).toBeInTheDocument();
    expect(within(strip() as HTMLElement).queryByRole('link')).toBeNull();
  });
});

describe('owner subscription transfer', () => {
  it('reveals the configured beneficiary and the proof instruction to the paying owner', async () => {
    const rib = '011519000001205000534921';
    const subscriptionPayment = { rib, holder: 'RISMA Technologies SASU', bank: 'Banque test' };
    const { user } = renderAt('/', [{ ...demoPlan({ access: 'read_only', daysLeft: -29 }), subscriptionPayment }]);
    expect(await screen.findByText('Demain, l’accès à vos documents sera bloqué.')).toBeVisible();
    const area = strip() as HTMLElement;
    await user.click(within(area).getByText('Paiement par virement bancaire'));
    expect(within(area).getByText(rib)).toBeVisible();
    expect(within(area).getByText('Bénéficiaire RISMA Technologies SASU')).toBeVisible();
    expect(within(area).getByText('Banque Banque test')).toBeVisible();
    expect(within(area).getByText('Après le virement, envoyez la preuve de paiement à votre interlocuteur Mosaid.')).toBeVisible();
  });
});

describe('Arabic day counts use the right dual and plural forms', () => {
  beforeAll(async () => setLanguage('ar', document, ''));
  afterAll(async () => setLanguage('fr', document, ''));
  const ar = (key: string, count: number) => (i18n.t as unknown as (k: string, o: object) => string)(key, { ns: 'plan', lng: 'ar', count });
  it.each([
    [1, 'بعد يوم واحد، '],
    [2, 'بعد يومين، '],
    [3, 'بعد 3 أيام، '],
    [7, 'بعد 7 أيام، '],
    [10, 'بعد 10 أيام، '],
    [11, 'بعد 11 يوماً، '],
    [29, 'بعد 29 يوماً، '],
  ])('warning before read-only, %i day(s)', (n, start) => {
    expect(ar('warning.beforeEdit', n).startsWith(start)).toBe(true);
    expect(ar('warning.beforeBlock', n).startsWith(start)).toBe(true);
  });

  it.each([
    [1, 'تجربة مجانية: يتبقى لك يوم واحد.'],
    [2, 'تجربة مجانية: يتبقى لك يومان.'],
    [8, 'تجربة مجانية: يتبقى لك 8 أيام.'],
    [30, 'تجربة مجانية: يتبقى لك 30 يوماً.'],
  ])('trial strip, %i day(s)', (n, text) => {
    expect(ar('trial.days', n)).toBe(text);
  });

  it('never prints the numeral 2 beside a plural noun', () => {
    expect(ar('warning.beforeEdit', 2)).not.toMatch(/بعد 2/);
  });
});

describe('account_* refusals, handled in one place', () => {
  it('client: 403 account_read_only / account_blocked -> onAccountRefused(code), the call fails once, no retry', async () => {
    for (const code of ['account_read_only', 'account_blocked'] as const) {
      const t = fixtureTransport([failure(ordersCancel, 403, code)]);
      const seen: string[] = [];
      const client = createClient(t, { onAccountRefused: (c) => seen.push(c) });
      await expect(client.callOp(ordersCancel, { orderId: FORM_ORDERS.open })).rejects.toEqual(new ApiFailure(403, code));
      expect(seen).toEqual([code]);
      expect(t.calls).toHaveLength(1);
    }
  });

  it('a refused write (read-only): toast with the plain sentence, plan.status read again, the red strip shows; never a code', async () => {
    const { user, calls } = renderAt(`/a/ventes/commandes/${FORM_ORDERS.open}`, [demoPlan({ daysLeft: 20 }), demoPlan({ access: 'read_only' })], {
      ops: [failure(ordersCancel, 403, 'account_read_only')],
    });
    // The order form is loaded lazily on the first visit.
    await screen.findByRole('heading', { level: 1, name: 'BC-2026-0087' }, { timeout: 20_000 });
    expect(calls('plan.status')).toHaveLength(1);
    await user.click(screen.getByRole('button', { name: 'Actions' }));
    await user.click(screen.getByRole('menuitem', { name: 'Annuler' }));
    await user.click(within(await screen.findByRole('dialog')).getByRole('button', { name: 'Annuler la commande' }));
    const sentence = 'Essai terminé. Vous pouvez consulter et imprimer vos documents, mais vous ne pouvez plus rien ajouter.';
    await waitFor(() => expect(document.querySelector('.o-toast[data-tone="danger"]')).toHaveTextContent(sentence));
    await waitFor(() => expect(calls('plan.status').length).toBe(2));
    await waitFor(() => expect(strip()).toHaveAttribute('data-tone', 'read-only'));
    expect(calls('orders.cancel')).toHaveLength(1);
    expect(document.body.textContent).not.toContain('account_read_only');
    expect(screen.getByRole('alert')).toHaveTextContent(sentence);
  });

  it('account_blocked from any call: plan.status read again, the lock page replaces the shell', async () => {
    const { user, calls } = renderAt(`/a/ventes/commandes/${FORM_ORDERS.open}`, [demoPlan({ daysLeft: 20 }), demoPlan({ access: 'blocked' })], {
      ops: [failure(ordersCancel, 403, 'account_blocked')],
    });
    // The order form is loaded lazily on the first visit.
    await screen.findByRole('heading', { level: 1, name: 'BC-2026-0087' }, { timeout: 20_000 });
    await user.click(screen.getByRole('button', { name: 'Actions' }));
    await user.click(screen.getByRole('menuitem', { name: 'Annuler' }));
    await user.click(within(await screen.findByRole('dialog')).getByRole('button', { name: 'Annuler la commande' }));
    expect(await screen.findByRole('heading', { level: 1, name: 'Votre essai est terminé. Vos données sont conservées.' })).toBeInTheDocument();
    expect(calls('plan.status')).toHaveLength(2);
    expect(document.querySelector('.o-navbar')).toBeNull();
  });
});

describe('lock page (blocked)', () => {
  it('owner: sentence, Voir les offres, Se déconnecter (contact hidden: not configured); sign-out works', async () => {
    const { user, calls } = renderAt('/a/ventes/devis', [demoPlan({ access: 'blocked' })]);
    expect(await screen.findByRole('heading', { level: 1, name: 'Votre essai est terminé. Vos données sont conservées.' })).toBeInTheDocument();
    expect(document.querySelector('.o-navbar')).toBeNull();
    expect(screen.getByRole('link', { name: 'Voir les offres' })).toHaveAttribute('href', '/abonnement');
    expect(screen.queryByRole('link', { name: 'Contacter Mosaid' })).toBeNull();
    // nothing but plan.status / me.permissions-free: no app op ran
    expect(calls('quotes.list')).toHaveLength(0);
    await user.click(screen.getByRole('button', { name: 'Se déconnecter' }));
    await waitFor(() => expect(calls('POST /v1/web/logout')).toHaveLength(1));
    expect(await screen.findByLabelText(/code/i)).toBeInTheDocument();
  });

  it('others: "Adressez-vous au propriétaire." and Se déconnecter only', async () => {
    renderAt('/', [demoPlan({ access: 'blocked', isOwner: false })]);
    expect(await screen.findByText('Adressez-vous au propriétaire.')).toBeInTheDocument();
    expect(screen.queryByRole('link', { name: 'Voir les offres' })).toBeNull();
    expect(screen.getByRole('button', { name: 'Se déconnecter' })).toBeInTheDocument();
  });

  it('/abonnement stays reachable when blocked (without the navbar)', async () => {
    const { user, router } = renderAt('/', [demoPlan({ access: 'blocked' })]);
    await user.click(await screen.findByRole('link', { name: 'Voir les offres' }));
    expect(router.state.location.pathname).toBe('/abonnement');
    expect(await screen.findByRole('heading', { level: 1, name: 'Nos offres' })).toBeInTheDocument();
    expect(document.querySelector('.o-navbar')).toBeNull();
  });
});

describe('/abonnement', () => {
  it('three catalogue cards show HT per month, VAT and allowances, without a placeholder or unconfigured contact', async () => {
    renderAt('/abonnement', [withOffers(demoPlan({ daysLeft: 20 }))]);
    expect(await screen.findByRole('heading', { level: 1, name: 'Nos offres' })).toBeInTheDocument();
    const cards = [...document.querySelectorAll('.o-offer')] as HTMLElement[];
    expect(cards.map((c) => within(c).getByRole('heading', { level: 2 }).textContent)).toEqual(['Basic', 'Pro', 'Marchés']);
    expect(screen.queryByText(/Prix sur demande/)).toBeNull();
    // the amounts are isolated left-to-right (U+2066 / U+2069) and may carry a narrow no-break space
    const text = (c: HTMLElement) => c.textContent!.replace(/[\u2066\u2069]/g, '').replace(/[\s\u202f]+/g, ' ');
    expect(text(cards[0]!)).toContain('299 DH HT/mois');
    expect(text(cards[0]!)).toContain('De 1 à 2 utilisateurs');
    expect(text(cards[0]!)).toContain('2 000 Crédits IA par mois');
    expect(text(cards[1]!)).toContain('799 DH HT/mois');
    expect(text(cards[1]!)).toContain('De 3 à 8 utilisateurs');
    expect(text(cards[1]!)).toContain('Le plus choisi');
    expect(text(cards[1]!)).toContain('5 500 Crédits IA par mois');
    expect(text(cards[2]!)).toContain('1 600 DH HT/mois');
    expect(text(cards[2]!)).toContain('Utilisateurs illimités');
    expect(text(cards[2]!)).toContain('11 000 Crédits IA par mois');
    expect(screen.getByText(/TVA de 20 % en sus/)).toBeVisible();
    expect(screen.getByRole('button', { name: /Annuel.*2 mois offerts/ })).toHaveAttribute('aria-pressed', 'false');
    expect(document.querySelector('.o-offer__current')).toBeNull();
    for (const c of cards) expect(within(c).queryByRole('link')).toBeNull();
    // the navbar stays for a company that is not blocked
    expect(document.querySelector('.o-navbar')).not.toBeNull();
  });

  it('a failed balance can be retried without inventing a tier or offering unavailable packs', async () => {
    const status = creditFixture('basic', { usedCredits: 1240, pctUsed: 62 });
    const { user, calls } = renderAt('/abonnement', [withOffers(demoPlan({ state: 'active' }), { tier: 'marches' })], {
      ops: [
        failure(aiCreditsStatus, 503, 'unavailable'),
        fixture(aiCreditsStatus, { ...status, topupPacks: status.topupPacks.slice(0, 1) }),
      ],
    });
    expect(await screen.findByText('Impossible de charger vos Crédits IA.')).toBeVisible();
    expect(screen.queryByRole('progressbar', { name: 'Crédits IA utilisés' })).toBeNull();
    expect(screen.queryByText('Votre formule actuelle')).toBeNull();
    expect(document.querySelector('#recharges')).toBeNull();
    await user.click(screen.getByRole('button', { name: 'Réessayer' }));
    const bar = await screen.findByRole('progressbar', { name: 'Crédits IA utilisés' });
    expect(bar).toHaveAttribute('aria-valuenow', '62');
    expect(calls(aiCreditsStatus.name)).toHaveLength(2);
    expect(document.querySelector('[data-current]')).toHaveAttribute('data-card', 'basic');
    expect(screen.getByText('Pack Boost')).toBeVisible();
    expect(screen.queryByText('Pack Pro')).toBeNull();
    expect(screen.queryByText('Pack Marchés')).toBeNull();
  });

  it('without the grid (an older answer): a plain sentence, no card, no invented price', async () => {
    renderAt('/abonnement', [demoPlan({ daysLeft: 20 })]);
    await screen.findByRole('heading', { level: 1, name: 'Nos offres' });
    expect(document.querySelectorAll('.o-offer')).toHaveLength(0);
    expect(screen.getByText(/Les prix sont indisponibles/)).toBeInTheDocument();
  });

  it('every button is "Contacter Mosaid" once the build config gives the WhatsApp number', async () => {
    vi.stubEnv('VITE_CONTACT_WHATSAPP', '212600000000');
    renderAt('/abonnement', [withOffers(demoPlan({ daysLeft: 20 }))]);
    await screen.findByRole('heading', { level: 1, name: 'Nos offres' });
    const links = [...document.querySelectorAll('.o-offer a')];
    expect(links.map((a) => a.textContent)).toEqual(['Contacter Mosaid', 'Contacter Mosaid', 'Contacter Mosaid']);
    for (const a of links) expect(a).toHaveAttribute('href', 'https://wa.me/212600000000');
  });

  it('contact link: digits only; the placeholder token or nothing = no link', () => {
    expect(contactHref('212600000000')).toBe('https://wa.me/212600000000');
    expect(contactHref('+212 600 000 000')).toBe('https://wa.me/212600000000');
    expect(contactHref(CONTACT_PLACEHOLDER)).toBeNull();
    expect(contactHref('')).toBeNull();
    expect(contactHref(undefined)).toBeNull();
    expect(contactHref('javascript:alert(1)')).toBeNull();
  });
});
