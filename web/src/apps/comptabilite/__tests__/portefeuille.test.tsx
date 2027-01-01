// GW4 (wholesale): Portefeuille (M-C-80), Remises en banque (M-C-81), Relevé client (M-C-82), Factures hors délai
// (M-C-83). Pure rules (op input of the filters, board columns, slip save input, refusals of "Valider", bands,
// thresholds) and the screens over the invented portfolio server: nothing is summed in the web.
import { bankDepositsDone, bankDepositsSave, billsLateList, companySetLateBillDays, customersStatement, instrumentsList, mePermissions } from '@erp/contract';
import { DEFAULT_PRINT_PROFILE, instrumentBooksGet, instrumentBooksList, issuedBankLineCandidates, issuedGet, issuedLinkBankLine, issuedList, issuedSave, issuedUnlinkBankLine } from '@erp/contract';
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { createMemoryRouter, RouterProvider } from 'react-router';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { webcrypto } from 'node:crypto';
import { ApiFailure } from '../../../api/errors';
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
import { lateBands, parseThresholds } from '../hors-delai';
import { boardColumns, portfolioInput, type Instrument } from '../portefeuille';
import { instrumentId, portfolioServer, slipId } from '../portfolio.fixtures';
import { lineWords, linePath, paymentText, yearStart } from '../releve';
import { doneRefusal, saveInput, toSlipDraft, type SlipDraft } from '../remises';
// Load the real accounting screens before timing user interactions with the portfolio.
import '../screens';

const VIEWS: ViewRenderers = {
  list: (p) => <ListView {...p} />,
  kanban: (p) => <KanbanView {...p} />,
  form: (p) => (p.action.form && p.recordId ? <FormView def={p.action.form} recordId={p.recordId} /> : null),
};

const ACCOUNTANT = ['sales.view', 'partners.view', 'payments.view', 'payments.record', 'supplier_payments.view'];

const chequeBook = {
  id: '10000000-0000-4000-8000-000000000001', bankAccountId: '10000000-0000-4000-8000-000000000002',
  kind: 'cheque' as const, series: 'Essai', firstNumber: '0000001', lastNumber: '0000003',
  receivedOn: '2025-01-01', status: 'active' as const, note: null,
};

function renderAt(path: string, opts: { permissions?: string[]; first?: FixtureEntry[]; arabicConfirmed?: boolean; routes?: RouteFixtures; holdOp?: { name: string; wait: Promise<void> } } = {}) {
  const pf = portfolioServer();
  const baseTransport = fixtureTransport(
    [...(opts.first ?? []), fixture(mePermissions, opts.permissions ?? ACCOUNTANT), ...companyServer(), ...pf.entries, ...salesServer().entries, ...chatterServer().entries],
    {
      'GET /v1/web/session': { status: 200, body: { state: 'signed_in', displayName: 'Samir' } },
      'POST /v1/instrument-print/issue-place': { status: 200, body: { city: 'Rabat', arabicWordsConfirmed: opts.arabicConfirmed ?? false } },
      ...opts.routes,
    },
  );
  const transport = opts.holdOp
    ? {
        ...baseTransport,
        async post(p: string, b: unknown, h?: Record<string, string>, s?: AbortSignal) {
          const ans = await baseTransport.post(p, b, h, s);
          if (p === `/v1/op/${opts.holdOp!.name}`) await opts.holdOp!.wait;
          return ans;
        },
      }
    : baseTransport;
  const router = createMemoryRouter(appRoutes(), { initialEntries: [path] });
  const { unmount } = render(
    <SessionGate transport={transport} queryClient={createQueryClient()}>
      <ShellConfigProvider views={VIEWS}>
        <RouterProvider router={router} />
      </ShellConfigProvider>
    </SessionGate>,
  );
  return { router, pf, unmount, user: userEvent.setup(), calls: (name: string) => baseTransport.calls.filter((c) => c.name === name) };
}

describe('the cheque issue date', () => {
  it('refuses tomorrow before a save, shows both translations and attaches a server refusal to the field', async () => {
    const { user, calls } = renderAt('/a/comptabilite/portefeuille', { permissions: [...ACCOUNTANT, 'cheques.prepare'], first: [
      fixture(instrumentBooksList, [chequeBook]), { op: issuedSave, answer: () => ({ status: 400, body: { code: 'cheque_future_date' } }) },
    ] });
    await user.click(await screen.findByRole('button', { name: 'Nouveau' }));
    const form = within(await screen.findByRole('dialog', {name: 'Nouveau chèque'}));
    await form.findByRole('option', {name: /0000001/});
    expect(form.queryByRole('option', { name: 'Arabe' })).toBeNull();
    expect(form.getByText('Arabe : bientôt')).toBeVisible();
    fireEvent.change(form.getByLabelText('Bénéficiaire'), {target:{value:'Essai'}});
    fireEvent.change(form.getByLabelText('Montant (DH)'), {target:{value:'1,25'}});
    fireEvent.change(form.getByLabelText('Lieu d’émission'), {target:{value:'Rabat'}});
    const date = form.getByLabelText('Date d’émission');
    fireEvent.change(date, { target: { value: '31/12/2099' } });
    expect(date).toHaveAccessibleDescription('Un chèque est payable à vue : sa date ne peut pas être dans le futur. Pour payer plus tard, choisissez une LCN avec une échéance.');
    expect(form.getByRole('button', {name:'Enregistrer'})).toBeDisabled();
    expect(calls(issuedSave.name)).toHaveLength(0);
    i18n.addResourceBundle('ar', 'compta', (await import('../../../i18n/ar/compta.json')).default, true, true);
    try {
      await i18n.changeLanguage('ar');
      await waitFor(()=>expect(date).toHaveAccessibleDescription('الشيك مستحق الأداء عند الاطلاع: لا يمكن أن يكون تاريخه في المستقبل. للأداء لاحقاً، اختر كمبيالة (LCN) بتاريخ استحقاق.'));
      expect(form.queryByRole('option', { name: 'العربية' })).toBeNull();
      expect(form.getByText('العربية قريباً')).toBeVisible();
    } finally { await i18n.changeLanguage('fr'); }
    fireEvent.change(date, { target: { value: '02/01/2025' } });
    await user.click(form.getByRole('button', {name:'Enregistrer'}));
    await waitFor(()=>expect(calls(issuedSave.name)).toHaveLength(1));
    expect(calls(issuedSave.name)[0]?.input).toMatchObject({issueDate:'2025-01-02',amountCentimes:125,wordsLang:'fr'});
    await waitFor(()=>expect(date).toHaveAccessibleDescription('Un chèque est payable à vue : sa date ne peut pas être dans le futur. Pour payer plus tard, choisissez une LCN avec une échéance.'));
  });
});

