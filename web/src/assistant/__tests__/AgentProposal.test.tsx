import { mePermissions } from '@erp/contract';
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { MemoryRouter } from 'react-router';
import { afterEach, expect, it, vi } from 'vitest';
import { createQueryClient } from '../../api/query';
import { fixture, fixtureTransport, type RouteFixtures } from '../../api/transport';
import { SessionGate } from '../../auth/SessionGate';
import { setLanguage } from '../../i18n';
import { PermissionsProvider } from '../../shell/context';
import AgentPanel from '../AgentPanel';
import AgentProposal from '../AgentProposal';

const id = '00000000-0000-4000-8000-000000000001';
const quoteId = '00000000-0000-4000-8000-000000000002';
const approve = 'POST /v1/agent/actions/' + id + '/approve';
const reject = 'POST /v1/agent/actions/' + id + '/reject';
const done = { status: 200, body: { state: 'executed', resultRefs: [{ type: 'quote', id: quoteId }] } };
const pin = { status: 401, body: { code: 'pin_required' } };

function show(routes: RouteFixtures, canRead = true, payments = false, transfers = false, journal?: 'view' | 'post') {
  const transport = fixtureTransport([fixture(mePermissions, journal === 'post' ? ['ledger.view', 'ledger.post_manual'] : journal === 'view' ? ['ledger.view'] : transfers ? ['stock.view_movements'] : payments ? ['sales.view', 'payments.view'] : canRead ? ['sales.view'] : [])], {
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
            amounts: [{ label: 'TTC', centimes: 123456, currency: 'DHS' }],
            records: [{ type: 'quote', id: null, label: 'Brouillon', route: '//example.invalid', change: 'create' }],
          }} onResolved={onResolved} />
        </PermissionsProvider>
      </MemoryRouter>
    </SessionGate>,
  );
  return { onResolved, attempts: () => transport.calls.filter(c => c.name === approve || c.name === reject) };
}

afterEach(async () => { vi.unstubAllGlobals(); await setLanguage('fr', document, ''); });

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
  // right-to-left: the amount is isolated, so it is not drawn "DH 1 234,56"
  expect(screen.getByText('\u20661 234,56 DH\u2069')).toHaveAttribute('dir', 'ltr');
  fireEvent.click(button);
  expect(await screen.findByText('انتهت صلاحية هذا الاقتراح.')).toBeInTheDocument();
  expect(onResolved).toHaveBeenCalledExactlyOnceWith('expired');
});

it('keeps the originating turn visible until the approval returns, then shows the next request independently', async () => {
  const transport = fixtureTransport([fixture(mePermissions, ['sales.view'])], {
    'GET /v1/web/session': { status: 200, body: { state: 'signed_in', displayName: 'Samir' } },
    [approve]: done,
  });
  let release!: () => void;
  const waiting = new Promise<void>(resolve => { release = resolve; });
  const post = transport.post;
  transport.post = async (...args) => {
    const response = await post(...args);
    if ('POST ' + args[0] === approve) await waiting;
    return response;
  };
  const threadId = crypto.randomUUID();
  const frame = (kind: string, body: object) => 'event: ' + kind + '\ndata: ' + JSON.stringify(body) + '\n\n';
  const stream = (body: string) => new Response(body, { headers: { 'Content-Type': 'text/event-stream' } });
  const preview = {
    title: 'Devis', summary: ['Atlas'], diff: [], amounts: [{ label: 'TTC', centimes: 2400, currency: 'EUR' }],
    records: [], needsPin: false, reversible: true,
  };
  const send = vi.fn().mockResolvedValueOnce(stream(
    frame('proposal', { id, preview }) + frame('result', { threadId, state: 'awaiting_approval', code: 'approval_required' }),
  )).mockResolvedValueOnce(stream(frame('result', { threadId: crypto.randomUUID(), state: 'blocked', code: 'customer_not_found' })))
    .mockResolvedValueOnce(stream(frame('result', { threadId: crypto.randomUUID(), state: 'blocked', code: 'order_required' })))
    .mockResolvedValueOnce(stream(frame('result', { threadId: crypto.randomUUID(), state: 'blocked', code: 'payment_handoff' })));
  vi.stubGlobal('fetch', send);
  const back = vi.fn();
  render(
    <SessionGate transport={transport} queryClient={createQueryClient()}>
      <MemoryRouter>
        <PermissionsProvider>
          <AgentPanel threads={[]} onBack={back} onLink={vi.fn()} />
        </PermissionsProvider>
      </MemoryRouter>
    </SessionGate>,
  );
  async function request(message: string) {
    fireEvent.change(await screen.findByTestId('agent-message'), { target: { value: message } });
    fireEvent.click(screen.getByTestId('agent-send'));
  }
  await request('Prépare un devis pour Atlas avec 2 S1');
  expect(await screen.findByText('24,00 EUR')).toBeVisible();
  fireEvent.click(await screen.findByTestId('agent-approve'));
  const next = screen.getByRole('button', { name: 'Autre demande' });
  const chat = screen.getByRole('button', { name: 'Retour au chat' });
  expect(next).toBeDisabled();
  expect(chat).toBeDisabled();
  fireEvent.click(next);
  fireEvent.click(chat);
  expect(back).not.toHaveBeenCalled();
  expect(screen.queryByTestId('agent-message')).toBeNull();
  release();
  expect(await screen.findByRole('link', { name: 'Ouvrir la fiche' })).toHaveAttribute('href', '/a/ventes/devis/' + quoteId);
  expect(next).toBeEnabled();
  expect(chat).toBeEnabled();
  fireEvent.click(next);
  await request('Cherche le client ZZZ');
  expect(await screen.findByText('Vérifiez le nom exact du client.')).toBeVisible();
  expect(transport.calls.filter(c => c.name === approve)).toHaveLength(1);
  await request('Prépare une facture depuis ce devis');
  expect(await screen.findByText('Ouvrez la commande client à facturer, puis demandez un brouillon de facture.')).toBeVisible();
  await request('Enregistre le solde de cette facture par virement');
  expect(await screen.findByText('Aucun paiement enregistré. Ouvrez la facture client et enregistrez le règlement dans l’application.')).toBeVisible();
  expect(screen.queryByTestId('agent-approve')).toBeNull();
  expect(send).toHaveBeenCalledTimes(4);
});

