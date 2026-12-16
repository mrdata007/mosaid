import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { QueryClientProvider } from '@tanstack/react-query';
import { afterEach, expect, it, vi } from 'vitest';
import type { ReceivableRow } from '@erp/contract';
import { createClient } from '../../../api/client';
import { ApiProvider, createQueryClient } from '../../../api/query';
import { fixtureTransport } from '../../../api/transport';
import { setLanguage } from '../../../i18n';
import '../../../i18n/ns/accueil';
import { EmailReminder } from '../EmailReminder';

const post = vi.fn();
vi.mock('../../../auth/session', () => ({ useSession: () => ({ transport: { post } }) }));
const selection = { invoiceId: '10000000-0000-4000-8000-000000000001', revision: 'a'.repeat(64) };
const row: ReceivableRow = {
  ...selection, kind: 'invoice', customer: 'Fixture', reference: 'FA-7', openCentimes: '10001',
  dueDate: '2026-12-01', daysLate: 14, phone: null, action: 'allowed', lastContact: null, promiseOn: null, pause: null,
};
const draft = {
  from: 'from@company.test', to: 'client@customer.test', language: 'ar', subject: 'تذكير بالأداء',
  text: 'بقي مبلغ 100,01 درهم', approval: 'f'.repeat(64),
};

function show() {
  const reload = vi.fn();
  render(<QueryClientProvider client={createQueryClient()}>
    <ApiProvider client={createClient(fixtureTransport([]))}><EmailReminder row={row} reload={reload} /></ApiProvider>
  </QueryClientProvider>);
  return reload;
}

afterEach(async () => { cleanup(); post.mockReset(); await setLanguage('fr'); });

it('reviews addresses and the complete message, then confirms exactly once without submitting text', async () => {
  post.mockResolvedValueOnce({ status: 200, body: draft }).mockResolvedValueOnce({ status: 200, body: { status: 'sent' } });
  const reload = show();
  expect(post).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole('button', { name: 'Vérifier l’e-mail' }));
  const send = await screen.findByRole('button', { name: 'Envoyer cet e-mail' });
  expect(post.mock.calls[0]?.slice(0, 2)).toEqual(['/v1/finance/review-email', selection]);
  expect(post).toHaveBeenCalledTimes(1);
  for (const text of [draft.from, draft.to, draft.subject, draft.text]) expect(screen.getByText(text)).toBeTruthy();
  expect(screen.getByText(draft.text).dir).toBe('rtl');
  fireEvent.click(send);
  fireEvent.click(send);
  await waitFor(() => expect(reload).toHaveBeenCalledWith('sent'));
  expect(post.mock.calls[1]).toEqual(['/v1/finance/send-email', { ...selection, approval: draft.approval, confirm: true }]);
  expect(post).toHaveBeenCalledTimes(2);
});

it('states explicitly when delivery is off and hides the confirmation', async () => {
  post.mockResolvedValueOnce({ status: 503, body: { code: 'mail_unavailable' } });
  show();
  fireEvent.click(screen.getByRole('button', { name: 'Vérifier l’e-mail' }));
  expect((await screen.findByRole('status')).textContent).toContain('désactivé');
  expect(screen.queryByRole('button')).toBeNull();
});

it('provides no send action if the company or recipient is unavailable', async () => {
  await setLanguage('ar');
  post.mockResolvedValueOnce({ status: 409, body: { code: 'not_ready' } });
  show();
  fireEvent.click(await screen.findByRole('button', { name: 'مراجعة البريد الإلكتروني' }));
  await screen.findByRole('alert');
  expect(screen.queryByRole('button')).toBeNull();
  expect(post).toHaveBeenCalledTimes(1);
});
