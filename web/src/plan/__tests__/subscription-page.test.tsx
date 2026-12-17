// 1455: the subscription page. The plan names and prices of the grid (TTC first), in French and in Arabic with Western digits;
// the owner's RISMA invoices with a PDF download (owner only, the server refuses everyone else); empty and error states.
import { mePermissions, planStatus, type SubscriptionNextOptionValue } from '@erp/contract';
import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { createMemoryRouter, RouterProvider } from 'react-router';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createQueryClient } from '../../api/query';
import { fixture, fixtureTransport } from '../../api/transport';
import { companyServer, demoPlan, type DemoPlan } from '../../apps/fixtures';
import { salesServer } from '../../apps/ventes/fixtures';
import { chatterServer } from '../../apps/chatter-fixtures';
import { ordersServer } from '../../apps/ventes/commandes.fixtures';
import { SessionGate } from '../../auth/SessionGate';
import '../../i18n';
import { i18n, setLanguage } from '../../i18n';
import { appRoutes } from '../../router';
import { ShellConfigProvider, type ViewRenderers } from '../../shell/context';
import { FormView } from '../../views/form/FormView';
import { INVOICE_ID, INVOICES, withOffers } from './offers.fixtures';

const VIEWS: ViewRenderers = {
  form: (p) => (p.action.form && p.recordId ? <FormView def={p.action.form} recordId={p.recordId} /> : null),
};

/** Text as read on screen: the left-to-right isolates dropped, every kind of space one space. */
const plain = (el: Element | null): string => (el?.textContent ?? '').replace(/[\u2066\u2069]/g, '').replace(/[\s\u202f\u00a0]+/g, ' ');

const PDF = { fileName: 'FAC-2026-0007.pdf', pdfBase64: btoa('%PDF-1.4 test'), bytes: 13 };

function renderAt(plan: DemoPlan, pdf: (() => { status: number; body: unknown }) | null = () => ({ status: 200, body: PDF })) {
  const transport = fixtureTransport(
    [fixture(mePermissions, ['sales.view']), fixture(planStatus, plan), ...companyServer(), ...ordersServer(), ...salesServer().entries, ...chatterServer().entries],
    {
      'GET /v1/web/session': () => ({ status: 200, body: { state: 'signed_in', displayName: 'Samir' } }),
      ...(pdf ? { [`POST /v1/plan/invoices/${INVOICE_ID}/pdf`]: pdf } : {}),
    },
  );
  const router = createMemoryRouter(appRoutes(), { initialEntries: ['/abonnement'] });
  render(
    <SessionGate transport={transport} queryClient={createQueryClient()}>
      <ShellConfigProvider views={VIEWS}>
        <RouterProvider router={router} />
      </ShellConfigProvider>
    </SessionGate>,
  );
  return { user: userEvent.setup(), calls: (name: string) => transport.calls.filter((c) => c.name === name) };
}

beforeEach(() => localStorage.clear());
afterEach(async () => {
  vi.restoreAllMocks();
  await setLanguage('fr');
});

describe('plan names and prices', () => {
  it('in Arabic: the Arabic plan names, the TTC price first, Western digits only', async () => {
    await setLanguage('ar');
    renderAt(withOffers(demoPlan({ daysLeft: 20 })));
    await screen.findByRole('heading', { level: 1, name: i18n.t('plan:offers.title') });
    const cards = [...document.querySelectorAll('.o-offer')] as HTMLElement[];
    expect(cards.map((c) => within(c).getByRole('heading', { level: 2 }).textContent)).toEqual(['أتولييه', 'برو', 'الصفقات']);
    expect(plain(cards[1]!)).toContain('5 752,80 DH');
    expect(plain(cards[1]!)).toContain('لمدة 6 أشهر');
    expect(plain(cards[1]!)).toContain('بعد احتساب الضريبة');
    expect(document.body.textContent).not.toMatch(/[٠-٩۰-۹]/);
  });

  it('the plan the company is on is marked', async () => {
    vi.stubEnv('VITE_CONTACT_WHATSAPP', '212600000000');
    renderAt(withOffers(demoPlan({ daysLeft: 20 }), { tier: 'pro' }));
    await screen.findByRole('heading', { level: 1, name: 'Nos offres' });
    const cards = [...document.querySelectorAll('.o-offer')];
    expect(cards.map((c) => c.textContent!.includes('Votre formule actuelle'))).toEqual([false, true, false]);
    expect(cards.map((c) => c.hasAttribute('data-current'))).toEqual([false, true, false]);
    expect(cards[1]!.querySelector('.o-offer__button')).toHaveClass('o-btn--secondary');
    expect(cards[0]!.querySelector('.o-offer__button')).toHaveClass('o-btn--primary');
    vi.unstubAllEnvs();
  });
});

