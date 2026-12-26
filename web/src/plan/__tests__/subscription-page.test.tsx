// 1455: the subscription page. The plan names and prices of the catalogue (HT per month), in French and in Arabic with Western digits;
// the owner's RISMA invoices with a PDF download (owner only, the server refuses everyone else); empty and error states.
import { aiCreditsStatus, mePermissions, planStatus, type SubscriptionNextOptionValue } from '@erp/contract';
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
import { transferOptionLabel } from '../context';
import { INVOICE_ID, INVOICES, creditFixture, withOffers } from './offers.fixtures';

const VIEWS: ViewRenderers = {
  form: (p) => (p.action.form && p.recordId ? <FormView def={p.action.form} recordId={p.recordId} /> : null),
};

/** Text as read on screen: the left-to-right isolates dropped, every kind of space one space. */
const plain = (el: Element | null): string => (el?.textContent ?? '').replace(/[\u2066\u2069]/g, '').replace(/[\s\u202f\u00a0]+/g, ' ');

const PDF = { fileName: 'FAC-2026-0007.pdf', pdfBase64: btoa('%PDF-1.4 test'), bytes: 13 };

function renderAt(plan: DemoPlan, pdf: (() => { status: number; body: unknown }) | null = () => ({ status: 200, body: PDF })) {
  const transport = fixtureTransport(
    [fixture(mePermissions, ['sales.view']), fixture(planStatus, plan),
      fixture(aiCreditsStatus, creditFixture(plan.state === 'active' ? 'pro' : 'trial')), ...companyServer(), ...ordersServer(), ...salesServer().entries, ...chatterServer().entries],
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
  it('in Arabic: the Arabic plan names, monthly price before tax, Western digits only', async () => {
    await setLanguage('ar');
    renderAt(withOffers(demoPlan({ daysLeft: 20 })));
    await screen.findByRole('heading', { level: 1, name: i18n.t('plan:offers.title') });
    const cards = [...document.querySelectorAll('.o-offer')] as HTMLElement[];
    expect(cards.map((c) => within(c).getByRole('heading', { level: 2 }).textContent)).toEqual(['بيسيك', 'برو', 'الصفقات']);
    expect(plain(cards[1]!)).toContain('799 DH');
    expect(plain(cards[1]!)).toContain('دون الضريبة شهرياً');
    expect(document.body.textContent).not.toMatch(/[٠-٩۰-۹]/);
  });

  it('only the current plan has the badge and all three contact buttons are primary', async () => {
    vi.stubEnv('VITE_CONTACT_WHATSAPP', '212600000000');
    renderAt(withOffers(demoPlan({ state: 'active' }), { tier: 'atelier' }));
    await screen.findByText('Votre formule actuelle');
    await screen.findByRole('heading', { level: 1, name: 'Nos offres' });
    const cards = [...document.querySelectorAll('.o-offer')];
    expect(cards.map((c) => c.textContent!.includes('Votre formule actuelle'))).toEqual([false, true, false]);
    expect(cards.map((c) => c.hasAttribute('data-current'))).toEqual([false, true, false]);
    for (const card of cards) {
      const contact = card.querySelector('.o-offer__button');
      expect(contact).toHaveClass('o-btn', 'o-btn--primary');
      expect(contact).not.toHaveClass('o-btn--secondary');
    }
    vi.unstubAllEnvs();
  });
});

