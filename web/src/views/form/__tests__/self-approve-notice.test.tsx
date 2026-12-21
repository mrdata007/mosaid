import { checksDecide, checksDecideCompanyLegal, checksWaiting, meCompany, mePermissions } from '@erp/contract';
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { createMemoryRouter, RouterProvider } from 'react-router';
import { describe, expect, it } from 'vitest';
import { createQueryClient } from '../../../api/query';
import { fixture, fixtureTransport } from '../../../api/transport';
import { SessionGate } from '../../../auth/SessionGate';
import { setLanguage } from '../../../i18n';
import { PermissionsProvider } from '../../../shell/context';
import { SelfApproveNotice } from '../SelfApproveNotice';

const COMPANY_ID = '00000000-0000-4000-8000-000000000001';
const CHECK_ID = '00000000-0000-4000-8000-000000000099';
const CUST_ID = '00000000-0000-4000-8000-000000000050';
const SUPP_ID = '00000000-0000-4000-8000-000000000060';

function baseCompany(overrides: Record<string, unknown> = {}) {
  return {
    id: COMPANY_ID,
    name: 'Atelier Solo',
    invoicingLive: false,
    pricesIncludeVat: true,
    lockConfirmedOrders: false,
    invoiceNumberFormat: '{kind_prefix}-{year}-{number:0000}',
    isOwner: true,
    soleChecker: true,
    constructionPack: false,
    costBasis: 'ht' as const,
    costBasisStatus: { locked: false, vatOnSales: true, ledgerLive: false, vatProrataBp: 10000 },
    ...overrides,
  };
}

function waitingRow(subjectType: 'company_legal' | 'customer' | 'supplier', subjectId: string) {
  return {
    id: CHECK_ID,
    subjectType,
    subjectId,
    requestedAt: '2026-12-21T08:00:00Z',
    requestedBy: '00000000-0000-4000-8000-000000000010',
    requestedByName: 'Nadia',
    subjectLabel: null,
    bill: null,
  };
}

function renderNotice(
  props: { subjectType: 'company_legal' | 'customer' | 'supplier'; subjectId: string; checkStatus: string; expectedRev?: number },
  opts: { soleChecker: boolean; permissions: string[] },
) {
  const transport = fixtureTransport(
    [
      fixture(mePermissions, opts.permissions),
      fixture(meCompany, () => baseCompany({ soleChecker: opts.soleChecker })),
      fixture(checksWaiting, () => [waitingRow(props.subjectType, props.subjectId)]),
      fixture(checksDecide, () => ({ ok: true as const })),
      fixture(checksDecideCompanyLegal, () => ({ ok: true as const })),
    ],
    { 'GET /v1/web/session': { status: 200, body: { state: 'signed_in', displayName: 'Nadia' } } },
  );
  const router = createMemoryRouter([{ path: '*', element: <PermissionsProvider><SelfApproveNotice {...props} /></PermissionsProvider> }], { initialEntries: ['/'] });
  render(
    <SessionGate transport={transport} queryClient={createQueryClient()}>
      <RouterProvider router={router} />
    </SessionGate>,
  );
  return { transport, user: userEvent.setup() };
}

describe('SelfApproveNotice (S2)', () => {
  it('hides the button when a separate checker exists (soleChecker=false)', async () => {
    const { transport } = renderNotice(
      { subjectType: 'customer', subjectId: CUST_ID, checkStatus: 'waiting' },
      { soleChecker: false, permissions: ['text.check', 'partners.view'] },
    );
    await waitFor(() => expect(transport.calls.some((c) => c.name === meCompany.name)).toBe(true));
    expect(screen.queryByTestId('self-approve-notice')).toBeNull();
    expect(screen.queryByRole('button', { name: 'Valider maintenant' })).toBeNull();
  });

  it('approves a waiting customer check via checks.decide for a sole-checker owner', async () => {
    const { transport, user } = renderNotice(
      { subjectType: 'customer', subjectId: CUST_ID, checkStatus: 'waiting' },
      { soleChecker: true, permissions: ['text.check', 'partners.view'] },
    );
    expect(await screen.findByText(/Vous êtes le vérificateur/)).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Valider maintenant' }));
    await waitFor(() => {
      const call = transport.calls.find((c) => c.name === checksDecide.name);
      expect(call?.input).toEqual({ checkId: CHECK_ID, approve: true, note: null });
    });
  });

  it('approves a waiting company_legal check via checks.decideCompanyLegal (PIN op) with expectedRev', async () => {
    const { transport, user } = renderNotice(
      { subjectType: 'company_legal', subjectId: COMPANY_ID, checkStatus: 'waiting', expectedRev: 3 },
      { soleChecker: true, permissions: ['text.check', 'company.edit'] },
    );
    expect(await screen.findByText(/code PIN sera demandé/)).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Valider maintenant' }));
    await waitFor(() => {
      const call = transport.calls.find((c) => c.name === checksDecideCompanyLegal.name);
      expect(call?.input).toEqual({ checkId: CHECK_ID, approve: true, note: null, expectedRev: 3 });
    });
  });

  it('renders Arabic wording cleanly for supplier self-approval', async () => {
    await setLanguage('ar');
    try {
      renderNotice(
        { subjectType: 'supplier', subjectId: SUPP_ID, checkStatus: 'waiting' },
        { soleChecker: true, permissions: ['text.check', 'partners.view'] },
      );
      expect(await screen.findByText(/أنت المدقق/)).toBeInTheDocument();
      expect(screen.getByRole('button', { name: 'المصادقة الآن' })).toBeInTheDocument();
    } finally {
      await setLanguage('fr');
    }
  });
});