it('offers Arabic amount words after the server reports global sign-off', async () => {
  const { user } = renderAt('/a/comptabilite/portefeuille', {
    permissions: [...ACCOUNTANT, 'cheques.prepare'], first: [fixture(instrumentBooksList, [])], arabicConfirmed: true,
  });
  await user.click(await screen.findByRole('button', { name: 'Nouveau' }));
  const form = within(await screen.findByRole('dialog', { name: 'Nouveau chèque' }));
  const arabic = await form.findByRole('option', { name: 'Arabe' });
  await user.selectOptions(form.getByLabelText('Langue du chèque'), arabic);
  expect(arabic).toHaveProperty('selected', true);
  expect(form.queryByText('Arabe : bientôt')).toBeNull();
});

it('keeps the generic-cheque warning after scale confirmation and clears it after the real-leaf check', async () => {
  const profile = {
    id: chequeBook.id, layoutId: chequeBook.id, version: 1, bankCode: '007', bankFamily: 'Attijariwafa',
    layout: { kind: 'cheque', fields: {}, protectedZones: {} }, settings: DEFAULT_PRINT_PROFILE, generic: true, scaleOk: true,
  };
  const { user } = renderAt('/a/comptabilite/portefeuille', {
    permissions: [...ACCOUNTANT, 'cheques.prepare', 'cheques.issue'], first: [fixture(instrumentBooksList, [chequeBook])],
    routes: { 'POST /v1/instrument-print/profile': [false, true].map(calibrated => ({ status: 200, body: { ...profile, calibrated } })) },
  });
  await user.click(await screen.findByRole('button', { name: 'Nouveau' }));
  const form = within(await screen.findByRole('dialog', { name: 'Nouveau chèque' }));
  await user.click(await form.findByText('Régler une imprimante'));
  await user.type(form.getByLabelText('Nom de l’imprimante'), 'Bureau');
  const load = form.getByRole('button', { name: 'Ouvrir le réglage' });
  await user.click(load);
  const warning = 'Modèle générique, vérifiez sur un vrai chèque';
  expect(await form.findByText(warning)).toBeVisible();
  await user.click(load);
  expect(await form.findByText('Imprimante calibrée pour ce carnet.')).toBeVisible();
  expect(form.queryByText(warning)).toBeNull();
});

it('offers only a reasoned retirement after a missing live PDF, in French and Arabic', async () => {
  const id='10000000-0000-4000-8000-000000000011', job='10000000-0000-4000-8000-000000000012';
  const leaf='10000000-0000-4000-8000-000000000013';
  const row={id,kind:'cheque' as const,bookId:chequeBook.id,leafId:leaf,leafNumber:'0000001',
    bankAccountId:chequeBook.bankAccountId,supplierId:null,expenseId:null,payeeName:'Essai papier',
    amountCentimes:10000,wordsLang:'fr' as const,place:'Rabat',issueDate:'2025-01-01',dueDate:null,state:'prepared' as const,
    handwritten:false,outcome:null,outcomeOn:null};
  const {user}=renderAt('/a/comptabilite/portefeuille',{permissions:[...ACCOUNTANT,'cheques.prepare','cheques.issue'],
    first:[fixture(instrumentBooksList,[chequeBook]),fixture(issuedList,[row]),fixture(instrumentBooksGet,{...chequeBook,createdBy:id,
      createdAt:'2025-01-01T10:00:00Z',leaves:[{id:leaf,number:'0000001',state:'printing',issuedInstrumentId:id,spoiledReason:null,spoiledBy:null,spoiledAt:null,photoFileId:null}]})],
    routes:{'POST /v1/instrument-print/history':{status:200,body:[
      {jobId:job,number:'0000001',state:'printing',answer:null,reason:null,photoFileId:null,reprintReason:null,current:true}]}}});
  await user.click(await screen.findByRole('button',{name:'Nouveau'}));
  const form=within(await screen.findByRole('dialog',{name:'Nouveau chèque'}));
  await user.click(await form.findByText('Imprimer ou suivre un papier enregistré'));
  expect(await form.findByText(/Le PDF n’a pas été reçu/)).toBeVisible();
  expect(form.queryByRole('button',{name:'Bien imprimé'})).toBeNull();
  expect(form.getByRole('button',{name:'Retirer cette formule du carnet'})).toBeDisabled();
  fireEvent.change(form.getByLabelText('Motif'),{target:{value:'Feuille restée dans le bac'}});
  expect(form.getByRole('button',{name:'Retirer cette formule du carnet'})).toBeEnabled();
  i18n.addResourceBundle('ar','compta',(await import('../../../i18n/ar/compta.json')).default,true,true);
  try {
    await i18n.changeLanguage('ar');
    expect(await form.findByText(/لم تصل نسخة PDF/)).toBeVisible();
    expect(form.queryByRole('button',{name:'تمت الطباعة بنجاح'})).toBeNull();
  } finally { await i18n.changeLanguage('fr'); }
});

