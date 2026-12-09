// 1485 web: « Endosser », « Protêt », « Solder l'impayé » on a received cheque / LCN. The buttons follow the paper's state
// (a deposited paper is never offered Endosser), the dialogs send the right op, the words exist in French and Arabic.
import { mePermissions, paymentsGet, paymentsProtest, paymentsSettleBounced, paymentsList, type OpOutput } from '@erp/contract';
import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { createMemoryRouter, RouterProvider } from 'react-router';
import { describe, expect, it } from 'vitest';
import { createQueryClient } from '../../../api/query';
import ar from '../../../i18n/ar/compta.json';
import fr from '../../../i18n/fr/compta.json';
import { fixture, fixtureTransport, type FixtureEntry } from '../../../api/transport';
import { SessionGate } from '../../../auth/SessionGate';
import { appRoutes } from '../../../router';
import { ShellConfigProvider, type ViewRenderers } from '../../../shell/context';
import { FormView } from '../../../views/form/FormView';
import { ListView } from '../../../views/list/ListView';
import { chatterServer } from '../../chatter-fixtures';
import { companyServer } from '../../fixtures';
import { salesServer } from '../../ventes/fixtures';
import { followUpActions, followUpText, type Payment } from '../clients';
import { comptaServer, paymentId } from '../fixtures';
import { boardColumns, INSTRUMENT_STATUS, BOARD_STATES } from '../portefeuille';
import { settlementCandidates } from '../follow-up';
import '../screens';

const VIEWS: ViewRenderers = {
  list: (p) => <ListView {...p} />,
  form: (p) => (p.action.form && p.recordId ? <FormView def={p.action.form} recordId={p.recordId} /> : null),
};
const PERMS = ['sales.view', 'partners.view', 'purchases.view', 'payments.view', 'payments.record', 'supplier_payments.view', 'supplier_payments.record'];

const base: Payment = {
  id: '30000000-0000-4000-8000-000000000001',
  number: 7,
  year: 2026,
  method: 'cheque',
  status: 'recorded',
  amountCentimes: 120_000,
  allocatedCentimes: 0,
  paidOn: '2026-09-10',
  dueDate: null,
  partnerId: '30000000-0000-4000-8000-0000000000aa',
  partnerName: 'Client 1',
  instrumentNumber: 'CHQ-77',
  direction: 'in',
  bankName: 'CIH',
  drawerName: 'Client 1',
  note: null,
  createdAt: '2026-09-10T08:00:00Z',
  allocations: [],
};
const noFollowUp = { endorsement: null, endorsedFrom: null, protest: null, settlement: null, settles: [] };
const ids = (r: Payment) => followUpActions(r.direction, r).map((a) => a.id);

