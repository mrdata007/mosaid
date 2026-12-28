import { moneyInstrumentExposure as op, type ExposurePaper, type OpOutput } from '@erp/contract';
import { QueryClientProvider } from '@tanstack/react-query';
import { cleanup, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, expect, it } from 'vitest';
import { createClient } from '../../../api/client';
import { ApiProvider, createQueryClient } from '../../../api/query';
import { failure, fixture, fixtureTransport, type FixtureEntry } from '../../../api/transport';
import { setLanguage } from '../../../i18n';
import '../../../i18n/ns/accueil';
import { InstrumentExposure } from '../InstrumentExposure';

const today = '2026-12-15';
const paper: ExposurePaper = {
  id: '01000000-0000-4000-8000-000000000001', party: 'Client A', reference: 'CH-01', method: 'cheque',
  dueDate: null, changedOn: today, status: 'recorded', amountCentimes: '70008', hasReplacement: false,
  unallocatedCentimes: '20003', ifUnpaidCentimes: '127659',
  invoices: [
    { id: '02000000-0000-4000-8000-000000000002', reference: 'FA-1', appliedCentimes: '30003', openCentimes: '37650', ifUnpaidCentimes: '67653' },
    { id: '03000000-0000-4000-8000-000000000003', reference: 'FA-2', appliedCentimes: '20002', openCentimes: '40004', ifUnpaidCentimes: '60006' },
  ],
};
const ready: OpOutput<typeof op> = {
  state: 'ready', today, page: 1, bucket: 'pending', pendingCount: 1, pendingCentimes: '70008',
  bouncedCount: 1, bouncedCentimes: '12345', items: [paper],
};
function show(...entries: FixtureEntry[]) {
  const transport = fixtureTransport(entries);
  const client = createQueryClient();
  render(
    <QueryClientProvider client={client}>
      <ApiProvider client={createClient(transport)}>
        <InstrumentExposure />
      </ApiProvider>
    </QueryClientProvider>,
  );
  return { transport, client, user: userEvent.setup() };
}
afterEach(async () => {
  cleanup();
  await setLanguage('fr');
});

it('shows each proof and the server scenario only for the selected instrument', async () => {
  const { user, transport } = show(fixture(op, ready), fixture(op, {
    ...ready, bucket: 'bounced', items: [{
      ...paper, id: '04000000-0000-4000-8000-000000000004', reference: 'LC-02', method: 'lcn', status: 'bounced',
      amountCentimes: '12345', ifUnpaidCentimes: null, unallocatedCentimes: null, hasReplacement: true,
      invoices: [{ ...paper.invoices[0]!, appliedCentimes: '12345', ifUnpaidCentimes: null }],
    }],
  }));
  const card = await screen.findByRole('region');
  expect(card).toHaveTextContent('15/12/2026');
  expect(screen.getByRole('button', { pressed: true })).toHaveTextContent('700,08 DH');
  expect(screen.getByText('Échéance non renseignée')).toBeVisible();
  await user.click(screen.getByText('CH-01'));
  expect(screen.getByText('1 276,59 DH')).toBeVisible();
  expect(screen.getByText('200,03 DH')).toBeVisible();
  expect(screen.getByText('676,53 DH')).toBeVisible();
  expect(screen.getByText('600,06 DH')).toBeVisible();
  await user.click(screen.getByRole('button', { name: /Impayés enregistrés/ }));
  await user.click(await screen.findByText('LC-02'));
  expect(screen.getByText(/autre paiement/)).toBeVisible();
  expect(screen.getByText('376,50 DH')).toBeVisible();
  expect(screen.queryByText(/en cas de rejet/)).toBeNull();
  expect(transport.calls.map(c => c.input)).toEqual([{}, { bucket: 'bounced' }]);
});

it('keeps Western digits and exact large amounts isolated in Arabic, with no invented scenario', async () => {
  await setLanguage('ar');
  const big = '9007199254740993';
  const { user } = show(fixture(op, {
    ...ready, pendingCentimes: big, bouncedCount: 0, bouncedCentimes: null,
    items: [{ ...paper, amountCentimes: big, unallocatedCentimes: big, ifUnpaidCentimes: null, invoices: [] }],
  }));
  const card = await screen.findByRole('region', { name: 'الشيكات والكمبيالات' });
  expect(document.documentElement.dir).toBe('rtl');
  await user.click(screen.getByText('CH-01'));
  expect(screen.getByText(/غير مرتبط بأي فاتورة/)).toBeVisible();
  expect(card).not.toHaveTextContent(/[٠-٩۰-۹]/);
  expect(screen.getAllByText('\u206690 071 992 547 409,93 DH\u2069')).toHaveLength(2);
  screen.getAllByText('\u206690 071 992 547 409,93 DH\u2069').forEach(el => expect(el).toHaveAttribute('dir', 'ltr'));
});

it.each([fixture(op, { state: 'off' }), failure(op, 403, 'forbidden_role')])('shows no amounts or hints without access', async entry => {
  const { client } = show(entry);
  await waitFor(() => expect(client.isFetching()).toBe(0));
  expect(screen.queryByRole('region')).toBeNull();
  expect(screen.queryByRole('alert')).toBeNull();
});

it('allows retry and explains missing entries without showing zeroes', async () => {
  const { user } = show(failure(op, 500, 'internal'), fixture(op, { state: 'empty', today }));
  await user.click(await screen.findByRole('button', { name: 'Réessayer' }));
  expect(await screen.findByText(/apparaîtront ici/)).toBeVisible();
  expect(screen.queryByText(/DH/)).toBeNull();
});