it('shows the recovery block on an old live print and offers no print or handover', async () => {
  const id = '10000000-0000-4000-8000-000000000031';
  const leaf = '10000000-0000-4000-8000-000000000032';
  const jobId = '10000000-0000-4000-8000-000000000033';
  const number = '0000001';
  const paper = {
    id, kind: 'cheque' as const, bookId: chequeBook.id, leafId: leaf, leafNumber: number,
    bankAccountId: chequeBook.bankAccountId, supplierId: null, expenseId: null, payeeName: 'Essai',
    amountCentimes: 10000, wordsLang: 'fr' as const, place: 'Rabat', issueDate: '2025-01-01',
    dueDate: null, state: 'prepared' as const, handwritten: false, outcome: null, outcomeOn: null,
  };
  const { user } = renderAt('/a/comptabilite/portefeuille', {
    permissions: [...ACCOUNTANT, 'cheques.prepare', 'cheques.issue'],
    first: [fixture(instrumentBooksList,[chequeBook]), fixture(issuedList,[paper]),
      fixture(instrumentBooksGet, { ...chequeBook, createdBy: id, createdAt: '2025-01-01T10:00:00Z',
        leaves: [{ id: leaf, number, state: 'recovery_blocked', issuedInstrumentId: id,
          spoiledReason: null, spoiledBy: null, spoiledAt: null, photoFileId: null }] })],
    routes: { 'POST /v1/instrument-print/history': { status: 200, body: [{ jobId, number, state: 'recovery_blocked',
      answer: null, reason: null, photoFileId: null, reprintReason: null, current: true }] } },
  });
  await user.click(await screen.findByRole('button', { name: 'Nouveau' }));
  const form = within(await screen.findByRole('dialog', { name: 'Nouveau chèque' }));
  await user.click(await form.findByText('Imprimer ou suivre un papier enregistré'));
  expect(await form.findByText('Ce numéro est bloqué après la restauration.')).toBeVisible();
  expect(form.queryByRole('checkbox', { name: /J’ai vérifié le numéro/ })).toBeNull();
  expect(form.queryByRole('button', { name: 'Bien imprimé' })).toBeNull();
  expect(form.queryByRole('button', { name: 'Imprimer en taille réelle (100 %)' })).toBeNull();
});

it('recovers a print receipt when the register reopens and keeps it within the original sign-in', async ({ onTestFinished }) => {
  onTestFinished(() => { vi.unstubAllGlobals(); });
  vi.stubGlobal('crypto', webcrypto);
  vi.stubGlobal('URL', class extends URL {
    static override createObjectURL() { return 'blob:cheque-test'; }
    static override revokeObjectURL() {}
  });
  const id = crypto.randomUUID(), leaf = crypto.randomUUID(), jobId = crypto.randomUUID(), number = '0000001';
  const paper = { id, bookId:chequeBook.id, leafId:leaf, leafNumber:number, bankAccountId:chequeBook.bankAccountId,
    kind:'cheque' as const, supplierId:null, expenseId:null, payeeName:'Essai', amountCentimes:10000, wordsLang:'fr' as const,
    place:'Rabat', issueDate:'2025-01-01', dueDate:null, state:'prepared' as const, handwritten:false, outcome:null, outcomeOn:null };
  let delivered = false;
  const mount = () => renderAt('/a/comptabilite/portefeuille', { permissions:[...ACCOUNTANT,'cheques.prepare','cheques.issue'],
    first:[fixture(instrumentBooksList,[chequeBook]), fixture(issuedList,[paper]), fixture(instrumentBooksGet,{...chequeBook,
      createdBy:id, createdAt:'2025-01-01T10:00:00Z', leaves:[{id:leaf,number,state:'reserved',issuedInstrumentId:id,
        spoiledReason:null,spoiledBy:null,spoiledAt:null,photoFileId:null}]})],
    routes:{
      'POST /v1/instrument-print/profile': {status:200,body:{id,layoutId:id,version:1,bankCode:'007',bankFamily:'Attijariwafa',
        layout:{kind:'cheque',fields:{},protectedZones:{}},settings:DEFAULT_PRINT_PROFILE,generic:true,scaleOk:true,calibrated:true}},
      'POST /v1/instrument-print/live': () => {
        delivered = true;
        const bytes = Uint8Array.of(97,98,99);
        return {status:200,body:Object.assign(new Blob([bytes]),{arrayBuffer:async () => bytes.buffer})};
      },
      'POST /v1/instrument-print/history': () => ({status:200,body:delivered ? [{jobId,number,state:'printing',
        answer:null,reason:null,photoFileId:null,reprintReason:null,current:true}] : []}),
      'POST /v1/instrument-print/answer': {status:503,body:{code:'unavailable'}},
    }});
  async function openRegister(user: ReturnType<typeof userEvent.setup>) {
    await user.click(await screen.findByRole('button',{name:'Nouveau'}));
    const form = within(await screen.findByRole('dialog',{name:'Nouveau chèque'}));
    await user.click(await form.findByText('Imprimer ou suivre un papier enregistré'));
    return form;
  }
  const first = mount();
  const form = await openRegister(first.user);
  await first.user.click(form.getByText('Régler une imprimante'));
  await first.user.type(form.getByLabelText('Nom de l’imprimante'),'Bureau');
  await first.user.click(form.getByRole('button',{name:'Ouvrir le réglage'}));
  await form.findByText('Imprimante calibrée pour ce carnet.');
  await first.user.click(form.getByRole('checkbox',{name:/J’ai vérifié le numéro/}));
  await first.user.click(form.getByRole('button',{name:'Imprimer en taille réelle (100 %)'}));
  await form.findByRole('button',{name:'Bien imprimé'});
  await first.user.click(form.getByRole('button',{name:'Annuler'}));
  const reopened = await openRegister(first.user);
  await first.user.click(await reopened.findByRole('button',{name:'Bien imprimé'}));
  expect(first.calls('POST /v1/instrument-print/answer').map(c => c.input)).toEqual([{
    jobId, answer:'ok', receivedHash:'ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad',
  }]);
  first.unmount();
  const fresh = await openRegister(mount().user);
  expect(await fresh.findByText(/Le PDF n’a pas été reçu/)).toBeVisible();
  expect(fresh.queryByRole('button',{name:'Bien imprimé'})).toBeNull();
});