describe('which follow-up buttons a received paper gets', () => {
  it('offers Endosser on a recorded cheque or LCN only', () => {
    expect(ids({ ...base })).toEqual(['endorse']);
    expect(ids({ ...base, method: 'lcn' })).toEqual(['endorse']);
    for (const status of ['deposited', 'cleared', 'cancelled'] as const) {
      expect(ids({ ...base, status })).toEqual([]);
    }
    // an endorsed paper can only be given back (never deposited, never endorsed again)
    expect(ids({ ...base, status: 'endorsed' })).toEqual(['returnEndorsement']);
  });

  it('never offers anything on money out, cash or transfer', () => {
    expect(ids({ ...base, direction: 'out' })).toEqual([]);
    expect(ids({ ...base, method: 'cash' })).toEqual([]);
    expect(ids({ ...base, method: 'transfer', status: 'cleared' })).toEqual([]);
  });

  it('offers Protêt and Solder on a bounced LCN, only Solder on a bounced cheque', () => {
    expect(ids({ ...base, method: 'lcn', status: 'bounced' })).toEqual(['protest', 'settle']);
    expect(ids({ ...base, method: 'cheque', status: 'bounced' })).toEqual(['settle']);
  });

  it('stops offering Protêt once protested, and everything once settled', () => {
    const protest = { id: 'p', protestOn: '2026-09-12', costCentimes: 5000, note: null };
    const settlement = { id: 's', settledByPaymentId: 'x', settledByYear: 2026, settledByNumber: 8, settledOn: '2026-09-12', amountCentimes: 120_000, note: null, effective: true };
    expect(ids({ ...base, method: 'lcn', status: 'bounced', followUp: { ...noFollowUp, protest } })).toEqual(['settle']);
    expect(ids({ ...base, method: 'lcn', status: 'bounced', followUp: { ...noFollowUp, settlement } })).toEqual([]);
    // the paying payment itself bounced: the paper can be settled again
    expect(ids({ ...base, method: 'cheque', status: 'bounced', followUp: { ...noFollowUp, settlement: { ...settlement, effective: false } } })).toEqual(['settle']);
  });

  it('needs both rights to endorse, payments.record to protest or settle', () => {
    const rec = followUpActions('in', { ...base })[0]!;
    expect(rec.needs).toEqual(['payments.record', 'supplier_payments.record']);
    expect(followUpActions('in', { ...base, status: 'bounced' }).map((a) => a.needs)).toEqual([['payments.record']]);
  });

  it('says in one line what followed the paper', () => {
    const endorsed: Payment = {
      ...base,
      status: 'endorsed',
      followUp: { ...noFollowUp, endorsement: { id: 'e', supplierId: 's', supplierName: 'Bois Atlas', endorsedOn: '2026-09-11', supplierPaymentId: 'sp', supplierPaymentYear: 2026, supplierPaymentNumber: 12, note: null } },
    };
    expect(followUpText('endorsement', endorsed)).toContain('Bois Atlas');
    expect(followUpText('endorsement', endorsed)).toContain('2026/0012');
    expect(followUpText('protest', endorsed)).toBeNull();
    expect(followUpText('endorsement', null)).toBeNull();
  });
});

describe('the portfolio and the payment lists know « endossé »', () => {
  it('has a pill and a board column, drawn only when it holds something', () => {
    expect(INSTRUMENT_STATUS.endorsed.labelKey).toBe('compta:portefeuille.status.endorsed');
    expect(BOARD_STATES).toContain('endorsed');
    const row = (status: 'recorded' | 'endorsed') => ({ status }) as never;
    expect(boardColumns([row('recorded')]).map((c) => c.state)).not.toContain('endorsed');
    expect(boardColumns([row('recorded'), row('endorsed')]).map((c) => c.state)).toContain('endorsed');
  });

  it('says it in French and in Arabic everywhere', () => {
    const NEW = [
      'paiements.status.endorsed', 'paiements.filters.endorsed', 'portefeuille.status.endorsed',
      'paiements.actions.endorse', 'paiements.actions.protest', 'paiements.actions.settleBounced',
      'paiements.fields.endorsedTo', 'paiements.fields.protest', 'paiements.fields.settledBy',
      'money.endorse.title', 'money.endorse.confirm', 'money.protest.title', 'money.protest.invalidCost',
      'money.settle.title', 'money.settle.none', 'money.returnEndorsement.title', 'money.returnEndorsement.confirm', 'paiements.actions.returnEndorsement', 'money.refusal.instrument_unavailable',
    ];
    const at = (bundle: unknown, key: string): unknown => key.split('.').reduce<unknown>((n, part) => (n as Record<string, unknown> | undefined)?.[part], bundle);
    for (const [lng, bundle] of [['fr', fr], ['ar', ar]] as const) {
      for (const key of NEW) {
        const text = at(bundle, key);
        expect(typeof text, `${lng} ${key}`).toBe('string');
        expect((text as string).length).toBeGreaterThan(1);
        // Western digits only in the new texts
        expect(text as string).not.toMatch(/[٠-٩۰-۹]/);
      }
    }
    for (const key of NEW.filter((x) => x.startsWith('money.endorse') || x.startsWith('money.protest') || x.startsWith('money.settle') || x.startsWith('money.returnEndorsement'))) {
      expect(at(ar, key) as string, key).toMatch(/[؀-ۿ]/);
    }
  });
});

