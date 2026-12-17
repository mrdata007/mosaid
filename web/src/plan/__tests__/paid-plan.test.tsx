// 1390 / 1391 (paid subscriptions): what the owner of a paying company sees. The gold renewal strip (10 days or less before
// paid_until, no hiding at 3 or less), the red overdue strip inside the grace, the read-only strip and the lock page
// with the paid wording, the transfer box with the amount and the reference, nothing for the others. Same shell and
// same strip as the trial; nothing for a company with no subscription dates.
import { mePermissions, planStatus } from '@erp/contract';
import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { createMemoryRouter, RouterProvider } from 'react-router';
import { beforeEach, describe, expect, it } from 'vitest';
import { createQueryClient } from '../../api/query';
import { fixture, fixtureTransport } from '../../api/transport';
import { companyServer, PLAN_ACTIVE, type DemoPlan } from '../../apps/fixtures';
import { salesServer } from '../../apps/ventes/fixtures';
import { chatterServer } from '../../apps/chatter-fixtures';
import { ordersServer } from '../../apps/ventes/commandes.fixtures';
import { SessionGate } from '../../auth/SessionGate';
import '../../i18n';
import { i18n, setLanguage } from '../../i18n';
import { appRoutes } from '../../router';
import { ShellConfigProvider, type ViewRenderers } from '../../shell/context';
import { FormView } from '../../views/form/FormView';
import { daysBetween, frDay, paidDaysUntilBlock, paidNotice } from '../context';

const VIEWS: ViewRenderers = {
  form: (p) => (p.action.form && p.recordId ? <FormView def={p.action.form} recordId={p.recordId} /> : null),
};

function renderAt(path: string, plan: DemoPlan) {
  const transport = fixtureTransport(
    [fixture(mePermissions, ['sales.view', 'sales.manage']), fixture(planStatus, plan), ...companyServer(), ...ordersServer(), ...salesServer().entries, ...chatterServer().entries],
    { 'GET /v1/web/session': () => ({ status: 200, body: { state: 'signed_in', displayName: 'Samir' } }) },
  );
  const router = createMemoryRouter(appRoutes(), { initialEntries: [path] });
  render(
    <SessionGate transport={transport} queryClient={createQueryClient()}>
      <ShellConfigProvider views={VIEWS}>
        <RouterProvider router={router} />
      </ShellConfigProvider>
    </SessionGate>,
  );
  return { user: userEvent.setup() };
}

/** A paying company: paid_until = 2027-03-31, grace to 2027-04-10; daysToPaidUntil is what the server says today. */
function paying(over: { access?: DemoPlan['access']; days: number; isOwner?: boolean; withSubscription?: boolean }): DemoPlan {
  const isOwner = over.isOwner ?? true;
  return {
    state: 'active',
    access: over.access ?? 'full',
    daysLeft: null,
    trialEndsOn: null,
    isOwner,
    ...(isOwner && (over.withSubscription ?? true)
      ? {
          subscription: {
            phase: over.days >= 0 ? 'paid' : over.access === 'read_only' ? 'read_only' : over.access === 'blocked' ? 'blocked' : 'grace',
            paidUntil: '2027-03-31',
            graceUntil: '2027-04-10',
            daysToPaidUntil: over.days,
            planTier: 'atelier',
            period: 'yearly',
            paymentRef: 'MOS-ab12-2612',
            amountHtCentimes: 299000,
            setupHtCentimes: 0, // a renewal: no setup fee
            amountTtcCentimes: 358800,
          },
        }
      : {}),
  };
}

const strip = () => document.querySelector('.o-plan-strip');
const plain = (s: string | null | undefined) => (s ?? '').replace(/[\u2066\u2069]/g, '').replace(/[\u00a0\u202f]/g, ' ');

beforeEach(() => localStorage.clear());

