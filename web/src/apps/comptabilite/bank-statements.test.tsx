import { bankStatementLines, bankStatementProposals, bankStatementsList, bankMatches, statementAccounts, mePermissions } from '@erp/contract';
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