describe('1518: the terms of the site (quarterly or yearly, transfer only, setup fee on the first quarterly invoice)', () => {
  it('a trial company: each card states its setup fee (HT and TTC), waived with the yearly plan; the terms are under the cards', async () => {
    renderAt(withOffers(demoPlan({ daysLeft: 20 })));
    await screen.findByRole('heading', { level: 1, name: 'Nos offres' });
    const cards = [...document.querySelectorAll('.o-offer')];
    expect(cards.map((c) => plain(c.querySelector('.o-offer__setup')))).toEqual([
      'Mise en service : 990,00 DH HT (1 188,00 DH TTC), une seule fois, sur la première facture trimestrielle. Offerte avec l’abonnement annuel.',
      'Mise en service : 1 990,00 DH HT (2 388,00 DH TTC), une seule fois, sur la première facture trimestrielle. Offerte avec l’abonnement annuel.',
      'Mise en service : 3 990,00 DH HT (4 788,00 DH TTC), une seule fois, sur la première facture trimestrielle. Offerte avec l’abonnement annuel.',
    ]);
    const terms = plain(document.querySelector('.o-offers__terms'));
    expect(terms).toContain('par semestre ou par an');
    expect(terms).toContain('Pas de paiement au mois.');
    expect(terms).toContain('virement bancaire uniquement : pas de chèque, pas de carte');
    expect(terms).toContain('import de vos données');
    expect(document.body.textContent).not.toMatch(/1 500|mise en route gratuite|par chèque/i);
  });

  it('a company that already paid: no fee to pay, the setup terms line is gone, transfer only stays', async () => {
    const plan = withOffers(demoPlan({ state: 'active' }));
    renderAt({ ...plan, offers: { ...plan.offers!, setupDue: false } });
    await screen.findByRole('heading', { level: 1, name: 'Nos offres' });
    const cards = [...document.querySelectorAll('.o-offer')];
    expect(cards.map((c) => plain(c.querySelector('.o-offer__setup')))).toEqual(Array(3).fill('Mise en service déjà réglée ou offerte : rien de plus à payer.'));
    const terms = plain(document.querySelector('.o-offers__terms'));
    expect(terms).toContain('virement bancaire uniquement');
    expect(terms).not.toContain('import de vos données');
  });

  it('the transfer box of a first quarter: the total with the fee, and the fee on its own line', async () => {
    renderAt(
      withOffers(demoPlan({ daysLeft: 20 }), {
        subscription: {
          phase: 'pending',
          paidUntil: null,
          graceUntil: null,
          daysToPaidUntil: null,
          planTier: 'atelier',
          period: 'quarterly',
          paymentRef: 'MOS-ab12-2612',
          amountHtCentimes: 89700,
          setupHtCentimes: 99000,
          amountTtcCentimes: 226440,
        },
      }),
    );
    await screen.findByRole('heading', { level: 1, name: 'Nos offres' });
    const box = plain(document.querySelector('.o-plan-transfer'));
    expect(box).toContain('Montant à virer : 2 264,40 DH TTC (1 887,00 DH HT)');
    expect(box).toContain('Dont mise en service (une seule fois) : 990,00 DH HT');
  });

  it('in Arabic: the setup fee and the terms, Western digits only', async () => {
    await setLanguage('ar');
    renderAt(withOffers(demoPlan({ daysLeft: 20 })));
    await screen.findByRole('heading', { level: 1, name: i18n.t('plan:offers.title') });
    expect(plain(document.querySelector('.o-offer__setup'))).toContain('مصاريف الانطلاق: 990,00 DH');
    const terms = plain(document.querySelector('.o-offers__terms'));
    expect(terms).toContain('التحويل البنكي فقط');
    expect(terms).toContain('لا يوجد دفع شهري');
    expect(document.body.textContent).not.toMatch(/[٠-٩۰-۹]/);
  });
});

