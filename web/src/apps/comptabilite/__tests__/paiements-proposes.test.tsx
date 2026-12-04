// 1300 Comptabilité › Clients › Paiements proposés: the list of proposed customer payments (Mosaid IA), Confirmer
// (payments.confirm_proposal, the PIN comes from the API client) / Rejeter (payments.reject_proposal); empty state;
// read only without payments.record; Arabic labels.
import { mePermissions, paymentsConfirmProposal, paymentsProposals, paymentsRejectProposal, type OpOutput } from '@erp/contract';
import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { createMemoryRouter, RouterProvider } from 'react-router';
import { afterEach, describe, expect, it } from 'vitest';
import { createQueryClient } from '../../../api/query';
import { fixture, fixtureTransport, type FixtureEntry } from '../../../api/transport';
import { SessionGate } from '../../../auth/SessionGate';
import { i18n } from '../../../i18n';
import { appRoutes } from '../../../router';
import { ShellConfigProvider, type ViewRenderers } from '../../../shell/context';
import { companyServer } from '../../fixtures';
import { allocationNumbers } from '../paiements-proposes';

const VIEWS: ViewRenderers = { list: () => null, form: () => null };
const PERMS = ['sales.view', 'partners.view', 'payments.view', 'payments.record', 'payments.propose'];
const P1 = '00000000-0000-4000-8000-000000007001';
const INV = '00000000-0000-4000-8000-000000007101';
const PAY = '00000000-0000-4000-8000-000000007201';

const ROWS: OpOutput<typeof paymentsProposals> = [
  {
    id: P1,
    status: 'proposed',
    customerId: '00000000-0000-4000-8000-000000007301',
    customerName: 'Atlas Grossiste',
    method: 'transfer',
    amountCentimes: 120000,
    paidOn: '2026-12-03',
    instrumentNumber: null,
    bankName: null,
    drawerName: null,
    dueDate: null,
    note: 'Virement reçu ce matin',
    allocations: [{ documentId: INV, displayNumber: 'FA-2026-0007', amountCentimes: 120000 }],
    paymentId: null,
    proposedAtLocal: '03/12/2026 10:15',
    decidedAtLocal: null,
  },
];

function renderRoute(entries: FixtureEntry[], permissions = PERMS) {
  const transport = fixtureTransport([fixture(mePermissions, permissions), ...companyServer(), ...entries], {
    'GET /v1/web/session': { status: 200, body: { state: 'signed_in', displayName: 'Salma' } },
  });
  const router = createMemoryRouter(appRoutes(), { initialEntries: ['/a/comptabilite/paiements-proposes'] });
  render(
    <SessionGate transport={transport} queryClient={createQueryClient()}>
      <ShellConfigProvider views={VIEWS}>
        <RouterProvider router={router} />
      </ShellConfigProvider>
    </SessionGate>,
  );
  return { calls: (name: string) => transport.calls.filter((c) => c.name === name) };
}

afterEach(async () => {
  await i18n.changeLanguage('fr');
});

describe('Paiements proposés', () => {
  it('allocationNumbers: the printed numbers, ? when missing', () => {
    expect(allocationNumbers({ allocations: [{ documentId: INV, displayNumber: 'FA-1', amountCentimes: 1 }, { documentId: PAY, displayNumber: null, amountCentimes: 2 }] })).toEqual(['FA-1', '?']);
  });

  it('lists a proposal; Confirmer sends payments.confirm_proposal with an event id; Rejeter sends payments.reject_proposal', async () => {
    const { calls } = renderRoute([fixture(paymentsProposals, ROWS), fixture(paymentsConfirmProposal, { id: PAY }), fixture(paymentsRejectProposal, { ok: true })]);
    const row = await screen.findByTestId(`proposal-${P1}`, undefined, { timeout: 15_000 });
    expect(within(row).getByText('Atlas Grossiste')).toBeTruthy();
    expect(within(row).getByText('FA-2026-0007')).toBeTruthy();
    expect(within(row).getByText('Virement reçu ce matin')).toBeTruthy();
    await userEvent.click(within(row).getByRole('button', { name: 'Confirmer' }));
    await waitFor(() => expect(calls('payments.confirm_proposal')).toHaveLength(1));
    const sent = calls('payments.confirm_proposal')[0]!.input as { proposalId: string; clientEventId: string };
    expect(sent.proposalId).toBe(P1);
    expect(sent.clientEventId).toMatch(/^[0-9a-f-]{36}$/);
    await userEvent.click(within(row).getByRole('button', { name: 'Rejeter' }));
    await waitFor(() => expect(calls('payments.reject_proposal')).toHaveLength(1));
    expect(calls('payments.reject_proposal')[0]!.input).toEqual({ proposalId: P1 });
  }, 20_000);

  it('empty state', async () => {
    renderRoute([fixture(paymentsProposals, [])]);
    await waitFor(() => expect(screen.getByText('Aucun paiement proposé en attente.')).toBeTruthy(), { timeout: 15_000 });
  }, 20_000);

  it('without payments.record: read only (no Confirmer / Rejeter)', async () => {
    renderRoute([fixture(paymentsProposals, ROWS)], ['sales.view', 'partners.view', 'payments.view']);
    const row = await screen.findByTestId(`proposal-${P1}`, undefined, { timeout: 15_000 });
    expect(within(row).queryByRole('button')).toBeNull();
  }, 20_000);

  it('Arabic labels', async () => {
    i18n.addResourceBundle('ar', 'compta', (await import('../../../i18n/ar/compta.json')).default, true, true);
    await i18n.changeLanguage('ar');
    renderRoute([fixture(paymentsProposals, ROWS)]);
    const row = await screen.findByTestId(`proposal-${P1}`, undefined, { timeout: 15_000 });
    expect(within(row).getByRole('button', { name: 'تأكيد' })).toBeTruthy();
    expect(within(row).getByRole('button', { name: 'رفض' })).toBeTruthy();
  }, 20_000);
});
