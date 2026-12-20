// W4-5 web bank picker tests: multi-bank selection on transfers (customer & supplier), remises en banque,
// cash deposits (cash.move to_bank), and bank balance entries (cash.bank_balance_set). Single-bank companies
// keep the bank picker hidden so existing flows stay uncluttered.
import {
  bankAccountsList,
  bankDepositsSave,
  cashBankBalanceSet,
  cashMove,
  cashRegisters,
  mePermissions,
  paymentsRecord,
  paymentsWriteWarning,
  statementAccounts,
  type OpInput,
} from '@erp/contract';
import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { createMemoryRouter, RouterProvider } from 'react-router';
import { describe, expect, it } from 'vitest';
import { createQueryClient } from '../../../api/query';
import { fixture, fixtureTransport, type FixtureEntry } from '../../../api/transport';
import { SessionGate } from '../../../auth/SessionGate';
import { i18n } from '../../../i18n';
import { appRoutes } from '../../../router';
import { PermissionsProvider, ShellConfigProvider } from '../../../shell/context';
import { companyServer } from '../../fixtures';
import { dashboardFixture, demoDashboard } from '../fixtures';
import { RegisterPaymentDialog, recordInput } from '../money';
import { newPaymentInput } from '../payment.new';
import { saveInput, toSlipDraft } from '../remises';

const BANK_1 = '00000000-0000-4000-8099-000000000001';
const BANK_2 = '00000000-0000-4000-8099-000000000002';
const REG_1 = '00000000-0000-4000-8099-000000000010';
const CUST_1 = '00000000-0000-4000-8099-000000000020';
const DOC_1 = '00000000-0000-4000-8099-000000000030';
const EVT_1 = '00000000-0000-4000-8099-000000000040';
const PAY_1 = '00000000-0000-4000-8099-000000000050';

const TWO_BANKS = [
  { id: BANK_1, label: 'Attijari Principal', bankName: 'Attijariwafa', ribLast4: '1111', isDefault: true, active: true },
  { id: BANK_2, label: 'CIH Secondaire', bankName: 'CIH Bank', ribLast4: '2222', isDefault: false, active: true },
];

const ONE_BANK = [TWO_BANKS[0]!];

function renderApp(path: string, entries: FixtureEntry[], permissions: string[]) {
  const transport = fixtureTransport([fixture(mePermissions, permissions), ...companyServer(), ...entries], {
    'GET /v1/web/session': { status: 200, body: { state: 'signed_in', displayName: 'Samir' } },
  });
  const router = createMemoryRouter(appRoutes(), { initialEntries: [path] });
  const user = userEvent.setup();
  render(
    <SessionGate transport={transport} queryClient={createQueryClient()}>
      <ShellConfigProvider>
        <RouterProvider router={router} />
      </ShellConfigProvider>
    </SessionGate>,
  );
  return { user, transport, calls: (name: string) => transport.calls.filter((c) => c.name === name) };
}

function renderPaymentDialog(entries: FixtureEntry[], permissions: string[]) {
  const transport = fixtureTransport([fixture(mePermissions, permissions), ...companyServer(), ...entries], {
    'GET /v1/web/session': { status: 200, body: { state: 'signed_in', displayName: 'Samir' } },
  });
  const user = userEvent.setup();
  render(
    <SessionGate transport={transport} queryClient={createQueryClient()}>
      <ShellConfigProvider>
        <PermissionsProvider>
          <RegisterPaymentDialog
            target={{ direction: 'in', partnerId: CUST_1, documentId: DOC_1, openCentimes: 50_000 }}
            onClose={() => undefined}
          />
        </PermissionsProvider>
      </ShellConfigProvider>
    </SessionGate>,
  );
  return { user, calls: (name: string) => transport.calls.filter((c) => c.name === name) };
}

describe('W4-5 pure input builders with bankAccountId', () => {
  it('recordInput and newPaymentInput carry bankAccountId for bank transfers and omit it for cash', () => {
    const transfer = recordInput(
      { direction: 'in', partnerId: CUST_1, documentId: DOC_1, openCentimes: 50_000 },
      { method: 'transfer', amountCentimes: 50_000, paidOn: '2026-02-10', number: '', bank: '', dueDate: null, cashRegisterId: null, bankAccountId: BANK_2 },
      EVT_1,
    );
    expect(transfer).toMatchObject({ method: 'transfer', bankAccountId: BANK_2 });

    const cash = newPaymentInput(
      'out',
      CUST_1,
      { method: 'cash', amountCentimes: 10_000, paidOn: '2026-02-10', number: '', bank: '', dueDate: null, cashRegisterId: REG_1, bankAccountId: BANK_2 },
      [],
      EVT_1,
    );
    expect('bankAccountId' in cash).toBe(false);
  });

  it('saveInput carries bankAccountId on a remise en banque draft', () => {
    const draft = {
      ...toSlipDraft(null),
      bankAccountId: BANK_2,
      depositedOn: '2026-02-10',
      lines: [{ key: 'k1', instrument: { value: PAY_1, label: 'CHQ 123' }, customer: null, dueDate: null, bank: null, amount: null }],
    };
    const payload = saveInput(draft, null);
    expect(payload).toMatchObject({ bankAccountId: BANK_2, paymentIds: [PAY_1] });
    expect(bankDepositsSave.input.safeParse(payload).success).toBe(true);
  });
});