it('W4-7a: links and unlinks a handed-over cheque to its bank debit line in LiveChequePrint (FR + AR)', async () => {
  const id = '10000000-0000-4000-8000-000000000041';
  const leaf = '10000000-0000-4000-8000-000000000042';
  const lineId = '10000000-0000-4000-8000-000000000043';
  const stmtId = '10000000-0000-4000-8000-000000000044';
  const linkId = '10000000-0000-4000-8000-000000000045';
  let linked = false;
  let bounced = true; // the first answer to « Annuler le rapprochement »: the cheque came back unpaid meanwhile
  const basePaper = {
    id, kind: 'cheque' as const, bookId: chequeBook.id, leafId: leaf, leafNumber: '0000001',
    bankAccountId: chequeBook.bankAccountId, supplierId: null, expenseId: null, payeeName: 'Fournisseur Test',
    amountCentimes: 120000, wordsLang: 'fr' as const, place: 'Casablanca', issueDate: '2026-10-01', dueDate: null,
    state: 'given' as const, handwritten: false,
  };
  const { user, calls } = renderAt('/a/comptabilite/portefeuille', {
    permissions: [...ACCOUNTANT, 'cheques.prepare', 'cheques.issue', 'bank.view', 'bank.reconcile', 'cash.manage'],
    first: [
      fixture(instrumentBooksList, [chequeBook]),
      fixture(issuedList, () => [{
        ...basePaper,
        outcome: linked ? 'cashed' as const : null,
        outcomeOn: linked ? '2026-11-20' : null,
        bankLineId: linked ? lineId : null,
        bankDebitDate: linked ? '2026-11-20' : null,
      }]),
      fixture(issuedGet, () => ({
        ...basePaper,
        outcome: linked ? 'cashed' as const : null,
        outcomeOn: linked ? '2026-11-20' : null,
        bankLineId: linked ? lineId : null,
        bankDebitDate: linked ? '2026-11-20' : null,
        cause: null, drawerName: null, drawerAddress: null, wordsText: null, paymentId: null,
        givenTo: 'Coursier', rejectReason: null, noticeReceivedOn: null,
        bankLink: linked ? {
          linkId, lineId, statementId: stmtId, bankAccountId: chequeBook.bankAccountId,
          effectiveDebitDate: '2026-11-20', bankMatchId: null, ledgerEntryId: null, clearedOnLink: true,
        } : null,
        preparedBy: id, preparedAt: '2026-10-01T10:00:00Z', cancelledBy: null, cancelledAt: null, cancelReason: null,
        allocations: [],
      })),
      fixture(instrumentBooksGet, {
        ...chequeBook, createdBy: id, createdAt: '2026-10-01T10:00:00Z',
        leaves: [{ id: leaf, number: '0000001', state: 'used', issuedInstrumentId: id, spoiledReason: null, spoiledBy: null, spoiledAt: null, photoFileId: null }],
      }),
      fixture(issuedBankLineCandidates, () => (linked ? [] : [{
        lineId, statementId: stmtId, date: '2026-11-20', label: 'DEBIT CHQ 0000001', amount: '-120000', referenceHit: true, daysApart: 5,
      }])),
      fixture(issuedLinkBankLine, () => { linked = true; return { id: linkId }; }),
      { op: issuedUnlinkBankLine, answer: () => {
        if (bounced) return { status: 409, body: { code: 'instrument_bounced' } };
        linked = false;
        return { status: 200, body: { data: { id: linkId } } };
      } },
    ],
    routes: { 'POST /v1/instrument-print/history': { status: 200, body: [] } },
  });
  await user.click(await screen.findByRole('button', { name: 'Nouveau' }));
  const form = within(await screen.findByRole('dialog', { name: 'Nouveau chèque' }));
  await user.click(await form.findByText('Imprimer ou suivre un papier enregistré'));
  const sel = await form.findByLabelText('Ligne de débit bancaire correspondante');
  expect(within(sel).getByRole('option', { name: /DEBIT CHQ 0000001/ })).toHaveTextContent('20/11/2026 ·');
  await user.selectOptions(sel, lineId);
  await user.click(form.getByRole('button', { name: 'Lier au relevé bancaire' }));
  await waitFor(() => expect(calls('issued.link_bank_line')).toHaveLength(1));
  expect(await form.findByText(/Débité sur le relevé le/)).toHaveTextContent('20/11/2026');

  // Switch to AR and verify Arabic labels + unlink button.
  i18n.addResourceBundle('ar', 'compta', (await import('../../../i18n/ar/compta.json')).default, true, true);
  try {
    await i18n.changeLanguage('ar');
    expect(await form.findByText(/تم الخصم في كشف الحساب بتاريخ/)).toBeVisible();
    await user.click(form.getByRole('button', { name: 'إلغاء المطابقة البنكية' }));
    fireEvent.change(form.getByLabelText('سبب إلغاء المطابقة البنكية'), { target: { value: 'خطأ في السطر' } });
    await user.click(form.getByRole('button', { name: 'تأكيد الإلغاء' }));
    expect(await form.findByText(/رجعت هذه الورقة دون أداء بعد ذلك/)).toHaveAttribute('role', 'alert');
    await i18n.changeLanguage('fr');
    expect(form.getByText(/Ce papier est revenu impayé depuis : le rapprochement reste\./)).toBeVisible();
    bounced = false;
    await user.click(form.getByRole('button', { name: 'Confirmer l’annulation' }));
    await waitFor(() => expect(calls('issued.unlink_bank_line')).toHaveLength(2));
    await waitFor(() => expect(form.queryByText(/Débité sur le relevé le/)).toBeNull());
  } finally {
    await i18n.changeLanguage('fr');
  }
});

