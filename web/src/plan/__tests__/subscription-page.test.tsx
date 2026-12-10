// 1455: the subscription page. The plan names and prices of the grid (TTC first), in French and in Arabic with Western digits;
// the owner's RISMA invoices with a PDF download (owner only, the server refuses everyone else); empty and error states.
import { mePermissions, planStatus } from '@erp/contract';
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
    expect(plain(cards[1]!)).toContain('1 796,40 DH');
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
    expect(plain(section)).toContain('1 796,40 DH TTC');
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