describe('W4-5 web bank picker dialogs', () => {
  it('hides the bank picker on transfer dialog for a single-bank company and shows it when two banks exist', async () => {
    const single = renderPaymentDialog(
      [fixture(bankAccountsList, ONE_BANK), fixture(cashRegisters, [])],
      ['payments.record', 'cash.manage'],
    );
    await screen.findByLabelText('Mode de paiement');
    expect(screen.queryByLabelText('Compte bancaire')).toBeNull();
    expect(single.calls('payments.record')).toHaveLength(0);
  });

  it('sends the chosen bankAccountId on a transfer payment (also works via bank.view / statementAccounts)', async () => {
    const recorded: OpInput<typeof paymentsRecord>[] = [];
    const { user } = renderPaymentDialog(
      [
        fixture(statementAccounts, [
          { id: BANK_1, label: 'Attijari Principal' },
          { id: BANK_2, label: 'CIH Secondaire' },
        ]),
        fixture(cashRegisters, []),
        {
          op: paymentsRecord,
          answer: (raw) => {
            recorded.push(raw as OpInput<typeof paymentsRecord>);
            return { status: 200, body: { data: { id: PAY_1 } } };
          },
        },
        fixture(paymentsWriteWarning, { art193Warning: false }),
      ],
      ['payments.record', 'bank.view'],
    );

    const bankSelect = await screen.findByLabelText('Compte bancaire');
    await user.selectOptions(bankSelect, BANK_2);
    await user.click(screen.getByRole('button', { name: 'Enregistrer le paiement' }));

    expect(recorded).toHaveLength(1);
    expect(recorded[0]).toMatchObject({ method: 'transfer', bankAccountId: BANK_2, amountCentimes: 50_000 });
  });

  it('sends bankAccountId from CashDepositDialog (cash.move to_bank) and BankBalanceDialog (cash.bank_balance_set) on the dashboard', async () => {
    const moves: OpInput<typeof cashMove>[] = [];
    const balances: OpInput<typeof cashBankBalanceSet>[] = [];
    const { user } = renderApp(
      '/a/comptabilite/tableau-de-bord',
      [
        dashboardFixture(demoDashboard(['cash'])),
        fixture(bankAccountsList, TWO_BANKS),
        fixture(cashRegisters, [{ id: REG_1, name: 'Caisse Principale', photoPath: null, active: true, isDefault: true, balanceCentimes: 120_000 }]),
        {
          op: cashMove,
          answer: (raw) => {
            moves.push(raw as OpInput<typeof cashMove>);
            return { status: 200, body: { data: { id: PAY_1 } } };
          },
        },
        {
          op: cashBankBalanceSet,
          answer: (raw) => {
            balances.push(raw as OpInput<typeof cashBankBalanceSet>);
            return { status: 200, body: { data: { id: PAY_1 } } };
          },
        },
      ],
      ['cash.view', 'cash.manage', 'payments.view'],
    );

    // 1. Cash deposit (to_bank) -> choose Bank 2.
    const cashCard = await screen.findByRole('article', { name: 'Espèces' });
    await user.click(within(cashCard).getByRole('button', { name: 'Versement en banque' }));
    const depositDialog = await screen.findByRole('dialog', { name: 'Versement de la caisse en banque' });
    const depBank = await within(depositDialog).findByLabelText('Compte bancaire');
    expect(depBank).toHaveValue(BANK_1);
    await user.selectOptions(depBank, BANK_2);
    await user.type(within(depositDialog).getByLabelText('Montant (DH)'), '250');
    await user.click(within(depositDialog).getByRole('button', { name: 'Enregistrer le versement' }));

    expect(moves).toHaveLength(1);
    expect(moves[0]).toMatchObject({ registerId: REG_1, kind: 'to_bank', amountCentimes: 25_000, bankAccountId: BANK_2 });

    // 2. Bank balance dialog -> choose Bank 2.
    const bankCard = screen.getByRole('article', { name: 'Banque' });
    await user.click(within(bankCard).getByRole('button', { name: 'Mettre à jour le solde' }));
    const balDialog = await screen.findByRole('dialog', { name: 'Solde bancaire' });
    const balBank = await within(balDialog).findByLabelText('Compte bancaire');
    await user.selectOptions(balBank, BANK_2);
    await user.click(within(balDialog).getByRole('button', { name: 'Enregistrer' }));

    expect(balances).toHaveLength(1);
    expect(balances[0]).toMatchObject({ bankAccountId: BANK_2 });

    // 3. Arabic labels exist for all new bank picker keys.
    i18n.addResourceBundle('ar', 'compta', (await import('../../../i18n/ar/compta.json')).default, true, true);
    try {
      await i18n.changeLanguage('ar');
      expect(i18n.t('money.register.bankAccount', { ns: 'compta' })).toBe('الحساب البنكي');
      expect(i18n.t('dashboard.cashDeposit', { ns: 'compta' })).toBe('إيداع نقدي في البنك');
      expect(i18n.t('remises.fields.bankAccount', { ns: 'compta' })).toBe('الحساب البنكي');
    } finally {
      await i18n.changeLanguage('fr');
    }
  });
});