describe('portfolio rules', () => {
  it('the filters give one due value and the direction; Fournisseurs only with supplier_payments.view', () => {
    const all = new Set(['payments.view', 'supplier_payments.view']);
    expect(portfolioInput([], all)).toEqual({ direction: 'in' });
    expect(portfolioInput(['late'], all)).toEqual({ direction: 'in', due: 'late' });
    expect(portfolioInput(['week', 'suppliers'], all)).toEqual({ direction: 'out', due: 'week' });
    expect(portfolioInput(['suppliers'], new Set(['payments.view']))).toEqual({ direction: 'in' });
  });

  it('the board has one column per state in the life of a cheque; an empty cancelled column is not drawn', () => {
    const row = (paymentId: string, status: Instrument['status']) => ({ paymentId, status }) as Instrument;
    const cols = boardColumns([row('a', 'deposited'), row('b', 'recorded'), row('c', 'recorded')]);
    expect(cols.map((c) => c.state)).toEqual(['recorded', 'deposited', 'cleared', 'bounced']);
    expect(cols[0]!.rows.map((r) => r.paymentId)).toEqual(['b', 'c']);
    expect(boardColumns([row('x', 'cancelled')]).map((c) => c.state)).toContain('cancelled');
  });

  it('a new slip sends only what was typed (the server fills the bank); an existing one sends every key; cheques once', () => {
    const d: SlipDraft = {
      bankName: ' ',
      bankAccount: '',
      depositedOn: null,
      note: '',
      lines: [
        { key: '1', instrument: { value: 'p1', label: 'x' }, customer: null, dueDate: null, bank: null, amount: null },
        { key: '2', instrument: { value: 'p1', label: 'x' }, customer: null, dueDate: null, bank: null, amount: null },
        { key: '3', instrument: null, customer: null, dueDate: null, bank: null, amount: null },
      ],
    };
    expect(saveInput(d, null)).toEqual({ paymentIds: ['p1'] });
    const rec = { id: 's1' } as Parameters<typeof saveInput>[1];
    expect(saveInput({ ...d, bankName: 'CIH Bank', depositedOn: '2026-11-18' }, rec)).toEqual({ id: 's1', bankName: 'CIH Bank', bankAccount: null, depositedOn: '2026-11-18', note: null, paymentIds: ['p1'] });
    expect(toSlipDraft(null)).toEqual({ bankName: '', bankAccount: '', depositedOn: null, note: '', lines: [] });
  });

  it('"Valider" refusals: slip codes said plainly; the event id is renewed only when nothing was written', () => {
    expect(doneRefusal(new ApiFailure(409, 'instrument_unavailable'))).toEqual({ key: 'compta:remises.errors.instrument_unavailable', renew: true });
    expect(doneRefusal(new ApiFailure(400, 'empty_document')).renew).toBe(true);
    expect(doneRefusal(new ApiFailure(409, 'already_decided'))).toEqual({ key: 'compta:remises.errors.already_decided', renew: false });
    // a deposit day in a closed month or year: nothing written, another day is needed
    expect(doneRefusal(new ApiFailure(409, 'period_locked'))).toEqual({ key: 'compta:money.refusal.period_locked', renew: true });
    expect(doneRefusal(new ApiFailure(409, 'year_closed'))).toEqual({ key: 'compta:money.refusal.year_closed', renew: true });
    expect(doneRefusal(new ApiFailure(0, 'network'))).toEqual({ key: 'compta:money.refusal.network', renew: false });
    expect(doneRefusal(new ApiFailure(401, 'pin_required'))).toEqual({ key: 'compta:money.refusal.pin', renew: false });
    expect(doneRefusal(new ApiFailure(400, 'invalid_event'))).toEqual({ key: 'compta:money.refusal.invalid_event', renew: false });
    expect(doneRefusal(new Error('x')).renew).toBe(false);
  });

  it('late bills: the longer band first; thresholds are whole days, first < second, 1..3650', () => {
    const r = (billId: string, band: 'over_first' | 'over_second') => ({ billId, band }) as never;
    const bands = lateBands({ asOf: '2026-11-18', firstDays: 60, secondDays: 120, rows: [r('a', 'over_first'), r('b', 'over_second')] });
    expect(bands.map((b) => b.title)).toEqual(['Plus de 120 jours', 'De 61 à 120 jours']);
    expect(parseThresholds('60', '120')).toEqual({ firstDays: 60, secondDays: 120 });
    expect(parseThresholds('120', '60')).toBeNull();
    expect(parseThresholds('0', '60')).toBeNull();
    expect(parseThresholds('30', '4000')).toBeNull();
    expect(parseThresholds('3,5', '60')).toBeNull();
  });

  it('statement lines open their document; a payment says its method and number', () => {
    const base = { date: '2026-11-02', documentId: 'd1', number: null, method: null, instrumentNumber: null, paymentStatus: null, dueDate: null, debitCentimes: 0, creditCentimes: 0, balanceCentimes: 0 };
    expect(linePath({ ...base, kind: 'invoice' })).toBe('/a/comptabilite/factures/d1');
    expect(linePath({ ...base, kind: 'credit_note' })).toBe('/a/comptabilite/avoirs/d1');
    expect(linePath({ ...base, kind: 'payment_bounced' })).toBe('/a/comptabilite/paiements/d1');
    expect(linePath({ ...base, kind: 'opening' })).toBeNull();
    expect(paymentText({ ...base, kind: 'payment', method: 'cheque', instrumentNumber: '5512' })).toBe('Chèque 5512');
    expect(yearStart('2026-11-18')).toBe('2026-01-01');
  });

  it('a RAS line (#95) names its certificate or says it is still to receive, and opens its payment', async () => {
    const base = { date: '2026-11-02', documentId: 'p1', method: null, instrumentNumber: null, paymentStatus: null, dueDate: null, debitCentimes: 0, creditCentimes: 1_500_000, balanceCentimes: 0 };
    const kindLabel = (kind: string) => kind;
    expect(lineWords({ ...base, kind: 'ras', number: 'RAS-2026-01' }, kindLabel)).toBe('Retenue à la source (certificat RAS-2026-01)');
    expect(lineWords({ ...base, kind: 'ras', number: null }, kindLabel)).toBe('Retenue à la source (certificat à recevoir)');
    expect(lineWords({ ...base, kind: 'ras_reversed', number: null }, kindLabel)).toBe('Retenue à la source annulée (certificat à recevoir)');
    expect(lineWords({ ...base, kind: 'invoice', number: 'FA-2026-0001' }, kindLabel)).toBe('invoice FA-2026-0001');
    // 1571: a facture d'acompte is named so on the statement (customers.statement isDeposit)
    expect(lineWords({ ...base, kind: 'invoice', number: 'FA-2026-0003', isDeposit: true }, kindLabel)).toBe("Facture d'acompte FA-2026-0003");
    expect(linePath({ ...base, kind: 'ras', number: null })).toBe('/a/comptabilite/paiements/p1');
    i18n.addResourceBundle('ar', 'compta', (await import('../../../i18n/ar/compta.json')).default, true, true);
    await i18n.changeLanguage('ar');
    try {
      expect(lineWords({ ...base, kind: 'ras', number: 'RAS-2026-01' }, kindLabel)).toBe('الحجز في المنبع (الشهادة RAS-2026-01)');
      expect(lineWords({ ...base, kind: 'ras', number: null }, kindLabel)).toBe('الحجز في المنبع (الشهادة في انتظار التوصل بها)');
      expect(lineWords({ ...base, kind: 'invoice', number: 'FA-2026-0003', isDeposit: true }, kindLabel)).toBe('فاتورة تسبيق FA-2026-0003');
    } finally {
      await i18n.changeLanguage('fr');
    }
  });
});

