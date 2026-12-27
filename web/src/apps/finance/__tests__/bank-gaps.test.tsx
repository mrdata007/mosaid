import { moneyBankGaps as op, type BankGapReport } from '@erp/contract';
import { QueryClientProvider } from '@tanstack/react-query';
import { cleanup, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, expect, it } from 'vitest';
import { createClient } from '../../../api/client';
import { ApiProvider, createQueryClient } from '../../../api/query';
import { failure, fixture, fixtureTransport, type FixtureEntry } from '../../../api/transport';
import { setLanguage } from '../../../i18n';
import { BankGaps } from '../BankGaps';

const id = '00000000-0000-4000-8000-000000000001';
const day = '2026-12-01';
const sample: BankGapReport = {
  state: 'ready', today: '2026-12-16', sales: true, ledgerLive: false,
  accounts: [{ id, label: 'Compte Atlas', active: true, lastReconciled: '2026-11-30', ledgerGap: false,
    statement: { id, from: day, to: day, stale: true, closing: '9007199254740993', status: 'balanced' } }],
  totals: [{ bucket: 'incoming', count: 1, centimes: '1201', revision: 'a'.repeat(64) }], rows: [],
};

function show(...entries: FixtureEntry[]) {
  const transport = fixtureTransport(entries);
  const client = createQueryClient();
  render(<QueryClientProvider client={client}><ApiProvider client={createClient(transport)}><BankGaps /></ApiProvider></QueryClientProvider>);
  return { user: userEvent.setup(), transport, client };
}
afterEach(async () => { cleanup(); await setLanguage('fr'); });

it.each(['fr', 'ar'] as const)('puts gaps and proofs before a stale statement balance in %s', async lang => {
  await setLanguage(lang);
  const { user, transport } = show(fixture(op, input => ({
    ...sample,
    rows: input.bucket ? [{ id, day, bank: null, reference: '2026/0021', status: 'cleared' as const, original: '2000',
      centimes: '1201', statementEnd: null }] : [],
  })));
  const panel = await screen.findByRole('region');
  const button = within(panel).getByRole('button', { name: lang === 'fr' ? /Règlements clients/ : /تسويات الزبناء/ });
  expect(button).toHaveTextContent('12,01');
  expect(panel).toHaveTextContent('30/11/2026');
  const details = panel.querySelector('details')!;
  expect(button.compareDocumentPosition(details) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  expect(details.open).toBe(false);
  expect(details.querySelector('summary')).toHaveTextContent(lang === 'fr' ? /plus de 7 jours/ : /7 أيام/);
  await user.click(button);
  const row = await screen.findByRole('listitem');
  expect(row).toHaveTextContent('2026/0021');
  expect(row).toHaveTextContent('20,00');
  expect(row).toHaveTextContent('12,01');
  expect(transport.calls.at(-1)?.input).toEqual({ bucket: 'incoming', page: 1, revision: 'a'.repeat(64) });
  const summary = screen.getByRole('region').querySelector('summary')!;
  await user.click(summary);
  expect(summary.parentElement?.textContent?.replace(/\s/g, '')).toContain('90071992547409,93');
  expect(screen.getByRole('region')).not.toHaveTextContent(/[٠-٩۰-۹]/);
});

it('offers a fresh summary if a proof changed while opening it', async () => {
  const { user } = show(fixture(op, input => input.revision ? { state: 'changed' as const } : sample));
  await user.click(await screen.findByRole('button', { name: /Règlements clients/ }));
  expect(await screen.findByRole('status')).toHaveTextContent('Les données ont changé');
  expect(screen.queryByText('12,01', { exact: false })).toBeNull();
  await user.click(screen.getByRole('button', { name: 'Actualiser' }));
  expect(await screen.findByRole('region')).toBeVisible();
});

it('shows missing sources without invented zeroes', async () => {
  show(fixture(op, { ...sample, sales: false, accounts: [], totals: [] }));
  const panel = await screen.findByRole('region');
  expect(panel).toHaveTextContent('Aucun relevé');
  expect(panel).toHaveTextContent('accès aux ventes');
  expect(panel).not.toHaveTextContent('0,00');
});

it('does not render financial information after a refusal', async () => {
  const { client } = show(failure(op, 403, 'forbidden_role'));
  await waitFor(() => expect(client.getQueryCache().getAll()[0]?.state.status).toBe('error'));
  expect(await screen.findByText('Cette page n’est pas disponible pour votre compte.')).toHaveAttribute('role', 'status');
  expect(screen.queryByRole('region')).toBeNull();
  expect(screen.queryByRole('button')).toBeNull();
});

it('explains disabled access in Arabic without rendering any account details', async () => {
  await setLanguage('ar');
  show(fixture(op, { state: 'off' }));
  expect(await screen.findByText('هذه الصفحة غير متاحة لحسابك.')).toHaveAttribute('role', 'status');
  expect(screen.queryByRole('region')).toBeNull();
  expect(screen.queryByRole('button')).toBeNull();
});

it('announces failed reads and clears the alert when the retry succeeds', async () => {
  const { user } = show(failure(op, 500, 'internal'), fixture(op, sample));
  const alert = await screen.findByRole('alert');
  expect(alert).toHaveTextContent('Impossible de charger le rapprochement bancaire.');
  await user.click(within(alert).getByRole('button', { name: 'Réessayer' }));
  expect(await screen.findByRole('region')).toBeVisible();
  expect(screen.queryByRole('alert')).toBeNull();
});
