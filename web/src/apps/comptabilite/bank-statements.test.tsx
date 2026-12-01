import { bankDepositsGet, paymentsGet, bankConfirm, bankStatementLines, bankStatementProposals, bankStatementsList, bankMatches, bankStatementGrid, statementAccounts, mePermissions } from '@erp/contract';
import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { createMemoryRouter, RouterProvider } from 'react-router';
import { it, expect } from 'vitest';
import { createQueryClient } from '../../api/query';
import { fixture, fixtureTransport } from '../../api/transport';
import { SessionGate } from '../../auth/SessionGate';
import { appRoutes } from '../../router';
import { ShellConfigProvider } from '../../shell/context';
import { companyServer } from '../fixtures';

it('opens a bank line and shows two proposals without submitting a confirmation', async () => {
  const id = '11111111-1111-4111-8111-111111111111';
  const second = '22222222-2222-4222-8222-222222222222';
  const transport = fixtureTransport([
    fixture(mePermissions, ['bank.view']), ...companyServer(), fixture(statementAccounts, [{ id, label: 'Compte fictif' }]),
    fixture(bankStatementsList, [{ id, accountId: id, start: '2026-11-01', end: '2026-11-30', opening: '0', closing: '1000', status: 'balanced', checks: [] }]),
    fixture(bankStatementLines, [{ id, line: 1, date: '2026-11-02', label: 'Remise fictive', amount: '1000', balance: null, accountantReview: false, keywordFlag: false }]),
    fixture(bankMatches, [{matchId:second,kind:'payment',id:second,amount:'1',action:'link',manualOverride:true}]), fixture(bankStatementProposals, [id, second].map((key, i) => ({
      id: key, kind: 'payment' as const, amount: '1000',
      referenceHit: false, partnerHit: false, daysApart: 1, reference: 'FICTIF-' + i, action: 'link' as const
    }))),
  ], { 'GET /v1/web/session': { status: 200, body: { state: 'signed_in', displayName: 'Essai' } } });
  const router = createMemoryRouter(appRoutes(), { initialEntries: ['/a/comptabilite/rapprocher'] });
  render(<SessionGate transport={transport} queryClient={createQueryClient()}><ShellConfigProvider><RouterProvider router={router} /></ShellConfigProvider></SessionGate>);
  const user = userEvent.setup();
  await user.click(await screen.findByRole('button', { name: /Compte fictif/ }));
  await user.click(await screen.findByRole('button', { name: /Remise fictive/ }));
  expect(await screen.findByText(/FICTIF-0/)).toBeInTheDocument();
  expect(await screen.findByText(/rapprochement manuel/)).toBeInTheDocument();
  expect(await screen.findByText(/FICTIF-1/)).toBeInTheDocument();
  expect(screen.queryByRole('button', { name: /Confirmer/ })).toBeNull();
  expect(transport.calls.some(c => c.name === 'bank_statements.confirm')).toBe(false);
});