describe('M-C-80 Portefeuille', () => {
  it.each([
    ['', '5512', 'paiements', 1],
    ['?f=suppliers', '0042', 'paiements-fournisseurs', 7],
  ] as const)('opens the underlying payment from a list row %s', async (query, number, path, n) => {
    const { router, user } = renderAt('/a/comptabilite/portefeuille' + query);
    await user.click(await screen.findByRole('cell', { name: number }));
    expect(router.state.location.pathname).toBe(`/a/comptabilite/${path}/${instrumentId(n)}`);
  });

  it('uses the selected chequebook for follow-up, resets confirmation and prevents new issues from finished books', async () => {
    const bookB = { ...chequeBook, id: instrumentId(21), series: 'B', firstNumber: '0000004', lastNumber: '0000006' };
    const spent = { ...chequeBook, id: instrumentId(22), status: 'finished' as const, series: 'C' };
    const papers = [chequeBook, bookB, spent].map((book, i) => ({
      id: instrumentId(31 + i), kind: book.kind, bookId: book.id, bankAccountId: book.bankAccountId,
      leafId: instrumentId(41 + i), leafNumber: book.firstNumber, supplierId: null, expenseId: null,
      payeeName: 'Essai ' + book.series, amountCentimes: 10000, wordsLang: 'fr' as const,
      place: 'Rabat', issueDate: '2025-01-03', dueDate: null, state: 'prepared' as const,
      handwritten: false, outcome: null, outcomeOn: null,
    }));
    const { user, calls } = renderAt('/a/comptabilite/portefeuille', {
      permissions: [...ACCOUNTANT, 'cheques.prepare', 'cheques.issue'],
      first: [
        fixture(instrumentBooksList, [spent, chequeBook, bookB]),
        fixture(issuedList, papers),
        fixture(instrumentBooksGet, input => ({
          ...[chequeBook, bookB, spent].find(b => b.id === input.id)!,
          createdBy: instrumentId(2), createdAt: '2025-01-01T10:00:00Z', leaves: [],
        })),
      ],
      routes: { 'POST /v1/instrument-print/history': { status: 200, body: [] } },
    });
    await user.click(await screen.findByRole('button', { name: 'Nouveau' }));
    const form = within(await screen.findByRole('dialog'));
    const select = await form.findByLabelText('Chéquier');
    expect(select).toHaveValue(chequeBook.id);
    const follow = () => user.click(form.getByText('Imprimer ou suivre un papier enregistré'));
    await follow();
    await user.click(await form.findByLabelText(/vérifié le numéro.*0000001/));
    await user.selectOptions(select, bookB.id);
    await follow();
    expect(await form.findByLabelText(/vérifié le numéro.*0000004/)).not.toBeChecked();
    expect(form.getByRole('button', { name: 'Déclarer la remise manuscrite' })).toBeDisabled();
    expect(form.getByLabelText('Papier enregistré')).toHaveTextContent('0000004 · Essai B · 03/01/2025');
    expect(form.getByLabelText('Papier enregistré')).not.toHaveTextContent('0000001');
    fireEvent.change(form.getByLabelText('Bénéficiaire'), { target: { value: 'Essai' } });
    fireEvent.change(form.getByLabelText('Montant (DH)'), { target: { value: '12' } });
    fireEvent.change(form.getByLabelText('Lieu d’émission'), { target: { value: 'Rabat' } });
    expect(form.getByRole('button', { name: 'Enregistrer' })).toBeEnabled();
    await user.selectOptions(select, spent.id);
    expect(form.getByRole('button', { name: 'Enregistrer' })).toBeDisabled();
    await follow();
    expect(await form.findByLabelText('Papier enregistré')).toHaveTextContent('Essai C');
    expect(calls(issuedSave.name)).toHaveLength(0);
  });

  it('lists cheques and LCN in by agreed cashing day; En retard asks the server for due=late', async () => {
    const { calls } = renderAt('/a/comptabilite/portefeuille');
    await screen.findByRole('columnheader', { name: /Date d'encaissement convenue/ });
    const rows = await screen.findAllByRole('row');
    const text = rows.map((r) => r.textContent ?? '');
    // the server's order: 2001, 4410 and 0091 (01/11), 3301 (10/11), 5512 (20/11), 7790 (25/11)
    expect(text.findIndex((t) => t.includes('3301'))).toBeLessThan(text.findIndex((t) => t.includes('5512')));
    expect(screen.queryByText('0042')).toBeNull();
    expect(calls(instrumentsList.name)[0]!.input).toMatchObject({ direction: 'in', due: null });
    expect(screen.getByRole('row', { name: /3301/ })).toHaveTextContent('8 jours de retard');
  });

  it('the filter "En retard" sends due=late; Fournisseurs shows the cheques given to suppliers', async () => {
    const { calls } = renderAt('/a/comptabilite/portefeuille?f=late');
    await screen.findByRole('row', { name: /3301/ });
    expect(screen.queryByRole('row', { name: /7790/ })).toBeNull();
    expect(calls(instrumentsList.name).at(-1)!.input).toMatchObject({ direction: 'in', due: 'late' });
  });

  it('Fournisseurs (direction out) with supplier_payments.view', async () => {
    const { calls } = renderAt('/a/comptabilite/portefeuille?f=suppliers');
    await screen.findByRole('row', { name: /0042/ });
    expect(screen.getByRole('row', { name: /Bois du Moyen Atlas/ })).toBeInTheDocument();
    expect(calls(instrumentsList.name).at(-1)!.input).toMatchObject({ direction: 'out', due: null });
  });

  it('without supplier_payments.view the Fournisseurs filter is not drawn and a typed one is ignored', async () => {
    const { user, calls } = renderAt('/a/comptabilite/portefeuille?f=suppliers', { permissions: ['payments.view', 'payments.record'] });
    await screen.findByRole('row', { name: /5512/ });
    expect(calls(instrumentsList.name).at(-1)!.input).toMatchObject({ direction: 'in', due: null });
    await user.click(screen.getByRole('button', { name: 'Afficher les options de recherche' }));
    expect(await screen.findByRole('menuitemcheckbox', { name: 'En retard' })).toBeInTheDocument();
    expect(screen.queryByRole('menuitemcheckbox', { name: 'Fournisseurs' })).toBeNull();
  });

  it('kanban: one column per state, a card opens its payment', async () => {
    const { router, user } = renderAt('/a/comptabilite/portefeuille?view=kanban');
    const recorded = await screen.findByRole('region', { name: 'En portefeuille' });
    expect(within(recorded).getAllByRole('button')).toHaveLength(3);
    expect(screen.getByRole('region', { name: 'Impayé' })).toHaveTextContent('0091');
    await user.click(within(recorded).getByRole('button', { name: /5512/ }));
    expect(router.state.location.pathname).toBe(`/a/comptabilite/paiements/${instrumentId(1)}`);
  });
});

describe('M-C-81 Remise en banque', () => {
  it('a done slip is read only with its REM- number, no Valider, and offers the remittance PDF print button', async () => {
    renderAt(`/a/comptabilite/remises/${slipId(1)}`);
    expect((await screen.findAllByText('REM-2026-0001')).length).toBeGreaterThan(0);
    expect(screen.getByText('4410', { exact: false })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Valider' })).toBeNull();
    expect(screen.getByRole('button', { name: 'Imprimer le bordereau (PDF)' })).toBeVisible();
    // C40: the server's "2026-11-05T09:30" reads day first
    expect(screen.getAllByText('05/11/2026 09:30').length).toBeGreaterThan(0);
  });

  it('a new slip: pick a depositable cheque, Enregistrer (draft, no PIN), then Valider sends one event id', async () => {
    const { user, calls } = renderAt('/a/comptabilite/remises/new');
    await user.click(await screen.findByRole('button', { name: 'Ajouter un chèque ou une LCN' }));
    const picker = screen.getByRole('combobox', { name: /Chèque \/ LCN 1/ });
    await user.click(picker);
    await user.type(picker, '5512');
    await user.click(await screen.findByRole('option', { name: /5512/ }));
    // only depositable ones were offered (instruments.list depositable)
    expect(calls(instrumentsList.name).some((c) => (c.input as { depositable?: boolean }).depositable === true)).toBe(true);
    await user.click(screen.getByRole('button', { name: 'Enregistrer' }));
    await waitFor(() => expect(calls(bankDepositsSave.name)).toHaveLength(1));
    expect(calls(bankDepositsSave.name)[0]!.input).toEqual({ paymentIds: [instrumentId(1)] });
    await user.click(await screen.findByRole('button', { name: 'Valider' }));
    const dialog = await screen.findByRole('dialog', { name: 'Valider la remise' });
    // the fixture server's today is 18/11/2026 (a later day is refused as invalid_date)
    const day = within(dialog).getByRole('textbox', { name: 'Date du dépôt' });
    await user.clear(day);
    await user.type(day, '18/11/2026{Enter}');
    await user.click(within(dialog).getByRole('button', { name: 'Valider' }));
    await waitFor(() => expect(calls(bankDepositsDone.name)).toHaveLength(1));
    const sent = calls(bankDepositsDone.name)[0]!.input as { clientEventId: string; depositedOn: string };
    expect(sent.clientEventId).toMatch(/^[0-9a-f-]{36}$/);
    expect((await screen.findAllByText('REM-2026-0002')).length).toBeGreaterThan(0);
  });
});

describe('M-C-82 Relevé client', () => {
  // the invented payments are of 2026, and the statement opens on the current year
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date(2026, 10, 18, 9, 0));
  });
  afterEach(() => vi.useRealTimers());

  it('asks for a customer, then shows opening, lines with the running balance and closing (the server figures)', async () => {
    const { user, calls } = renderAt('/a/comptabilite/releve-client');
    expect(await screen.findByText('Choisissez un client pour voir son relevé.')).toBeInTheDocument();
    const box = screen.getByRole('combobox', { name: 'Client' });
    await user.click(box);
    await user.type(box, 'Atlas');
    await user.click(await screen.findByRole('option', { name: 'Atelier Atlas' }));
    const closing = await screen.findByTestId('statement-closing');
    expect(closing).toHaveTextContent('10 500,00');
    expect(screen.getByTestId('statement-headline')).toHaveTextContent(/Le client doit .*10\s500,00/);
    expect(screen.getByTestId('statement-opening')).toHaveTextContent('0,00');
    expect(screen.getByRole('row', { name: /Paiement impayé/ })).toBeInTheDocument();
    expect(calls(customersStatement.name).at(-1)!.input).toMatchObject({ from: expect.stringMatching(/-01-01$/) });
  });

  it('shows the original invoice number on imported opening invoice lines (BUG-019)', async () => {
    const openingStatement = fixture(customersStatement, (i) => ({
      customerId: i.customerId,
      customerName: 'Atelier Atlas',
      from: i.from,
      to: i.to,
      openingCentimes: 0,
      closingCentimes: 500_000,
      lines: [
        {
          date: '2026-01-10',
          kind: 'opening' as const,
          documentId: '00000000-0000-4000-8012-000000000091',
          number: 'F-2025-0042',
          method: null,
          instrumentNumber: null,
          paymentStatus: null,
          dueDate: '2026-02-10',
          debitCentimes: 500_000,
          creditCentimes: 0,
          balanceCentimes: 500_000,
        },
      ],
    }));
    renderAt('/a/comptabilite/releve-client?customer=00000000-0000-4000-8000-000000000001&from=2026-01-01&to=2026-11-18', { first: [openingStatement] });
    expect(await screen.findByText("Solde d'ouverture F-2025-0042")).toBeInTheDocument();
  });

  it('shows the cash payment and the RAS credit line with its certificate, closing at 0 (#95)', async () => {
    const line = { method: null, instrumentNumber: null, paymentStatus: null, dueDate: null } as const;
    const payment = '00000000-0000-4000-8013-000000000001';
    const rasStatement = fixture(customersStatement, (i) => ({
      customerId: i.customerId,
      customerName: 'Atelier Atlas',
      from: i.from,
      to: i.to,
      openingCentimes: 0,
      closingCentimes: 0,
      lines: [
        { ...line, date: '2026-11-02', kind: 'invoice' as const, documentId: '00000000-0000-4000-8012-000000000001', number: 'FA-2026-0007', debitCentimes: 12_000_000, creditCentimes: 0, balanceCentimes: 12_000_000 },
        { ...line, date: '2026-11-03', kind: 'payment' as const, documentId: payment, number: '2026-0003', method: 'transfer' as const, paymentStatus: 'cleared' as const, debitCentimes: 0, creditCentimes: 10_500_000, balanceCentimes: 1_500_000 },
        { ...line, date: '2026-11-03', kind: 'ras' as const, documentId: payment, number: 'RAS-2026-01', debitCentimes: 0, creditCentimes: 1_500_000, balanceCentimes: 0 },
      ],
    }));
    renderAt('/a/comptabilite/releve-client?customer=00000000-0000-4000-8000-000000000001&from=2026-01-01&to=2026-11-18', { first: [rasStatement] });
    const link = await screen.findByRole('link', { name: 'Retenue à la source (certificat RAS-2026-01)' });
    expect(link).toHaveAttribute('href', `/a/comptabilite/paiements/${payment}`);
    expect(screen.getByRole('row', { name: /Retenue à la source/ })).toHaveTextContent('15 000,00');
    expect(screen.getByTestId('statement-closing')).toHaveTextContent('0,00');
    expect(screen.getByTestId('statement-headline')).toHaveTextContent('Le client ne doit rien');
  });
});