describe('the published catalogue supersedes the quarterly grid and setup fees', () => {
  it('a trial shows all three billing terms, HT totals and the trial conditions without setup fees', async () => {
    const { user } = renderAt(withOffers(demoPlan({ daysLeft: 7 }), { tier: 'marches' }));
    await screen.findByRole('heading', { level: 1, name: 'Nos offres' });
    const cards = [...document.querySelectorAll('.o-offer')];
    const prices = () => cards.map((c) => plain(c.querySelector('.o-offer__price')));
    expect(prices()).toEqual(['299 DH HT/mois', '799 DH HT/mois', '1 600 DH HT/mois']);
    expect(cards.map((c) => plain(c.querySelector('.o-offer__ht')))).toEqual(['Ou 2 990 DH HT/an', 'Ou 7 990 DH HT/an', 'Ou 16 000 DH HT/an']);
    expect(plain(document.querySelector('.o-offers__context'))).toContain('Nouveaux comptes · 7 jours d’essai gratuit avec 200 Crédits IA, sans carte bancaire.');
    expect(plain(document.querySelector('.o-offers__context'))).toContain('Virement bancaire pour 6 ou 12 mois payés d’avance');
    expect(screen.queryByText('Votre formule actuelle')).toBeNull();
    expect(screen.getAllByRole('button', { name: /Fonction verrouillée/ })).toHaveLength(2);
    await user.click(screen.getByRole('button', { name: '6 mois' }));
    expect(prices()).toEqual(['299 DH HT/mois', '799 DH HT/mois', '1 600 DH HT/mois']);
    expect(screen.getAllByText('6 mois payés d’avance par virement')).toHaveLength(3);
    await user.click(screen.getByRole('button', { name: /Annuel.*2 mois offerts/ }));
    expect(prices()).toEqual(['249 DH HT/mois', '666 DH HT/mois', '1 333 DH HT/mois']);
    expect(cards.map((c) => plain(c.querySelector('.o-offer__ht')))).toEqual(['2 990 DH HT/an', '7 990 DH HT/an', '16 000 DH HT/an']);
    const terms = plain(document.querySelector('.o-offers__terms'));
    expect(terms).toContain('TVA de 20 % en sus');
    expect(terms).toContain('Sans frais de mise en service');
    expect(terms).toContain('22 Crédits IA');
    expect(plain(document.body)).not.toMatch(/1 500|mise en route gratuite|par chèque|trimestr|Mise en service :|1 188,00|2 388,00|4 788,00/i);
  });

  it('a company that already paid sees no setup charge and the same prepaid transfer conditions', async () => {
    const plan = withOffers(demoPlan({ state: 'active' }));
    renderAt({ ...plan, offers: { ...plan.offers!, setupDue: false } });
    await screen.findByRole('heading', { level: 1, name: 'Nos offres' });
    const cards = [...document.querySelectorAll('.o-offer')];
    expect(cards).toHaveLength(3);
    for (const card of cards) expect(plain(card)).not.toMatch(/mise en service|trimestre|import de vos données/i);
    expect(plain(document.querySelector('.o-offers__terms'))).toContain('Sans frais de mise en service');
    expect(plain(document.querySelector('.o-offers__context'))).toContain('Virement bancaire pour 6 ou 12 mois payés d’avance');
  });

  it('the historical first quarter retains the total and fee, with no payment instructions', async () => {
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
    expect(box).toContain('Ancienne formule · 3 mois');
    expect(box).toContain('Trimestriel (3 mois) : 2 264,40 DH TTC (1 887,00 DH HT)');
    expect(box).toContain('Ancienne référence : MOS-ab12-2612');
    expect(box).toContain('Ce montant n’est plus payable.');
    expect(box).not.toMatch(/Montant à virer|Envoyer la preuve|RIB de Mosaid/);
    expect(box).toContain('Dont mise en service (une seule fois) : 990,00 DH HT');
  });

  it('in Arabic: no setup fee and the prepaid terms, Western digits only', async () => {
    await setLanguage('ar');
    renderAt(withOffers(demoPlan({ daysLeft: 20 })));
    await screen.findByRole('heading', { level: 1, name: i18n.t('plan:offers.title') });
    expect(plain(document.querySelector('.o-offers__context'))).toContain('بتحويل بنكي مقدماً لمدة 6 أو 12 شهراً');
    expect(plain(document.body)).not.toContain('مصاريف الانطلاق');
    const terms = plain(document.querySelector('.o-offers__terms'));
    expect(terms).toContain('دون رسوم التفعيل');
    expect(terms).toContain('بنسبة 20 %');
    expect(document.body.textContent).not.toMatch(/[٠-٩۰-۹]/);
  });
});

