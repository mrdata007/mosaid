// CRM ↔ Calculateur (phase 2d): « Calculer » on the card (only for calc.use, not on a lost card, before Gagné / Perdu) hands
// the card's id to the calculator in the navigation state; the « Calculs » tab shows each calculation with its status
// (computed by the server from the quote), its quote number and, only when the server sends it, the price. FR and AR.
import { mePermissions, opportunitiesCalcs } from '@erp/contract';
import { cleanup, render, screen, waitFor } from '@testing-library/react';
import { createMemoryRouter, RouterProvider, useLocation } from 'react-router';
import { afterEach, describe, expect, it } from 'vitest';
import { createQueryClient } from '../../../api/query';
import { failure, fixture, fixtureTransport, type FixtureEntry } from '../../../api/transport';
import { SessionGate } from '../../../auth/SessionGate';
import { setLanguage } from '../../../i18n';
import '../../../i18n/ns/crm';
import { formatMoney } from '../../../i18n/format';
import { ShellConfigProvider } from '../../../shell/context';
import { APPS } from '../../registry';
import { CalcPanel, CalcStartDialog } from '../calc-link';
import { OPP_FORM, oppActions, type Opportunity } from '../opportunities';

const OPP = 'aaaaaaaa-0000-4000-8000-000000000001';
const CUSTOMER = 'bbbbbbbb-0000-4000-8000-000000000002';
type Calc = ReturnType<typeof opportunitiesCalcs.output.parse>[number];
const calc = (o: Partial<Calc> & { id: string }): Calc => ({
  rootId: o.id, version: 1, title: 'Cuisine Riad', customerId: CUSTOMER, customerName: 'Riad SARL', templateKey: 'libre', picture: null,
  status: 'draft', frozen: false, quoteId: null, priceCentimes: null, updatedAt: '2026-12-05T10:00:00Z', quoteNumber: null, ...o,
});
const CARD = { id: OPP, name: 'Cuisine Riad', customerId: CUSTOMER, customerName: 'Riad SARL', state: 'open', canManage: true, canCreateQuote: true, canLinkCustomer: true, quotes: [] } as unknown as Opportunity;

function mount(path: string, element: React.ReactElement, entries: FixtureEntry[] = []) {
  const transport = fixtureTransport([fixture(mePermissions, ['crm.view', 'calc.use']), ...entries], {
    'GET /v1/web/session': { status: 200, body: { state: 'signed_in', displayName: 'Samir' } },
  });
  const Where = () => <pre data-testid="where">{JSON.stringify({ path: useLocation().pathname, state: useLocation().state })}</pre>;
  const router = createMemoryRouter(
    [
      { path: '/', element },
      { path: '/a/calculateur/calculs', element: <Where /> },
    ],
    { initialEntries: [path] },
  );
  render(
    <SessionGate transport={transport} queryClient={createQueryClient()}>
      <ShellConfigProvider apps={APPS} views={{}}>
        <RouterProvider router={router} />
      </ShellConfigProvider>
    </SessionGate>,
  );
  return { router, calls: () => transport.calls };
}

afterEach(async () => {
  cleanup();
  await setLanguage('fr', document, '');
});

describe('« Calculer » on the card', () => {
  it('is offered for a card that is not lost, to a person who manages it, before Gagné / Perdu; needs calc.use', () => {
    const ids = (r: Opportunity) => oppActions(r).map((a) => a.id);
    expect(ids(CARD)).toEqual(['newQuote', 'calc', 'won', 'lost']);
    expect(ids({ ...CARD, customerId: null } as Opportunity)).toEqual(['createCustomer', 'calc', 'won', 'lost']);
    expect(ids({ ...CARD, state: 'won' } as Opportunity)).toEqual(['newQuote', 'calc', 'reopen']);
    expect(ids({ ...CARD, canCreateQuote: false } as Opportunity)).toEqual(['calc', 'won', 'lost']);
    expect(ids({ ...CARD, state: 'lost' } as Opportunity)).toEqual(['reopen']);
    expect(ids({ ...CARD, canManage: false } as Opportunity)).toEqual([]);
    expect(oppActions(CARD).find((a) => a.id === 'calc')!.needs).toEqual(['calc.use']);
    // won / lost stay the CRM's own actions: nothing of the calculator can run them
    expect(oppActions(CARD).filter((a) => a.id !== 'calc').every((a) => a.dialog !== undefined || a.run !== undefined)).toBe(true);
  });

  it('the « Calculs » tab needs calc.use and shows for every saved card', () => {
    const tab = OPP_FORM.tabs!.find((x) => x.id === 'calculs')!;
    expect(tab.needs).toEqual(['calc.use']);
    expect(tab.when!(CARD)).toBe(true);
    expect(tab.when!(null)).toBe(false);
  });

  it('opens the calculator with the card id (not the customer, not the title) in the navigation state, never in the URL', async () => {
    const h = mount('/', <CalcStartDialog rec={CARD} onClose={() => undefined} />);
    const where = await screen.findByTestId('where', undefined, { timeout: 15000 });
    expect(h.router.state.location.search).toBe('');
    const { path, state } = JSON.parse(where.textContent ?? '{}') as { path: string; state: { calcNew: Record<string, unknown> } };
    expect(path).toBe('/a/calculateur/calculs');
    expect(state.calcNew).toMatchObject({ origin: 'crm', opportunityId: OPP, customerId: CUSTOMER });
    // nothing was written by the click: the calculation is made when a model is chosen
    expect(h.calls().filter((c) => c.name.startsWith('opportunities.') || c.name.startsWith('calc.'))).toEqual([]);
  });
});

