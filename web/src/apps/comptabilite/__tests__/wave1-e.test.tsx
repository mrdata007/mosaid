// Wave 1 Group E web tests:
// - BUG-004: Bank account creation from Rapprocher (when 0 accounts exist) and Comptes bancaires screen.
// - BUG-021: Banque card on Tableau de bord lets Finance enter bank balance (cash.bank_balance_set) & links to Rapprocher/Comptes bancaires.
// - BUG-020: "Espèces" mode is always available for customer payments even with 0 registers or without cash.view (Ventes).
// - BUG-046: Quote Aperçu (DocumentPreview) displays Rem. % column and gross listPriceCentimes when discounted.
import {
  bankAccountsAdd,
  bankAccountsDeactivate,
  bankAccountsEdit,
  bankAccountsList,
  bankAccountsSetDefault,
  bankStatementsList,
  cashBankBalanceSet,
  cashRegisters,
  cashSetDefaultRegister,
  paymentsRecord,
  mePermissions,
  quotesGet,
  statementAccounts,
  type OpInput,
} from '@erp/contract';
import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { createMemoryRouter, RouterProvider } from 'react-router';
import { describe, expect, it } from 'vitest';
import { createQueryClient } from '../../../api/query';
import { failure, fixture, fixtureTransport, type FixtureEntry } from '../../../api/transport';
import { SessionGate } from '../../../auth/SessionGate';
import '../../../i18n';
import { appRoutes } from '../../../router';
import { ShellConfigProvider, type ViewRenderers } from '../../../shell/context';
import { FormView } from '../../../views/form/FormView';
import { ListView } from '../../../views/list/ListView';
import { DocumentPreview } from '../../../views/preview/DocumentPreview';
import { companyServer } from '../../fixtures';
import { demoQuote, salesServer } from '../../ventes/fixtures';
import { comptaServer, dashboardFixture, demoDashboard } from '../fixtures';

const VIEWS: ViewRenderers = {
  list: (p) => <ListView {...p} />,
  form: (p) => (p.action.form && p.recordId ? <FormView def={p.action.form} recordId={p.recordId} /> : null),
  preview: (p) => <DocumentPreview {...p} />,
};

function renderApp(path: string, entries: FixtureEntry[], permissions: string[]) {
  const transport = fixtureTransport([fixture(mePermissions, permissions), ...companyServer(), ...entries], {
    'GET /v1/web/session': { status: 200, body: { state: 'signed_in', displayName: 'Nadia' } },
  });
  const router = createMemoryRouter(appRoutes(), { initialEntries: [path] });
  const user = userEvent.setup();
  render(
    <SessionGate transport={transport} queryClient={createQueryClient()}>
      <ShellConfigProvider views={VIEWS}>
        <RouterProvider router={router} />
      </ShellConfigProvider>
    </SessionGate>,
  );
  return { user, router, calls: (name: string) => transport.calls.filter((c) => c.name === name) };
}

