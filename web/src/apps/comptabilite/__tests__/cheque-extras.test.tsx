// W4-7b Web acceptance tests:
// 1. Guided CGNC category selector in NewChequeDialog (FR + AR, payroll AI-wall hint, circulation warning)
// 2. Structured rejection reasons + 'autre' detail validation in LiveChequePrint & StatusDialog
// 3. Remittance slip PDF button on REMISE_FORM (POST /v1/documents/bank_deposit/:id/pdf)
// 4. ChequeAlertsBanner (LCN due this week + circulation vs bank balance) in FR and AR
import {
  DEFAULT_PRINT_PROFILE,
  instrumentBooksGet,
  instrumentBooksList,
  issuedGet,
  issuedList,
  issuedSave,
  mePermissions,
  paymentsSetStatus,
} from '@erp/contract';
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { createMemoryRouter, RouterProvider } from 'react-router';
import { describe, expect, it } from 'vitest';
import { createQueryClient } from '../../../api/query';
import { fixture, fixtureTransport, type FixtureEntry, type RouteFixtures } from '../../../api/transport';
import { SessionGate } from '../../../auth/SessionGate';
import { i18n } from '../../../i18n';
import { appRoutes } from '../../../router';
import { ShellConfigProvider, type ViewRenderers } from '../../../shell/context';
import { FormView } from '../../../views/form/FormView';
import { KanbanView } from '../../../views/kanban/KanbanView';
import { ListView } from '../../../views/list/ListView';
import { chatterServer } from '../../chatter-fixtures';
import { companyServer } from '../../fixtures';
import { salesServer } from '../../ventes/fixtures';
import { comptaServer, paymentId } from '../fixtures';
import { portfolioServer, slipId, type PortfolioOptions } from '../portfolio.fixtures';
import '../screens';

const VIEWS: ViewRenderers = {
  list: (p) => <ListView {...p} />,
  kanban: (p) => <KanbanView {...p} />,
  form: (p) => (p.action.form && p.recordId ? <FormView def={p.action.form} recordId={p.recordId} /> : null),
};

const ALL_PERMS = [
  'sales.view',
  'partners.view',
  'payments.view',
  'payments.record',
  'supplier_payments.view',
  'supplier_payments.record',
  'cheques.prepare',
  'cheques.issue',
];

const chequeBook = {
  id: '10000000-0000-4000-8000-000000000001',
  bankAccountId: '10000000-0000-4000-8000-000000000002',
  kind: 'cheque' as const,
  series: 'W4',
  firstNumber: '0000001',
  lastNumber: '0000005',
  receivedOn: '2026-01-01',
  status: 'active' as const,
  note: null,
};

function renderAt(
  path: string,
  opts: {
    permissions?: string[];
    first?: FixtureEntry[];
    routes?: RouteFixtures;
    portfolio?: PortfolioOptions;
    withAccounting?: boolean;
  } = {},
) {
  const pf = portfolioServer(opts.portfolio);
  const acc = opts.withAccounting ? comptaServer() : null;
  const transport = fixtureTransport(
    [
      ...(opts.first ?? []),
      fixture(mePermissions, opts.permissions ?? ALL_PERMS),
      ...companyServer(),
      ...pf.entries,
      ...(acc ? acc.entries : []),
      ...salesServer().entries,
      ...chatterServer().entries,
    ],
    {
      'GET /v1/web/session': { status: 200, body: { state: 'signed_in', displayName: 'Nadia' } },
      'POST /v1/instrument-print/issue-place': { status: 200, body: { city: 'Casablanca', arabicWordsConfirmed: false } },
      ...opts.routes,
    },
  );
  const router = createMemoryRouter(appRoutes(), { initialEntries: [path] });
  const view = render(
    <SessionGate transport={transport} queryClient={createQueryClient()}>
      <ShellConfigProvider views={VIEWS}>
        <RouterProvider router={router} />
      </ShellConfigProvider>
    </SessionGate>,
  );
  return {
    ...view,
    transport,
    user: userEvent.setup(),
    calls: (name: string) => transport.calls.filter((c) => c.name === name),
  };
}