describe('the « Calculs » tab', () => {
  it('lists each calculation with its status, version, quote number and the price the server sent', async () => {
    mount('/', <CalcPanel rec={{ id: OPP }} />, [
      fixture(opportunitiesCalcs, [
        calc({ id: 'c0000000-0000-4000-8000-000000000002', version: 2, status: 'sent', frozen: true, quoteId: 'd0000000-0000-4000-8000-000000000003', quoteNumber: 'DEV-2026-0007', priceCentimes: 150_000 }),
        calc({ id: 'c0000000-0000-4000-8000-000000000001', status: 'cancelled', frozen: true, quoteId: 'd0000000-0000-4000-8000-000000000004', quoteNumber: 'DEV-2026-0006' }),
      ]),
    ]);
    const rows = await waitFor(() => {
      const r = document.querySelectorAll('[data-crm-calcs] [data-calc]');
      expect(r.length).toBe(2);
      return r;
    }, { timeout: 15000 });
    expect(rows[0]!.textContent).toContain('Envoyé');
    expect(rows[0]!.textContent).toContain('Version 2');
    expect(rows[0]!.textContent).toContain('DEV-2026-0007');
    expect(rows[0]!.textContent).toContain(formatMoney(150_000));
    expect(rows[0]!.querySelector('a[href="/a/ventes/devis/d0000000-0000-4000-8000-000000000003"]')).not.toBeNull();
    expect(rows[0]!.querySelector('a[href="/a/calculateur/calculs?id=c0000000-0000-4000-8000-000000000002"]')).not.toBeNull();
    expect(rows[1]!.textContent).toContain('Annulé');
    expect(rows[1]!.textContent).not.toMatch(/DH|Version/);
  });

  it('a draft calculation with no quote, no price: just its status; none: a sentence; a failed read: one line', async () => {
    mount('/', <CalcPanel rec={{ id: OPP }} />, [fixture(opportunitiesCalcs, [calc({ id: 'c0000000-0000-4000-8000-000000000005' })])]);
    await waitFor(() => expect(document.querySelector('[data-calc]')!.textContent).toContain('Brouillon'), { timeout: 15000 });
    expect(document.querySelector('[data-calc] a[href^="/a/ventes"]')).toBeNull();
    cleanup();
    mount('/', <CalcPanel rec={{ id: OPP }} />, [fixture(opportunitiesCalcs, [])]);
    expect(await screen.findByText(/Aucun calcul pour cette opportunité/, undefined, { timeout: 15000 })).toBeTruthy();
    cleanup();
    mount('/', <CalcPanel rec={{ id: OPP }} />, [failure(opportunitiesCalcs, 500, 'internal')]);
    expect(await screen.findByRole('alert', undefined, { timeout: 15000 })).toBeTruthy();
  });

  it('Arabic: statuses and sentences are Arabic', async () => {
    await setLanguage('ar', document, '');
    mount('/', <CalcPanel rec={{ id: OPP }} />, [fixture(opportunitiesCalcs, [calc({ id: 'c0000000-0000-4000-8000-000000000006', status: 'won', quoteId: 'd0000000-0000-4000-8000-000000000008', quoteNumber: 'DEV-2026-0009' })])]);
    await waitFor(() => expect(document.querySelector('[data-calc]')!.textContent).toContain('مقبول'), { timeout: 15000 });
    expect(document.querySelector('[data-calc]')!.textContent).not.toMatch(/Gagné/);
  });
});