it('previews a file and saves its edited facts and fingerprint only on confirmation', async () => {
  const accountId = '11111111-1111-4111-8111-111111111111';
  const transport = fixtureTransport([fixture(mePermissions,['bank.import','bank.view']), ...companyServer(),
    fixture(statementAccounts,[{id:accountId,label:'Compte fictif'}]), fixture(bankStatementsList,[]), fixture(bankStatementGrid,{id:accountId})], {
    'GET /v1/web/session':{status:200,body:{state:'signed_in',displayName:'Essai'}},
    'POST /v1/bank/statements/preview':{status:200,body:{fileSha256:'a'.repeat(64),rows:[['2026-11-03','Essai; fictif','-1',null]]}}
  });
  const router = createMemoryRouter(appRoutes(), {initialEntries:['/a/comptabilite/rapprocher']});
  render(<SessionGate transport={transport} queryClient={createQueryClient()}><ShellConfigProvider><RouterProvider router={router}/></ShellConfigProvider></SessionGate>);
  const user = userEvent.setup();
  await user.click(await screen.findByText('Saisir un relevé'));
  await user.upload(screen.getByLabelText(/Fichier CSV ou Excel/), new File(['fictif'],'test.csv',{type:'text/csv'}));
  expect(await screen.findByDisplayValue(/Essai; fictif/)).toHaveValue('sep=;\n2026-11-03;"Essai; fictif";-0.01;');
  expect(transport.calls.some(c=>c.name==='bank_statements.grid')).toBe(false);
  // G2: the dates are typed jj/mm/aaaa (our DateInput; the browser's date box showed mm/dd/yyyy); sent ISO
  await user.type(screen.getByLabelText('Du'), '01/11/2026');
  await user.type(screen.getByLabelText('Au'), '30/11/2026');
  await user.type(screen.getByLabelText('Solde initial'), '1,00');
  await user.type(screen.getByLabelText('Solde final'), '0,99');
  await user.click(screen.getByRole('button',{name:'Vérifier et enregistrer'}));
  expect(transport.calls.find(c=>c.name==='bank_statements.grid')?.input).toMatchObject({
    accountId, opening:'100', closing:'99', fileSha256:'a'.repeat(64), rows:[['2026-11-03','Essai; fictif','-1',null]]
  });
});

it.each(['bounce','deposit'] as const)('shows the %s effects and waits for a second click before writing', async kind => {
  const id = '11111111-1111-4111-8111-111111111111';
  const ref = 'CHQ-FICTIF';
  const deposit = kind === 'deposit';
  const detail = deposit ? fixture(bankDepositsGet, {
    id, status:'done', displayNumber:'REM-1', bankName:null, bankAccount:null, depositedOn:'2026-11-02',
    totalCentimes:1000, note:null, createdAtLocal:'2026-11-02', doneAtLocal:'2026-11-02', cancelledAtLocal:null,
    lines:[{paymentId:id,method:'cheque',instrumentNumber:ref,bankName:null,drawerName:null,dueDate:null,paidOn:'2026-11-01',
      amountCentimes:1000,status:'deposited',customerId:id,customerName:'Fictif'}]
  }) : fixture(paymentsGet, {id, number:1, year:2026, method:'cheque',status:'cleared',amountCentimes:1000,allocatedCentimes:1000,
    paidOn:'2026-11-01',dueDate:null,partnerId:id,partnerName:'Fictif',instrumentNumber:ref,direction:'in',bankName:null,
    drawerName:null,note:null,createdAt:'2026-11-01T00:00:00Z',
    allocations:[{documentId:id,displayNumber:'FACT-FICTIVE',amountCentimes:1000,released:false}]});
  const amount = deposit ? '1000' : '-1000';
  const transport=fixtureTransport([
    fixture(mePermissions,['bank.view','bank.reconcile','cash.manage']),...companyServer(),fixture(statementAccounts,[{id,label:'Banque fictive'}]),
    fixture(bankStatementsList,[{id,accountId:id,start:'2026-11-01',end:'2026-11-30',opening:'0',closing:amount,status:'balanced',checks:[]}]),
    fixture(bankStatementLines,[{id,line:1,date:'2026-11-02',label:'Ligne fictive',amount,balance:null,accountantReview:false,keywordFlag:false}]),
    fixture(bankStatementProposals,[{id,kind:deposit?'deposit':'payment',action:deposit?'clear':'bounce',reference:'REF',amount:'1000',referenceHit:true,partnerHit:false,daysApart:0}]),
    fixture(bankMatches,[]),detail,fixture(bankConfirm,{id})
  ],{'GET /v1/web/session':{status:200,body:{state:'signed_in',displayName:'Fictif'}}});
  const router=createMemoryRouter(appRoutes(),{initialEntries:['/a/comptabilite/rapprocher']});
  render(<SessionGate transport={transport} queryClient={createQueryClient()}><ShellConfigProvider><RouterProvider router={router}/></ShellConfigProvider></SessionGate>);
  const user=userEvent.setup();
  await user.click(await screen.findByRole('button',{name:/Banque fictive/}));
  await user.click(await screen.findByRole('button',{name:/Ligne fictive/}));
  await user.click(await screen.findByRole('button',{name:'Confirmer le rapprochement'}));
  const dialog=within(await screen.findByRole('dialog'));
  expect(await dialog.findByText(/CHQ-FICTIF/)).toBeInTheDocument();
  expect(await dialog.findByText(deposit?/Aucune facture/:/FACT-FICTIVE/)).toBeInTheDocument();
  expect(transport.calls.filter(c=>c.name==='bank_statements.confirm')).toHaveLength(0);
  await user.click(dialog.getByRole('button',{name:'Confirmer le rapprochement'}));
  expect(transport.calls.filter(c=>c.name==='bank_statements.confirm')).toHaveLength(1);
});