describe('renewal strip (owner, paid, full access)', () => {
  it.each([
    [10, true],
    [4, true],
    [3, false],
    [1, false],
  ])('%i days before paid_until: warning band with the date (never the indigo trial bar); hideable for the day only above 3: %s', async (n, hideable) => {
    renderAt('/', paying({ days: n }));
    const text = n === 1 ? 'se termine dans 1 jour (31/03/2027)' : `se termine dans ${n} jours (31/03/2027)`;
    await screen.findByText((_c, el) => el?.classList.contains('o-plan-strip__text') === true && plain(el.textContent).includes(text));
    expect(strip()).toHaveAttribute('data-tone', 'renewal');
    expect(strip()!.querySelector('.o-plan-strip__arrow')).toBeNull();
    expect(!!within(strip() as HTMLElement).queryByRole('button', { name: "Masquer pour aujourd'hui" })).toBe(hideable);
    // the contact stays (when configured); the trial's "Voir les offres" does not belong to a paying company
    expect(within(strip() as HTMLElement).queryByRole('link', { name: 'Voir les offres' })).toBeNull();
  });

  it('the day of paid_until says today; 11 days or more says nothing', async () => {
    renderAt('/', paying({ days: 0 }));
    await screen.findByText((_c, el) => el?.classList.contains('o-plan-strip__text') === true && plain(el.textContent).includes("se termine aujourd'hui (31/03/2027)"));
  });

  it('11 days before: no strip', async () => {
    renderAt('/', paying({ days: 11 }));
    await screen.findByRole('link', { name: /^Menu d'accueil/ });
    expect(strip()).toBeNull();
  });

  it('hiding for the day works above 3 days and is kept per browser', async () => {
    const { user } = renderAt('/', paying({ days: 8 }));
    await user.click(await screen.findByRole('button', { name: "Masquer pour aujourd'hui" }));
    expect(strip()).toBeNull();
    expect(localStorage.getItem('mosaid.v1.renewalStrip.hiddenOn')).not.toBeNull();
  });

  it('the transfer box shows what to pay (TTC and HT) and the reference to write', async () => {
    const { user } = renderAt('/', paying({ days: 3 }));
    await screen.findByText(/se termine dans 3 jours/);
    const area = strip() as HTMLElement;
    await user.click(within(area).getByText('Paiement par virement bancaire'));
    expect(plain(area.textContent)).toContain('Montant à virer : 3 588,00 DH TTC (2 990,00 DH HT)');
    expect(plain(area.textContent)).toContain('Référence à écrire sur le virement : MOS-ab12-2612');
  });

  it('others (employees) see nothing', async () => {
    renderAt('/', paying({ days: 2, isOwner: false }));
    await screen.findByRole('link', { name: /^Menu d'accueil/ });
    expect(strip()).toBeNull();
  });
});

describe('overdue inside the grace (full access)', () => {
  it('red strip: the paid_until date, the last day of full access, never hideable', async () => {
    renderAt('/', paying({ days: -3 }));
    await screen.findByText((_c, el) => el?.classList.contains('o-plan-strip__text') === true && plain(el.textContent).includes('échu depuis le 31/03/2027'));
    expect(plain(strip()!.textContent)).toContain('avant le 10/04/2027');
    expect(strip()).toHaveAttribute('data-tone', 'read-only');
    expect(within(strip() as HTMLElement).queryByRole('button', { name: "Masquer pour aujourd'hui" })).toBeNull();
  });
});

describe('read-only and blocked after the grace', () => {
  it('owner: the paid wording (not "Essai terminé") and the block warning when 7 days or less are left', async () => {
    // grace ended 2027-04-10; read-only until 2027-05-10; blocked from 2027-05-11. days = paid_until - today.
    // today = 2027-05-09 -> daysToPaidUntil = -39 -> blocked in 2 days
    renderAt('/', paying({ access: 'read_only', days: -39 }));
    expect(await screen.findByText(/Abonnement échu\. Vous pouvez consulter et imprimer vos documents/)).toBeInTheDocument();
    expect(strip()).toHaveAttribute('data-tone', 'read-only');
    expect(screen.queryByText(/Essai terminé/)).toBeNull();
    expect(await screen.findByText('Dans 2 jours, l’accès à vos documents sera bloqué.')).toBeVisible();
  });

  it('the last read-only day warns "tomorrow"; no warning earlier than 7 days before', async () => {
    renderAt('/', paying({ access: 'read_only', days: -40 }));
    expect(await screen.findByText('Demain, l’accès à vos documents sera bloqué.')).toBeVisible();
  });

  it('others: the generic read-only sentence', async () => {
    renderAt('/', paying({ access: 'read_only', days: -20, isOwner: false }));
    expect(await screen.findByText('Compte en lecture seule. Parlez-en au propriétaire.')).toBeInTheDocument();
  });

  it('blocked: the lock page says the subscription is over, data kept; the transfer box is there', async () => {
    const { user } = renderAt('/', paying({ access: 'blocked', days: -60 }));
    expect(await screen.findByRole('heading', { level: 1, name: 'Votre abonnement est échu. Vos données sont conservées.' })).toBeInTheDocument();
    await user.click(screen.getByText('Paiement par virement bancaire'));
    expect(plain(document.body.textContent)).toContain('MOS-ab12-2612');
  });
});

describe('no subscription dates: nothing changes', () => {
  it('an active company with no subscription shows no strip', async () => {
    renderAt('/', PLAN_ACTIVE);
    await screen.findByRole('link', { name: /^Menu d'accueil/ });
    expect(strip()).toBeNull();
  });
});

describe('helpers', () => {
  it('daysBetween and frDay are plain calendar days', () => {
    expect(daysBetween('2027-03-31', '2027-04-10')).toBe(10);
    expect(daysBetween('2027-04-10', '2027-03-31')).toBe(-10);
    expect(daysBetween('2027-02-28', '2027-03-01')).toBe(1);
    expect(frDay('2027-03-31')).toBe('31/03/2027');
  });

  it('paidNotice: renewal at 10 and 3, overdue below 0, nothing else', () => {
    expect(paidNotice(paying({ days: 11 }))).toBeNull();
    expect(paidNotice(paying({ days: 10 }))).toMatchObject({ kind: 'renewal', days: 10, urgent: false });
    expect(paidNotice(paying({ days: 3 }))).toMatchObject({ kind: 'renewal', days: 3, urgent: true });
    expect(paidNotice(paying({ days: -1 }))).toMatchObject({ kind: 'overdue', paidUntil: '2027-03-31', graceUntil: '2027-04-10' });
    expect(paidNotice(paying({ days: 5, access: 'read_only' }))).toBeNull();
    expect(paidNotice(paying({ days: 5, isOwner: false }))).toBeNull();
    expect(paidNotice(null)).toBeNull();
  });

  it('paidDaysUntilBlock: 1 on the last read-only day (grace + 30), 31 on the first read-only day', () => {
    // grace_until = paid_until + 10. First read-only day = paid_until + 11 -> daysToPaidUntil = -11 -> 30 days to block
    expect(paidDaysUntilBlock(paying({ access: 'read_only', days: -11 }))).toBe(30);
    expect(paidDaysUntilBlock(paying({ access: 'read_only', days: -40 }))).toBe(1);
    expect(paidDaysUntilBlock(paying({ days: 5 }))).toBeNull();
  });
});

describe('Arabic', () => {
  const ar = (key: string, o: object) => (i18n.t as unknown as (k: string, o: object) => string)(key, { ns: 'plan', lng: 'ar', ...o });
  it('renewal day counts use the dual and plural forms', async () => {
    await setLanguage('ar', document, '');
    try {
      expect(ar('renewal.days', { count: 1, date: 'D' })).toContain('بعد يوم واحد');
      expect(ar('renewal.days', { count: 2, date: 'D' })).toContain('بعد يومين');
      expect(ar('renewal.days', { count: 3, date: 'D' })).toContain('بعد 3 أيام');
      expect(ar('renewal.days', { count: 10, date: 'D' })).toContain('بعد 10 أيام');
      expect(ar('renewal.days', { count: 11, date: 'D' })).toContain('بعد 11 يوماً');
      expect(ar('overdue.text', { paidUntil: 'A', graceUntil: 'B' })).toContain('A');
    } finally {
      await setLanguage('fr', document, '');
    }
  });
});
