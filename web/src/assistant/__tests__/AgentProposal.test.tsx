import { mePermissions } from '@erp/contract';
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { MemoryRouter } from 'react-router';
import { afterEach, expect, it, vi } from 'vitest';
import { createQueryClient } from '../../api/query';
import { fixture, fixtureTransport, type RouteFixtures } from '../../api/transport';
import { SessionGate } from '../../auth/SessionGate';
import { setLanguage } from '../../i18n';
import { PermissionsProvider } from '../../shell/context';
import AgentProposal from '../AgentProposal';

const id = '00000000-0000-4000-8000-000000000001';
const quoteId = '00000000-0000-4000-8000-000000000002';
const approve = 'POST /v1/agent/actions/' + id + '/approve';
const reject = 'POST /v1/agent/actions/' + id + '/reject';
const done = { status: 200, body: { state: 'executed', resultRefs: [{ type: 'quote', id: quoteId }] } };
const pin = { status: 401, body: { code: 'pin_required' } };

function show(routes: RouteFixtures, canRead = true) {
  const transport = fixtureTransport([fixture(mePermissions, canRead ? ['sales.view'] : [])], {
    'GET /v1/web/session': { status: 200, body: { state: 'signed_in', displayName: 'Samir' } },
    'POST /v1/auth/step-up': { status: 200, body: { ok: true } },
    ...routes,
  });
  const onResolved = vi.fn();
  render(
    <SessionGate transport={transport} queryClient={createQueryClient()}>
      <MemoryRouter>
        <PermissionsProvider>
          <AgentProposal id={id} preview={{
            title: 'Devis', summary: ['Atlas <img onerror=alert(1)>'], reversible: false, needsPin: true,
            diff: [{ field: 'qty', label: 'Quantité', before: '1', after: '2' }],
            amounts: [{ label: 'TTC', centimes: 123456, currency: 'MAD' }],
            records: [{ type: 'quote', id: null, label: 'Brouillon', route: '//example.invalid', change: 'create' }],
          }} onResolved={onResolved} />
        </PermissionsProvider>
      </MemoryRouter>
    </SessionGate>,
  );
  return { onResolved, attempts: () => transport.calls.filter(c => c.name === approve || c.name === reject) };
}

afterEach(async () => { await setLanguage('fr', document, ''); });

it('shows a non-executable preview, ignores double clicks and links only the returned record', async () => {
  const { attempts, onResolved } = show({ [approve]: done });
  const card = await screen.findByRole('article', { name: 'Devis' });
  expect(card).toHaveTextContent('Atlas <img onerror=alert(1)>');
  expect(card.querySelector('img')).toBeNull();
  expect(card).toHaveTextContent('Avant 1');
  expect(card).toHaveTextContent('Après 2');
  expect(card).toHaveTextContent('1 234,56 DH');
  expect(card).toHaveTextContent('Brouillon');
  expect(card).toHaveTextContent('Cette action ne peut pas être annulée.');
  expect(within(card).queryByRole('link')).toBeNull();
  const button = within(card).getByRole('button', { name: 'Approuver' });
  fireEvent.click(button);
  fireEvent.click(button);
  expect(await screen.findByRole('link', { name: 'Ouvrir la fiche' })).toHaveAttribute('href', '/a/ventes/devis/' + quoteId);
  expect(attempts()).toHaveLength(1);
  expect(onResolved).toHaveBeenCalledExactlyOnceWith('executed');
  expect(within(card).queryByRole('button')).toBeNull();
});

it('uses the session PIN dialog and retries only the same decision key', async () => {
  const { attempts } = show({ [approve]: [pin, done] });
  fireEvent.click(await screen.findByRole('button', { name: 'Approuver' }));
  const dialog = within(await screen.findByRole('dialog'));
  fireEvent.change(dialog.getByLabelText(/Code PIN/), { target: { value: '123456' } });
  fireEvent.click(dialog.getByRole('button', { name: 'Valider' }));
  expect(await screen.findByText('Action effectuée')).toBeInTheDocument();
  expect(attempts()).toHaveLength(2);
  expect(attempts()[0]!.input).toEqual({ agentVersion: 1, clientEventId: expect.stringMatching(/^[a-f0-9-]{36}$/) });
  expect(attempts()[1]).toEqual(attempts()[0]);
});

it('cancelling PIN leaves the proposal undecided and allows rejection', async () => {
  const { attempts, onResolved } = show({ [approve]: pin, [reject]: { status: 200, body: { state: 'rejected', resultRefs: [] } } });
  fireEvent.click(await screen.findByTestId('agent-approve'));
  fireEvent.click(within(await screen.findByRole('dialog')).getByRole('button', { name: 'Annuler' }));
  await waitFor(() => expect(screen.getByTestId('agent-reject')).toBeEnabled());
  expect(onResolved).not.toHaveBeenCalled();
  fireEvent.click(screen.getByTestId('agent-reject'));
  expect(await screen.findByText('Proposition refusée')).toBeInTheDocument();
  expect(attempts().map(a => a.name)).toEqual([approve, reject]);
  expect(attempts()[0]!.input).not.toEqual(attempts()[1]!.input);
});

it('locks the opposite choice on uncertain delivery and reuses the event ID, with no unauthorized link', async () => {
  const { attempts } = show({ [approve]: [{ status: 503, body: {} }, done] }, false);
  fireEvent.click(await screen.findByTestId('agent-approve'));
  expect(await screen.findByRole('alert')).toHaveTextContent('Résultat inconnu');
  expect(screen.getByTestId('agent-reject')).toBeDisabled();
  fireEvent.click(screen.getByTestId('agent-approve'));
  expect(await screen.findByText('Action effectuée')).toBeInTheDocument();
  expect(screen.queryByRole('link')).toBeNull();
  expect(attempts()[1]).toEqual(attempts()[0]);
});

it('renders Arabic actions, isolated Western digits and a terminal expiry', async () => {
  await setLanguage('ar', document, '');
  const { onResolved } = show({ [approve]: { status: 409, body: { code: 'deadline_passed' } } });
  const button = await screen.findByRole('button', { name: 'الموافقة' });
  expect(screen.getByText('1 234,56 DH')).toHaveAttribute('dir', 'ltr');
  fireEvent.click(button);
  expect(await screen.findByText('انتهت صلاحية هذا الاقتراح.')).toBeInTheDocument();
  expect(onResolved).toHaveBeenCalledExactlyOnceWith('expired');
});