it('BTP-005 / EPI-011: names each wrong line, sends nothing; then +200.00 typed with spaces around ; is saved as 20000', async () => {
  const accountId = '11111111-1111-4111-8111-111111111111';
  const transport = fixtureTransport([fixture(mePermissions,['bank.import','bank.view']), ...companyServer(),
    fixture(statementAccounts,[{id:accountId,label:'Compte fictif'}]), fixture(bankStatementsList,[]), fixture(bankStatementGrid,{id:accountId})], {
    'GET /v1/web/session':{status:200,body:{state:'signed_in',displayName:'Essai'}},
  });
  const router = createMemoryRouter(appRoutes(), {initialEntries:['/a/comptabilite/rapprocher']});
  render(<SessionGate transport={transport} queryClient={createQueryClient()}><ShellConfigProvider><RouterProvider router={router}/></ShellConfigProvider></SessionGate>);
  const user = userEvent.setup();
  // G2: a labelled button (it was a bare disclosure arrow) that says whether the entry is open
  const toggle = await screen.findByRole('button', { name: 'Saisir un relevé' }, { timeout: 10_000 });
  expect(toggle).toHaveAttribute('aria-expanded', 'false');
  await user.click(toggle);
  expect(toggle).toHaveAttribute('aria-expanded', 'true');
  // the file picker speaks French (the native input stays, hidden, under its label)
  expect(screen.getByText('Choisir un fichier')).toBeInTheDocument();
  expect(screen.getByText('Aucun fichier choisi')).toBeInTheDocument();
  // G2: the dates are typed jj/mm/aaaa (our DateInput; the browser's date box showed mm/dd/yyyy); sent ISO
  await user.type(screen.getByLabelText('Du'), '01/11/2026');
  await user.type(screen.getByLabelText('Au'), '30/11/2026');
  await user.type(screen.getByLabelText('Solde initial'), '123500');
  await user.type(screen.getByLabelText('Solde final'), '123700');
  const box = screen.getByRole('textbox', { name: /Une opération par ligne/ });
  await user.type(box, '2026-11-26 ; Virement Café Atlas Agadir ; +200.00{Enter}2026-13-01 ; Faux ; 1,500');
  await user.click(screen.getByRole('button',{name:'Vérifier et enregistrer'}));
  const alert = await screen.findByRole('alert');
  expect(alert).toHaveTextContent('Ligne 2 : date « 2026-13-01 » illisible');
  expect(alert).toHaveTextContent('Ligne 2 : montant « 1,500 » illisible');
  expect(alert).not.toHaveTextContent('Une erreur est survenue');
  expect(transport.calls.some(c=>c.name==='bank_statements.grid')).toBe(false);
  await user.clear(box);
  await user.type(box, '2026-11-26 ; Virement Café Atlas Agadir ; +200.00');
  await user.click(screen.getByRole('button',{name:'Vérifier et enregistrer'}));
  expect(transport.calls.find(c=>c.name==='bank_statements.grid')?.input).toMatchObject({
    accountId, start:'2026-11-01', end:'2026-11-30', opening:'12350000', closing:'12370000', rows:[['2026-11-26','Virement Café Atlas Agadir','20000',null]]
  });
});