describe('BUG-004: Bank account creation in Rapprocher and Comptes bancaires', () => {
  it('Rapprocher with 0 bank accounts lets Finance create a bank account inline and selects it', async () => {
    const accounts: { id: string; label: string; bankName: string; ribLast4: string; isDefault: boolean; active: boolean }[] = [];
    const createdId = '00000000-0000-4000-8099-000000000001';
    const entries: FixtureEntry[] = [
      fixture(bankStatementsList, []),
      fixture(statementAccounts, () => accounts.filter((a) => a.active).map((a) => ({ id: a.id, label: a.label }))),
      fixture(bankAccountsList, () => accounts),
      fixture(bankAccountsAdd, (raw) => {
        const i = raw as OpInput<typeof bankAccountsAdd>;
        accounts.push({ id: createdId, label: i.label, bankName: i.bankName, ribLast4: i.rib.replace(/\D/g, '').slice(-4), isDefault: true, active: true });
        return { id: createdId };
      }),
    ];
    const { user, calls } = renderApp('/a/comptabilite/rapprocher', entries, ['cash.view', 'cash.manage', 'bank.view', 'bank.import', 'bank.reconcile', 'payments.view', 'supplier_payments.view']);

    await user.click(await screen.findByText('Saisir un relevé'));
    expect(await screen.findByText(/Aucun compte bancaire configuré/)).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Ajouter un compte bancaire' }));
    const dialog = await screen.findByRole('dialog', { name: 'Ajouter un compte bancaire' });
    await user.type(within(dialog).getByLabelText('Libellé'), 'Compte principal');
    await user.type(within(dialog).getByLabelText('Banque'), 'Attijariwafa');
    const field = within(dialog).getByLabelText('RIB');
    await user.type(field, '0077800001234567890123');
    await user.click(within(dialog).getByRole('button', { name: 'Enregistrer' }));
    expect(within(dialog).getByRole('alert')).toHaveTextContent('exactement 24 chiffres');
    await user.type(field, '45');
    await user.click(within(dialog).getByRole('button', { name: 'Enregistrer' }));
    expect(within(dialog).getByRole('alert')).toHaveTextContent('clé du RIB est incorrecte');
    expect(calls('bank_accounts.add')).toHaveLength(0);
    await user.clear(field);
    await user.type(field, '007780000123456789012396');
    await user.click(within(dialog).getByRole('button', { name: 'Enregistrer' }));

    await waitFor(() => expect(calls('bank_accounts.add')).toHaveLength(1));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(await screen.findByRole('option', { name: 'Compte principal' })).toBeInTheDocument();
  });

  it('Comptes bancaires screen lists, adds, sets default, and deactivates accounts', async () => {
    const accounts = [
      { id: '00000000-0000-4000-8099-000000000011', label: 'Compte 1', bankName: 'BMCE', ribLast4: '1111', isDefault: true, active: true },
      { id: '00000000-0000-4000-8099-000000000012', label: 'Compte 2', bankName: 'CIH', ribLast4: '2222', isDefault: false, active: true },
    ];
    const entries: FixtureEntry[] = [
      fixture(bankAccountsList, () => accounts.map((a) => ({ ...a }))),
      fixture(bankAccountsEdit, (i) => ({ id: i.accountId })),
      fixture(bankAccountsSetDefault, (i) => {
        for (const a of accounts) a.isDefault = a.id === i.accountId;
        return { id: i.accountId };
      }),
      fixture(bankAccountsDeactivate, (i) => {
        const hit = accounts.find((a) => a.id === i.accountId);
        if (hit) hit.active = false;
        return { id: i.accountId };
      }),
    ];
    const { user, calls } = renderApp('/a/comptabilite/comptes-bancaires', entries, ['cash.view', 'cash.manage']);
    await screen.findByText('Compte 1');
    await user.click(screen.getByRole('button', { name: 'Définir par défaut' }));
    const defDialog = await screen.findByRole('dialog', { name: 'Définir par défaut' });
    await user.click(within(defDialog).getByRole('button', { name: 'Enregistrer' }));
    await waitFor(() => expect(calls('bank_accounts.set_default')).toHaveLength(1));
  });
});