describe('prepaid transfer labels', () => {
  it.each([
    ['fr', 'Semestriel (6 mois)', 'Annuel (12 mois)'],
    ['ar', 'نصف سنوي (6 أشهر)', 'سنوي (12 شهرًا)'],
  ] as const)('only 6 and 12 months are shown as payable in %s', async (language, six, twelve) => {
    await setLanguage(language);
    for (const [period, label] of [['semiannual', six], ['yearly', twelve]] as const) {
      const key = transferOptionLabel(period);
      expect(key).not.toBeNull();
      expect(i18n.t(`plan:${key!}`, { ttc: 'TTC', ht: 'HT' })).toContain(label);
    }
    expect(transferOptionLabel('monthly')).toBeNull();
    expect(transferOptionLabel('quarterly')).toBeNull();
    expect(transferOptionLabel('unknown')).toBeNull();
  });
});

// review C of #646: a company still on an old monthly choice is never asked for a monthly amount (staff could not record it)
describe('a legacy monthly company: quarterly amounts are historical, only supported transfers are offered', () => {
  const HALF = { period: 'semiannual' as const, amountHtCentimes: 179400, setupHtCentimes: 0, vatCentimes: 35880, amountTtcCentimes: 215280 };
  const QUARTER = { period: 'quarterly' as const, amountHtCentimes: 89700, setupHtCentimes: 0, vatCentimes: 17940, amountTtcCentimes: 107640 };
  const QUARTER_FIRST = { period: 'quarterly' as const, amountHtCentimes: 89700, setupHtCentimes: 99000, vatCentimes: 37740, amountTtcCentimes: 226440 };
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

  it('already paid: no monthly amount, quarterly history and a yearly offer with the reference', async () => {
    renderAt(monthly('active', [QUARTER, YEAR]));
    await screen.findByRole('heading', { level: 1, name: 'Nos offres' });
    const box = plain(document.querySelector('.o-plan-transfer'));
    expect(box).toContain('Le paiement mensuel a pris fin. Choisissez la durée de votre abonnement avant le virement.');
    expect(box).not.toMatch(/1 076,40|2 264,40|mise en service/);
    expect(plain(document.querySelector('.o-plan-history'))).toContain('Ancien tarif · non payable. Trimestriel (3 mois) : 1 076,40 DH TTC (897,00 DH HT)');
    expect(plain(document.querySelector('.o-plan-transfer__options'))).toBe('Annuel (12 mois) : 3 588,00 DH TTC (2 990,00 DH HT)');
    expect(box).toContain('Annuel (12 mois) : 3 588,00 DH TTC (2 990,00 DH HT)');
    expect(box).toContain('Référence à écrire sur le virement : MOS-ab12-2702');
    expect(box).toContain('Indiquez la formule choisie (semestrielle ou annuelle) avec votre preuve de paiement.');
    expect(box).not.toMatch(/358,80|299,00|Montant à virer|mise en service/);
  });

  it('still on trial, never paid: the first quarter carries the setup fee, the year does not', async () => {
    renderAt(monthly('trial', [QUARTER_FIRST, YEAR]));
    await screen.findByRole('heading', { level: 1, name: 'Nos offres' });
    const box = plain(document.querySelector('.o-plan-transfer'));
    expect(box).not.toMatch(/1 076,40|2 264,40|mise en service/);
    expect(plain(document.querySelector('.o-plan-history'))).toContain('Trimestriel (3 mois) : 2 264,40 DH TTC (1 887,00 DH HT) Dont mise en service (une seule fois) : 990,00 DH HT');
    expect(box).toContain('Annuel (12 mois) : 3 588,00 DH TTC (2 990,00 DH HT)');
    expect(box).not.toMatch(/358,80 DH|Montant à virer/);
  });

  it('in Arabic: the same, Western digits only', async () => {
    await setLanguage('ar');
    renderAt(monthly('active', [QUARTER, YEAR]));
    await screen.findByRole('heading', { level: 1, name: i18n.t('plan:offers.title') });
    const box = plain(document.querySelector('.o-plan-transfer'));
    expect(box).toContain('انتهى الأداء الشهري');
    expect(box).not.toMatch(/1 076,40|2 264,40|mise en service/);
    expect(plain(document.querySelector('.o-plan-history'))).toContain('التعرفة السابقة · غير متاحة للأداء. فصلي (3 أشهر): 1 076,40 DH');
    expect(plain(document.querySelector('.o-plan-transfer__options'))).not.toContain('1 076,40 DH');
    expect(box).toContain('3 588,00 DH');
    expect(box).not.toMatch(/[٠-٩۰-۹]/);
  });

  it('an expired quarterly selection uses only the replacement periods and reference', async () => {
    const plan = monthly('active', [HALF, YEAR]);
    renderAt({ ...plan, subscription: { ...plan.subscription!, period: 'quarterly' } });
    await screen.findByRole('heading', { level: 1, name: 'Nos offres' });
    const box = plain(document.querySelector('.o-plan-transfer'));
    expect(box).toContain('L’abonnement trimestriel a pris fin.');
    expect(box).toContain('Référence à écrire sur le virement : MOS-ab12-2702');
    const choices = [...document.querySelectorAll('.o-plan-transfer__options li')];
    expect(choices.map(plain)).toEqual([
      'Semestriel (6 mois) : 2 152,80 DH TTC (1 794,00 DH HT)',
      'Annuel (12 mois) : 3 588,00 DH TTC (2 990,00 DH HT)',
    ]);
    expect(box).not.toMatch(/Montant à virer|3 mois|mise en service/);
  });

  it.each([
    ['semiannual', 'Semestriel (6 mois)', 179400, 215280, '2 152,80 DH TTC (1 794,00 DH HT)'],
    ['yearly', 'Annuel (12 mois)', 299000, 358800, '3 588,00 DH TTC (2 990,00 DH HT)'],
  ] as const)('a current %s selection keeps its own server amount and reference', async (period, label, amountHtCentimes, amountTtcCentimes, formatted) => {
    const plan = monthly('active', []);
    renderAt({
      ...plan,
      offers: { ...plan.offers!, tiers: plan.offers!.tiers.map(tier => tier.tier === 'marches' ? { ...tier, maxLogins: null } : tier) },
      subscription: { ...plan.subscription!, period, amountHtCentimes, amountTtcCentimes, setupHtCentimes: 0, monthlyClosed: false, nextOptions: null },
    });
    await screen.findByRole('heading', { level: 1, name: 'Nos offres' });
    const box = plain(document.querySelector('.o-plan-transfer'));
    expect(box).toContain(label);
    expect(box).toContain('Montant à virer : ' + formatted);
    expect(box).toContain('Référence à écrire sur le virement : MOS-ab12-2702');
    expect(box).not.toMatch(/Trimestriel|mise en service/);
    expect(document.querySelector('.o-plan-transfer__options')).toBeNull();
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
    renderAt(monthly('trial', [QUARTER, HALF, YEAR]));
    await screen.findByRole('heading', { level: 1, name: 'Nos offres' });
    const box = plain(document.querySelector('.o-plan-transfer'));
    expect(box).toContain('Semestriel (6 mois) : 2 152,80 DH TTC (1 794,00 DH HT)');
    expect(box).not.toMatch(/Trimestriel|1 076,40|mise en service/);
    expect(box).toContain('Annuel (12 mois) : 3 588,00 DH TTC (2 990,00 DH HT)');
    expect(box).not.toMatch(/358,80 DH|Montant à virer/);
  });

  it('in Arabic: six and twelve months, Western digits only', async () => {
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
    expect(plain(section)).toContain('Émise le 01/12/2026');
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
    const { calls } = renderAt(withOffers(demoPlan({ daysLeft: 20, isOwner: false })));
    await screen.findByRole('heading', { level: 1, name: 'Nos offres' });
    expect(screen.queryByRole('region', { name: 'Vos factures Mosaid' })).toBeNull();
    expect(calls(aiCreditsStatus.name)).toHaveLength(0);
    expect(document.querySelector('.o-plan-transfer, #recharges, .mo-credits')).toBeNull();
  });

  it('a refused or failed download says so in plain words, never a code', async () => {
    const { user } = renderAt(withOffers(demoPlan({ daysLeft: 20 }), { invoices: INVOICES }), () => ({ status: 403, body: { code: 'forbidden_role' } }));
    await user.click(await screen.findByRole('button', { name: /Télécharger la facture/ }));
    expect(await screen.findByRole('alert')).toHaveTextContent("La facture n'a pas pu être téléchargée");
    expect(screen.queryByText(/forbidden_role/)).toBeNull();
  });
});