describe('W4-7b cheque extras web UI', () => {
  it('shows LCN due this week and circulation vs balance alerts on Portefeuille in FR and AR', async () => {
    const activeAlerts = {
      asOf: '2026-11-18',
      weekEnd: '2026-11-24',
      lcnDueThisWeek: {
        outgoing: {
          count: 1,
          totalCentimes: 450_000,
          items: [
            {
              id: '20000000-0000-4000-8000-000000000001',
              source: 'payment' as const,
              instrumentNumber: 'LCN-7701',
              partnerName: 'Bois du Moyen Atlas',
              dueDate: '2026-11-20',
              daysUntilDue: 2,
              amountCentimes: 450_000,
              bankName: 'Banque Populaire',
            },
          ],
        },
        incoming: { count: 0, totalCentimes: 0, items: [] },
      },
      circulationVsBalance: {
        inCirculationCount: 2,
        inCirculationCentimes: 800_000,
        bankBalanceCentimes: 500_000,
        bankBalanceAsOf: '2026-11-17',
        projectedBalanceCentimes: -300_000,
        alertLevel: 'danger' as const,
        accounts: [],
      },
    };
    renderAt('/a/comptabilite/portefeuille', { portfolio: { alerts: activeAlerts } });

    expect(await screen.findByText(/1 LCN fournisseur à échéance cette semaine/)).toBeVisible();
    expect(screen.getByText('LCN-7701')).toBeVisible();
    expect(screen.getByTestId('cheque-circulation-alert')).toHaveTextContent(
      /les chèques en circulation dépassent le solde bancaire disponible/i,
    );

    i18n.addResourceBundle('ar', 'compta', (await import('../../../i18n/ar/compta.json')).default, true, true);
    try {
      await i18n.changeLanguage('ar');
      expect(await screen.findByText(/يتجاوز الرصيد البنكي المتاح/)).toBeVisible();
    } finally {
      await i18n.changeLanguage('fr');
    }
  });

  it('offers guided CGNC category selector in NewChequeDialog with payroll AI-wall hint and sends nonSupplierCategory', async () => {
    const savedId = '30000000-0000-4000-8000-000000000001';
    const { user, calls } = renderAt('/a/comptabilite/portefeuille', {
      first: [
        fixture(instrumentBooksList, [chequeBook]),
        fixture(issuedSave, { id: savedId }),
      ],
      portfolio: {
        alerts: {
          asOf: '2026-11-18',
          weekEnd: '2026-11-24',
          lcnDueThisWeek: {
            outgoing: { count: 0, totalCentimes: 0, items: [] },
            incoming: { count: 0, totalCentimes: 0, items: [] },
          },
          circulationVsBalance: {
            inCirculationCount: 1,
            inCirculationCentimes: 900_000,
            bankBalanceCentimes: 500_000,
            bankBalanceAsOf: '2026-11-17',
            projectedBalanceCentimes: -400_000,
            alertLevel: 'danger',
            accounts: [],
          },
        },
      },
    });

    await user.click(await screen.findByRole('button', { name: 'Nouveau' }));
    const dialog = within(await screen.findByRole('dialog', { name: 'Préparer un chèque' }));
    await within(dialog.getByLabelText('Chéquier')).findByRole('option', { name: /0000001/ });

    // Circulation warning is surfaced right inside the cheque preparation dialog
    expect(await dialog.findByTestId('cheque-circulation-alert')).toBeVisible();

    const catSelect = await dialog.findByLabelText('Catégorie (hors fournisseur)');
    await user.selectOptions(catSelect, 'cnss');
    expect(dialog.getByText(/Compte CGNC : 4441/)).toBeVisible();
    expect(dialog.getByText(/protégée contre tout accès IA/)).toBeVisible();

    fireEvent.change(dialog.getByLabelText('Bénéficiaire'), { target: { value: 'CNSS Maroc' } });
    fireEvent.change(dialog.getByLabelText('Montant (DH)'), { target: { value: '3500' } });
    fireEvent.change(dialog.getByLabelText('Date d’émission'), { target: { value: '18/11/2026' } });

    await user.click(dialog.getByRole('button', { name: 'Enregistrer' }));
    await waitFor(() => expect(calls(issuedSave.name)).toHaveLength(1));
    expect(calls(issuedSave.name)[0]?.input).toMatchObject({
      nonSupplierCategory: 'cnss',
      payeeName: 'CNSS Maroc',
      amountCentimes: 350_000,
    });
  });

  it('requires detail for "autre" and sends structured reasonCode on LiveChequePrint outcome', async () => {
    const paperId = '40000000-0000-4000-8000-000000000001';
    const leafId = '40000000-0000-4000-8000-000000000002';
    const givenPaper = {
      id: paperId,
      kind: 'cheque' as const,
      bookId: chequeBook.id,
      leafId,
      leafNumber: '0000001',
      bankAccountId: chequeBook.bankAccountId,
      supplierId: null,
      expenseId: null,
      payeeName: 'Fournisseur Test',
      amountCentimes: 50_000,
      wordsLang: 'fr' as const,
      place: 'Casablanca',
      issueDate: '2026-11-10',
      dueDate: null,
      state: 'given' as const,
      handwritten: true,
      outcome: null,
      outcomeOn: null,
    };

    const { user, calls } = renderAt('/a/comptabilite/portefeuille', {
      first: [
        fixture(instrumentBooksList, [chequeBook]),
        fixture(issuedList, [givenPaper]),
        fixture(instrumentBooksGet, {
          ...chequeBook,
          createdBy: paperId,
          createdAt: '2026-01-01T10:00:00Z',
          leaves: [
            {
              id: leafId,
              number: '0000001',
              state: 'used',
              issuedInstrumentId: paperId,
              spoiledReason: null,
              spoiledBy: null,
              spoiledAt: null,
              photoFileId: null,
            },
          ],
        }),
      ],
      routes: {
        'POST /v1/instrument-print/profile': {
          status: 200,
          body: {
            id: paperId,
            layoutId: paperId,
            version: 1,
            bankCode: '007',
            bankFamily: 'Attijariwafa',
            layout: { kind: 'cheque', fields: {}, protectedZones: {} },
            settings: DEFAULT_PRINT_PROFILE,
            generic: false,
            scaleOk: true,
            calibrated: true,
          },
        },
        'POST /v1/instrument-print/history': { status: 200, body: [] },
        'POST /v1/instrument-print/outcome': { status: 200, body: { id: paperId } },
      },
    });

    await user.click(await screen.findByRole('button', { name: 'Nouveau' }));
    const dialog = within(await screen.findByRole('dialog', { name: 'Préparer un chèque' }));
    await user.click(await dialog.findByText('Imprimer ou suivre un papier enregistré'));

    const outcomeSelect = await dialog.findByLabelText('Sort du papier remis');
    await user.selectOptions(outcomeSelect, 'rejected');

    const reasonSelect = await dialog.findByLabelText('Motif de rejet');
    const saveBtn = dialog.getByRole('button', { name: 'Enregistrer le résultat' });
    expect(saveBtn).toBeDisabled();

    // Selecting 'autre' keeps button disabled until detail is typed
    await user.selectOptions(reasonSelect, 'autre');
    expect(saveBtn).toBeDisabled();

    // Selecting standard BAM reason enables immediately without requiring free text
    await user.selectOptions(reasonSelect, 'absence_ou_insuffisance_provision');
    expect(saveBtn).toBeEnabled();

    // 2026-12-22: a mistyped date is not replaced by the one that stood there before: nothing is sent, the cursor goes to it
    const day = dialog.getByLabelText('Date du résultat');
    await user.clear(day);
    await user.type(day, '31/11/2026');
    await user.click(saveBtn);
    expect(day).toHaveFocus();
    expect(calls('POST /v1/instrument-print/outcome')).toHaveLength(0);
    await user.clear(day);
    await user.type(day, '30/11/2026');

    await user.click(saveBtn);
    await waitFor(() => expect(calls('POST /v1/instrument-print/outcome')).toHaveLength(1));
    expect(calls('POST /v1/instrument-print/outcome')[0]?.input).toMatchObject({
      paperId,
      outcome: 'rejected',
      reasonCode: 'absence_ou_insuffisance_provision',
      on: '2026-11-30',
    });
  });

  it('wires structured rejection reason into StatusDialog on bounced customer cheque payment', async () => {
    // paymentId(10) in comptaServer is a recorded customer cheque
    const { user, calls } = renderAt(`/a/comptabilite/paiements/${paymentId(10)}`, {
      withAccounting: true,
    });
    const bounceBtn = await screen.findByRole('button', { name: 'Marquer comme rejeté' });
    await user.click(bounceBtn);
    const dialog = within(await screen.findByRole('dialog', { name: 'Paiement rejeté' }));

    const select = await dialog.findByLabelText('Motif de rejet');
    await user.selectOptions(select, 'autre');
    const confirm = dialog.getByRole('button', { name: 'Marquer comme rejeté' });
    expect(confirm).toBeDisabled();

    fireEvent.change(dialog.getByLabelText('Précisez le motif'), { target: { value: 'Signature manquante au verso' } });
    expect(confirm).toBeEnabled();

    await user.click(confirm);
    await waitFor(() => expect(calls(paymentsSetStatus.name)).toHaveLength(1));
    expect(calls(paymentsSetStatus.name)[0]?.input).toMatchObject({
      paymentId: paymentId(10),
      status: 'bounced',
      rejectReasonCode: 'autre',
      rejectReason: 'Signature manquante au verso',
    });
  });

  it('exposes the remittance slip PDF print button on REMISE_FORM', async () => {
    const { user, calls } = renderAt(`/a/comptabilite/remises/${slipId(1)}`, {
      routes: {
        [`POST /v1/documents/bank_deposit/${slipId(1)}/pdf`]: {
          status: 200,
          body: { fileId: '50000000-0000-4000-8000-000000000001' },
        },
        'GET /v1/files/50000000-0000-4000-8000-000000000001': {
          status: 200,
          body: new Blob(['%PDF-1.3'], { type: 'application/pdf' }),
        },
      },
    });
    const printBtn = await screen.findByRole('button', { name: 'Imprimer le bordereau (PDF)' });
    expect(printBtn).toBeVisible();
    await user.click(printBtn);
    await waitFor(() => expect(calls(`POST /v1/documents/bank_deposit/${slipId(1)}/pdf`)).toHaveLength(1));
  });

  it('includes stored rejectReasonCode when submitting a follow-up noticeReceivedOn in LiveChequePrint', async () => {
    const paperId = '60000000-0000-4000-8000-000000000001';
    const leafId = '60000000-0000-4000-8000-000000000002';
    const rejectedPaper = {
      id: paperId,
      kind: 'cheque' as const,
      bookId: chequeBook.id,
      leafId,
      leafNumber: '0000001',
      bankAccountId: chequeBook.bankAccountId,
      supplierId: null,
      expenseId: null,
      payeeName: 'Bailleur Atlas',
      amountCentimes: 200_000,
      wordsLang: 'fr' as const,
      place: 'Casablanca',
      issueDate: '2026-11-10',
      dueDate: null,
      state: 'given' as const,
      handwritten: true,
      outcome: 'rejected' as const,
      outcomeOn: '2026-11-12',
      rejectReasonCode: 'absence_ou_insuffisance_provision' as const,
    };

    const { user, calls } = renderAt('/a/comptabilite/portefeuille', {
      first: [
        fixture(instrumentBooksList, [chequeBook]),
        fixture(issuedList, [rejectedPaper]),
        fixture(issuedGet, {
          ...rejectedPaper,
          cause: null,
          drawerName: null,
          drawerAddress: null,
          wordsText: null,
          paymentId: null,
          ledgerEntryId: null,
          givenTo: null,
          rejectReason: 'Absence ou insuffisance de provision',
          noticeReceivedOn: null,
          preparedBy: paperId,
          preparedAt: '2026-11-10T10:00:00Z',
          cancelledBy: null,
          cancelledAt: null,
          cancelReason: null,
          allocations: [],
        }),
        fixture(instrumentBooksGet, {
          ...chequeBook,
          createdBy: paperId,
          createdAt: '2026-01-01T10:00:00Z',
          leaves: [
            {
              id: leafId,
              number: '0000001',
              state: 'used',
              issuedInstrumentId: paperId,
              spoiledReason: null,
              spoiledBy: null,
              spoiledAt: null,
              photoFileId: null,
            },
          ],
        }),
      ],
      routes: {
        'POST /v1/instrument-print/history': { status: 200, body: [] },
        'POST /v1/instrument-print/outcome': { status: 200, body: { id: paperId } },
      },
    });

    await user.click(await screen.findByRole('button', { name: 'Nouveau' }));
    const dialog = within(await screen.findByRole('dialog', { name: 'Préparer un chèque' }));
    await user.click(await dialog.findByText('Imprimer ou suivre un papier enregistré'));

    const noticeInput = await dialog.findByLabelText('Date de réception de l’injonction bancaire');
    await user.clear(noticeInput);
    await user.type(noticeInput, '15/11/2026');
    await user.tab();
    await user.click(dialog.getByRole('button', { name: 'Enregistrer le résultat' }));

    await waitFor(() => expect(calls('POST /v1/instrument-print/outcome')).toHaveLength(1));
    expect(calls('POST /v1/instrument-print/outcome')[0]?.input).toMatchObject({
      paperId,
      outcome: 'rejected',
      reasonCode: 'absence_ou_insuffisance_provision',
      reason: 'Absence ou insuffisance de provision',
      noticeReceivedOn: '2026-11-15',
    });
  });
});