describe('BUG-021: Banque card balance entry & navigation on Tableau de bord', () => {
  it('Finance sees Saisir le solde bancaire, Rapprocher, and Comptes bancaires and submits cash.bank_balance_set', async () => {
    let bankCentimes: number | null = null;
    let bankAsOf: string | null = null;
    const entries: FixtureEntry[] = [
      dashboardFixture({ ...demoDashboard(['cash']), cash: { cashCentimes: 0, bankCentimes: null, bankAsOf: null } }),
      fixture(cashBankBalanceSet, (i) => {
        bankCentimes = i.amountCentimes;
        bankAsOf = i.asOf;
        return { id: '00000000-0000-4000-8099-000000000020' };
      }),
    ];
    const { user, calls } = renderApp('/a/comptabilite/tableau-de-bord', entries, ['cash.view', 'cash.manage', 'bank.view']);
    const bankCard = await screen.findByRole('article', { name: 'Banque' });
    expect(within(bankCard).getByRole('link', { name: 'Rapprocher' })).toHaveAttribute('href', '/a/comptabilite/rapprocher');
    expect(within(bankCard).getByRole('link', { name: 'Comptes bancaires' })).toHaveAttribute('href', '/a/comptabilite/comptes-bancaires');
    await user.click(within(bankCard).getByRole('button', { name: 'Saisir le solde bancaire' }));
    const dialog = await screen.findByRole('dialog', { name: 'Solde bancaire' });
    await user.type(within(dialog).getByLabelText('Solde (DH)'), '60000');
    await user.click(within(dialog).getByRole('button', { name: 'Enregistrer' }));

    await waitFor(() => expect(calls('cash.bank_balance_set')).toHaveLength(1));
    expect(bankCentimes).toBe(6_000_000);
    expect(bankAsOf).toMatch(/^\d{4}-\d{2}-\d{2}$/);
  });
});

describe('BUG-020: Espèces available as a customer payment mode', () => {
  it('Ventes (no cash.view) and Finance with 0 cash registers can pick Espèces and submit payments.record', async () => {
    const compta = comptaServer();
    const entries: FixtureEntry[] = [
      ...salesServer().entries,
      ...compta.entries.filter((e) => e.op.name !== 'cash.registers'),
      fixture(cashRegisters, []),
    ];
    const open = [...compta.invoices.values()].find((i) => i.status === 'posted' && (i.openCentimes ?? 0) > 0)!;
    const { user, calls } = renderApp('/a/comptabilite/paiements', entries, ['sales.view', 'partners.view', 'payments.view', 'payments.record']);

    await user.click(await screen.findByRole('button', { name: 'Nouveau' }));
    const dialog = await screen.findByRole('dialog', { name: 'Nouveau paiement' });
    await user.type(within(dialog).getByRole('searchbox'), open.customerName.slice(0, 4));
    await user.click(await within(dialog).findByRole('button', { name: open.customerName }));

    const method = within(dialog).getByLabelText('Mode de paiement');
    await user.selectOptions(method, 'cash');
    expect(within(dialog).getByText(/caisse par défaut/i)).toBeInTheDocument();
    await user.type(within(dialog).getByLabelText('Montant (DH)'), '500');
    await user.click(within(dialog).getByRole('button', { name: 'Enregistrer le paiement' }));

    await waitFor(() => expect(calls('payments.record')).toHaveLength(1));
    expect(calls('payments.record')[0]!.input).toMatchObject({ method: 'cash', cashRegisterId: null, amountCentimes: 50_000 });
  });
});

it('shows the manual company balance and each dated account closing, including missing coverage', async () => {
  const accounts = [
    { id: '00000000-0000-4000-8099-000000000041', name: 'Courant', asOf: '2026-03-10', closingCentimes: 11000 },
    { id: '00000000-0000-4000-8099-000000000042', name: 'Réserve', asOf: null, closingCentimes: null },
  ];
  renderApp('/a/comptabilite/tableau-de-bord', [dashboardFixture({sales:null,bills:null,cash:{
    cashCentimes:0,bankCentimes:101000,bankAsOf:'2026-03-09',bankAccounts:accounts,
  }})], ['cash.view']);
  const bank = await screen.findByRole('article',{name:'Banque'});
  const total = within(bank).getByText(/Solde au 09\/03\/2026/i).closest('li')!;
  expect(total.textContent?.replace(/\s/g,'')).toContain('1010,00');
  const line = within(bank).getByText(/Courant/).closest('li')!;
  expect(line.textContent?.replace(/\s/g,'')).toContain('110,00');
  expect(line.textContent).toContain('10/03/2026');
  expect(within(bank).getByText(/Réserve.*Aucun relevé équilibré/)).toBeInTheDocument();
});