it.each([true, false])('links the pending queue only with payment rights (%s)', async allowed => {
  const payment = { status: 200, body: { state: 'executed', resultRefs: [{ type: 'payment_proposal', id: quoteId }] } };
  const { onResolved } = show({ [approve]: payment }, true, allowed);
  fireEvent.click(await screen.findByRole('button', { name: 'Approuver' }));
  await waitFor(() => expect(onResolved).toHaveBeenCalledWith('executed'));
  if (allowed) expect(await screen.findByRole('link')).toHaveAttribute('href', '/a/comptabilite/paiements-proposes');
  else expect(screen.queryByRole('link')).toBeNull();
});

it.each([
  { language: 'fr', allowed: true },
  { language: 'ar', allowed: true },
  { language: 'fr', allowed: false },
])('opens OD drafts only with manual entry rights ($language, $allowed)', async ({ language, allowed }) => {
  const ar = language === 'ar';
  if (ar) await setLanguage('ar', document, '');
  const draft = { status: 200, body: { state: 'executed', resultRefs: [{ type: 'journal_draft', id: quoteId }] } };
  const { onResolved } = show({ [approve]: draft }, true, false, false, allowed ? 'post' : 'view');
  fireEvent.click(await screen.findByRole('button', { name: ar ? 'الموافقة' : 'Approuver' }));
  await waitFor(() => expect(onResolved).toHaveBeenCalledWith('executed'));
  if (allowed) expect(await screen.findByRole('link', { name: ar ? 'فتح مسودات OD' : 'Ouvrir les brouillons OD' }))
    .toHaveAttribute('href', '/a/comptabilite/journal-cgnc?new=OD');
  else expect(screen.queryByRole('link')).toBeNull();
});

it.each([
  { allowed: true, arabic: false },
  { allowed: false, arabic: false },
  { allowed: true, arabic: true },
  { allowed: false, arabic: true },
])('links the transfer draft queue only with stock visibility ($allowed, Arabic $arabic)', async ({ allowed, arabic }) => {
  if (arabic) await setLanguage('ar', document, '');
  const draft = { status: 200, body: { state: 'executed', resultRefs: [{ type: 'ai_draft', id: quoteId }] } };
  const { onResolved } = show({ [approve]: draft }, true, false, allowed);
  fireEvent.click(await screen.findByRole('button', { name: arabic ? 'الموافقة' : 'Approuver' }));
  await waitFor(() => expect(onResolved).toHaveBeenCalledWith('executed'));
  if (allowed) expect(await screen.findByRole('link', { name: arabic ? 'فتح اقتراحات Mosaid IA' : 'Ouvrir les propositions de Mosaid IA' })).toHaveAttribute('href', '/a/inbox/propositions-ia');
  else expect(screen.queryByRole('link')).toBeNull();
});