describe('settlement candidates', () => {
  const row = (over: Partial<OpOutput<typeof paymentsList>['rows'][number]>) =>
    ({ id: 'x', status: 'recorded', partnerId: base.partnerId, paidOn: '2026-09-12', amountCentimes: 1, ...over }) as OpOutput<typeof paymentsList>['rows'][number];
  it('keeps the live payments of the same customer, received on or after the bounced paper, not the paper itself', () => {
    const rows = [row({ id: 'a' }), row({ id: 'b', status: 'bounced' }), row({ id: 'c', status: 'cancelled' }), row({ id: 'd', partnerId: 'other' }), row({ id: 'e', paidOn: '2026-09-01' }), row({ id: base.id }), row({ id: 'f', status: 'endorsed' })];
    expect(settlementCandidates(rows, base).map((r) => r.id)).toEqual(['a', 'f']);
  });
});

function renderPayment(id: string, entries: FixtureEntry[]) {
  const acc = comptaServer();
  const transport = fixtureTransport(
    [...entries, fixture(mePermissions, PERMS), ...companyServer(), ...acc.entries, ...salesServer().entries, ...chatterServer().entries],
    { 'GET /v1/web/session': { status: 200, body: { state: 'signed_in', displayName: 'Nadia' } } },
  );
  const router = createMemoryRouter(appRoutes(), { initialEntries: [`/a/comptabilite/paiements/${id}`] });
  render(
    <SessionGate transport={transport} queryClient={createQueryClient()}>
      <ShellConfigProvider views={VIEWS}>
        <RouterProvider router={router} />
      </ShellConfigProvider>
    </SessionGate>,
  );
  return { user: userEvent.setup(), calls: (name: string) => transport.calls.filter((c) => c.name === name) };
}

describe('on the payment screen', () => {
  it('offers Endosser next to the bounce button of a recorded cheque and opens its dialog', async () => {
    const { user } = renderPayment(paymentId(10), []);
    expect(await screen.findByRole('button', { name: 'Marquer comme rejeté' })).toBeInTheDocument();
    await user.click(await screen.findByRole('button', { name: 'Endosser' }));
    const dialog = within(await screen.findByRole('dialog', { name: 'Endosser à un fournisseur' }));
    expect(dialog.getByRole('button', { name: 'Endosser' })).toBeDisabled();   // no supplier chosen yet
  });

  it('records the protest of a bounced LCN with its day and cost', async () => {
    const lcn: Payment = { ...base, method: 'lcn', status: 'bounced', dueDate: '2026-10-30', followUp: noFollowUp };
    const { user, calls } = renderPayment(lcn.id, [
      fixture(paymentsGet, () => lcn),
      fixture(paymentsProtest, () => ({ id: '30000000-0000-4000-8000-0000000000bb' })),
    ]);
    await user.click(await screen.findByRole('button', { name: 'Protêt' }));
    const dialog = within(await screen.findByRole('dialog', { name: 'Protêt' }));
    const confirm = dialog.getByRole('button', { name: 'Enregistrer le protêt' });
    await user.click(confirm);
    expect(await dialog.findByRole('alert')).toHaveTextContent('Saisissez les frais');   // the cost is required (0 allowed)
    expect(calls(paymentsProtest.name)).toHaveLength(0);
    await user.type(dialog.getByLabelText('Frais de protêt (DH)'), '75,00');
    await user.click(confirm);
    await waitFor(() => expect(calls(paymentsProtest.name)).toHaveLength(1));
    expect(calls(paymentsProtest.name)[0]?.input).toMatchObject({ paymentId: lcn.id, costCentimes: 7500 });
  });

  it('shows a settled paper with its link and no more buttons', async () => {
    const settled: Payment = {
      ...base,
      status: 'bounced',
      followUp: { ...noFollowUp, settlement: { id: '30000000-0000-4000-8000-0000000000dd', settledByPaymentId: '30000000-0000-4000-8000-0000000000cc', settledByYear: 2026, settledByNumber: 9, settledOn: '2026-09-12', amountCentimes: 120_000, note: null, effective: true } },
    };
    const { calls } = renderPayment(settled.id, [fixture(paymentsGet, () => settled), fixture(paymentsSettleBounced, () => ({ id: 'x' }))]);
    expect(await screen.findByText('Impayé soldé par')).toBeInTheDocument();
    expect((await screen.findAllByText(/2026\/0009/)).length).toBeGreaterThan(0);
    expect(screen.queryByRole('button', { name: "Solder l'impayé" })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Endosser' })).toBeNull();
    expect(calls(paymentsSettleBounced.name)).toHaveLength(0);
  });
});