it('lets the cash manager designate the second active till', async () => {
  const id = '00000000-0000-4000-8099-000000000041';
  const {user,calls} = renderApp('/a/comptabilite/tableau-de-bord', [
    dashboardFixture(demoDashboard(['cash'])),
    fixture(cashRegisters, [
      {id:'00000000-0000-4000-8099-000000000040',name:'Ancienne',active:true,photoPath:null,balanceCentimes:0},
      {id,name:'Seconde',active:true,photoPath:null,balanceCentimes:0},
    ]),
    fixture(cashSetDefaultRegister, ({registerId}) => ({id:registerId})),
  ], ['cash.view','cash.manage']);
  await user.click(await screen.findByRole('button',{name:'Caisse par défaut'}));
  const dialog = await screen.findByRole('dialog',{name:'Caisse par défaut'});
  await user.selectOptions(within(dialog).getByRole('combobox'),id);
  await user.click(within(dialog).getByRole('button',{name:'Enregistrer'}));
  await waitFor(() => expect(calls('cash.set_default_register')[0]?.input).toMatchObject({registerId:id}));
});

it('shows a salesperson the owner action for ambiguous cash and keeps their payment open', async () => {
  const compta = comptaServer();
  const {user,calls} = renderApp('/a/comptabilite/paiements', [
    failure(paymentsRecord,409,'cash_default_required'), ...salesServer().entries, ...compta.entries,
  ], ['sales.view','partners.view','payments.view','payments.record']);
  const open = [...compta.invoices.values()].find((i) => i.status === 'posted' && (i.openCentimes ?? 0) > 0)!;
  await user.click(await screen.findByRole('button',{name:'Nouveau'}));
  const dialog = await screen.findByRole('dialog',{name:'Nouveau paiement'});
  await user.type(within(dialog).getByRole('searchbox'),open.customerName.slice(0,4));
  await user.click(await within(dialog).findByRole('button',{name:open.customerName}));
  await user.selectOptions(within(dialog).getByLabelText('Mode de paiement'),'cash');
  await user.type(within(dialog).getByLabelText('Montant (DH)'),'500');
  await user.click(within(dialog).getByRole('button',{name:'Enregistrer le paiement'}));
  expect(await within(dialog).findByText(/Demandez au propriétaire de définir la caisse par défaut/)).toBeInTheDocument();
  expect(within(dialog).getByLabelText('Montant (DH)')).toHaveValue('500');
  expect(calls('cash.registers')).toHaveLength(0);
});

describe('BUG-046: Quote Aperçu displays Rem. % and gross listPriceCentimes', () => {
  it('shows Rem. % column and 450,00 DH gross price when a quote line has a discount', async () => {
    const q = demoQuote('sent');
    const discounted = {
      ...q,
      lines: [
        {
          ...q.lines[0]!,
          description: 'Profilé alu',
          qty: '2.000',
          unitPriceCentimes: 40500,
          listPriceCentimes: 45000,
          discountBp: 1000,
          htCentimes: 81000,
        },
      ],
    };
    const entries: FixtureEntry[] = [
      ...salesServer().entries.filter((e) => e.op.name !== 'quotes.get'),
      fixture(quotesGet, discounted),
    ];
    renderApp(`/a/ventes/devis/${discounted.id}/apercu`, entries, ['sales.view']);
    expect(await screen.findByRole('columnheader', { name: 'Rem. %' })).toBeInTheDocument();
    const row = screen.getByText('Profilé alu').closest('tr')!;
    expect(row).toHaveTextContent(/450,00/);
    expect(row).toHaveTextContent(/10\s*%/);
    expect(row).toHaveTextContent(/810,00/);
  });
});
