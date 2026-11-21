import { bankStatementLines, bankStatementProposals, bankStatementsList, bankMatches, bankStatementGrid, statementAccounts, mePermissions } from '@erp/contract';
import { render, screen } from '@testing-library/react';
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
    fixture(bankStatementLines, [{ id, line: 1, date: '2026-11-02', label: 'Remise fictive', amount: '1000', balance: null, accountantReview: false }]),
    fixture(bankMatches, []), fixture(bankStatementProposals, [id, second].map((key, i) => ({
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
  await user.type(screen.getByLabelText('Du'), '2026-11-01');
  await user.type(screen.getByLabelText('Au'), '2026-11-30');
  await user.type(screen.getByLabelText('Solde initial'), '1,00');
  await user.type(screen.getByLabelText('Solde final'), '0,99');
  await user.click(screen.getByRole('button',{name:'Vérifier et enregistrer'}));
  expect(transport.calls.find(c=>c.name==='bank_statements.grid')?.input).toMatchObject({
    accountId, opening:'100', closing:'99', fileSha256:'a'.repeat(64), rows:[['2026-11-03','Essai; fictif','-1',null]]
  });
});