// review C of #646: a company still on an old monthly choice is never asked for a monthly amount (staff could not record it)
describe('a legacy monthly company: monthly payment has ended, the next payment is semiannual or yearly', () => {
  const HALF = { period: 'semiannual' as const, amountHtCentimes: 179400, setupHtCentimes: 0, vatCentimes: 35880, amountTtcCentimes: 215280 };
  const LEGACY = { period: 'quarterly' as const, amountHtCentimes: 89700, setupHtCentimes: 0, vatCentimes: 17940, amountTtcCentimes: 107640 };
  const YEAR = { period: 'yearly' as const, amountHtCentimes: 299000, setupHtCentimes: 0, vatCentimes: 59800, amountTtcCentimes: 358800 };
  const monthly = (state: 'active' | 'trial', nextOptions: SubscriptionNextOptionValue[]) =>
    withOffers(demoPlan(state === 'active' ? { state: 'active' } : { daysLeft: 20 }), {
      subscription: {
        phase: state === 'active' ? 'paid' : 'pending',
        paidUntil: state === 'active' ? '2027-01-20' : null,
        graceUntil: state === 'active' ? '2027-01-30' : null,
        daysToPaidUntil: state === 'active' ? 20 : null,
        planTier: 'atelier',
        period: 'monthly',
        paymentRef: 'MOS-ab12-2702',
        amountHtCentimes: null,
        setupHtCentimes: null,
        amountTtcCentimes: null,
        monthlyClosed: true,
        nextOptions,
      },
    });

  it('already paid: no monthly amount; semiannual 2 152,80 or yearly 3 588,00 TTC, no setup fee, the reference', async () => {
    renderAt(monthly('active', [HALF, YEAR]));
    await screen.findByRole('heading', { level: 1, name: 'Nos offres' });
    const box = plain(document.querySelector('.o-plan-transfer'));
    expect(box).toContain('Choisissez la durée de votre abonnement avant le virement.');
    expect(box).toContain('Semestriel (6 mois) : 2 152,80 DH TTC (1 794,00 DH HT)');
    expect(box).toContain('Annuel (12 mois) : 3 588,00 DH TTC (2 990,00 DH HT)');
    expect(box).toContain('Référence à écrire sur le virement : MOS-ab12-2702');
    expect(box).toContain('Indiquez la formule choisie (semestrielle ou annuelle) avec votre preuve de paiement.');
    expect(box).not.toMatch(/358,80|299,00|Montant à virer|mise en service/);
  });

  it('on trial, excludes the retired quarterly choice and charges no setup fee', async () => {
    renderAt(monthly('trial', [LEGACY, HALF, YEAR]));
    await screen.findByRole('heading', { level: 1, name: 'Nos offres' });
    const box = plain(document.querySelector('.o-plan-transfer'));
    expect(box).toContain('Semestriel (6 mois) : 2 152,80 DH TTC (1 794,00 DH HT)');
    expect(box).not.toMatch(/Trimestriel|1 076,40|mise en service/);
    expect(box).toContain('Annuel (12 mois) : 3 588,00 DH TTC (2 990,00 DH HT)');
    expect(box).not.toMatch(/358,80 DH|Montant à virer/);
  });

  it('in Arabic: the same, Western digits only', async () => {
    await setLanguage('ar');
    renderAt(monthly('active', [HALF, YEAR]));
    await screen.findByRole('heading', { level: 1, name: i18n.t('plan:offers.title') });
    const box = plain(document.querySelector('.o-plan-transfer'));
    expect(box).toContain('نصف سنوي (6 أشهر)');
    expect(box).toContain('2 152,80 DH');
    expect(box).toContain('3 588,00 DH');
    expect(box).not.toMatch(/[٠-٩۰-۹]/);
  });
});

describe('the RISMA invoices', () => {
  it('the owner sees his invoices and downloads one as a PDF', async () => {
    const save = vi.fn();
    vi.stubGlobal('URL', Object.assign(URL, { createObjectURL: () => 'blob:x', revokeObjectURL: () => undefined }));
    const click = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(function (this: HTMLAnchorElement) {
      save(this.download);
    });
    const { user, calls } = renderAt(withOffers(demoPlan({ daysLeft: 20 }), { invoices: INVOICES }));
    const section = await screen.findByRole('region', { name: 'Vos factures Mosaid' });
    expect(within(section).getByText(/FAC-2026-0007/)).toBeInTheDocument();
    expect(plain(section)).toContain('Du 01/12/2026 au 28/02/2027');
    expect(plain(section)).toContain('2 876,40 DH TTC');
    await user.click(within(section).getByRole('button', { name: 'Télécharger la facture FAC-2026-0007 en PDF' }));
    await waitFor(() => expect(save).toHaveBeenCalledWith('FAC-2026-0007.pdf'));
    expect(calls(`POST /v1/plan/invoices/${INVOICE_ID}/pdf`)).toHaveLength(1);
    click.mockRestore();
  });

  it('no invoice yet: a plain sentence; others than the owner see no invoice section at all', async () => {
    renderAt(withOffers(demoPlan({ daysLeft: 20 }), { invoices: [] }));
    expect(await screen.findByText(/Aucune facture pour le moment/)).toBeInTheDocument();
  });

  it('a non-owner never sees the section', async () => {
    renderAt(withOffers(demoPlan({ daysLeft: 20, isOwner: false })));
    await screen.findByRole('heading', { level: 1, name: 'Nos offres' });
    expect(screen.queryByRole('region', { name: 'Vos factures Mosaid' })).toBeNull();
  });

  it('a refused or failed download says so in plain words, never a code', async () => {
    const { user } = renderAt(withOffers(demoPlan({ daysLeft: 20 }), { invoices: INVOICES }), () => ({ status: 403, body: { code: 'forbidden_role' } }));
    await user.click(await screen.findByRole('button', { name: /Télécharger la facture/ }));
    expect(await screen.findByRole('alert')).toHaveTextContent("La facture n'a pas pu être téléchargée");
    expect(screen.queryByText(/forbidden_role/)).toBeNull();
  });
});