describe('M-C-83 Factures fournisseurs hors délai', () => {
  it('two bands, the accountant note, thresholds saved with company.edit', async () => {
    const { user, calls } = renderAt('/a/comptabilite/factures-hors-delai', { permissions: [...ACCOUNTANT, 'company.edit'] });
    expect(await screen.findByRole('region', { name: 'Plus de 120 jours' })).toHaveTextContent('CF-0912');
    expect(screen.getByRole('region', { name: 'De 61 à 120 jours' })).toHaveTextContent('F-221');
    expect(screen.getByRole('note')).toHaveTextContent("aucune pénalité n'est calculée ici");
    const first = screen.getByRole('textbox', { name: 'Premier seuil (jours)' });
    await user.clear(first);
    await user.type(first, '200');
    await user.click(screen.getByRole('button', { name: 'Enregistrer les seuils' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('inférieur au second');
    expect(calls(companySetLateBillDays.name)).toHaveLength(0);
    await user.clear(first);
    await user.type(first, '90');
    await user.click(screen.getByRole('button', { name: 'Enregistrer les seuils' }));
    await waitFor(() => expect(calls(companySetLateBillDays.name).map((c) => c.input)).toEqual([{ firstDays: 90, secondDays: 120 }]));
    await waitFor(() => expect(calls(billsLateList.name).length).toBeGreaterThan(1));
  });

  it('without company.edit the thresholds are read only', async () => {
    renderAt('/a/comptabilite/factures-hors-delai');
    expect(await screen.findByText('Seuils : 60 et 120 jours.')).toBeInTheDocument();
    expect(screen.queryByRole('textbox', { name: 'Premier seuil (jours)' })).toBeNull();
  });

  it('prevents double submission while threshold save is in flight (BUG-013)', async () => {
    let releaseSave!: () => void;
    const first = new Promise<void>((r) => {
      releaseSave = r;
    });
    const { calls } = renderAt('/a/comptabilite/factures-hors-delai', {
      permissions: [...ACCOUNTANT, 'company.edit'],
      holdOp: { name: companySetLateBillDays.name, wait: first },
    });
    const input = await screen.findByRole('textbox', { name: 'Premier seuil (jours)' });
    fireEvent.change(input, { target: { value: '75' } });
    const submit = screen.getByRole('button', { name: 'Enregistrer les seuils' });
    const form = submit.closest('form')!;
    fireEvent.submit(form);
    fireEvent.submit(form);
    expect(calls(companySetLateBillDays.name)).toHaveLength(1);
    releaseSave();
    expect(await screen.findByRole('status')).toHaveTextContent('Seuils enregistrés');
    expect(calls(companySetLateBillDays.name)).toHaveLength(1);
  });
});
