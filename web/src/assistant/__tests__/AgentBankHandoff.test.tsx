import { mePermissions } from '@erp/contract';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router';
import { afterEach, expect, it, vi } from 'vitest';
import { createQueryClient } from '../../api/query';
import { fixture, fixtureTransport } from '../../api/transport';
import { SessionGate } from '../../auth/SessionGate';
import { PermissionsProvider } from '../../shell/context';
import { setLanguage } from '../../i18n';
import AgentPanel from '../AgentPanel';

afterEach(async () => { vi.unstubAllGlobals(); await setLanguage('fr', document, ''); });

it.each([true, false])('links to reconciliation only with bank access (%s)', async allowed => {
  const transport = fixtureTransport([fixture(mePermissions, allowed ? ['bank.view'] : [])], {
    'GET /v1/web/session': { status: 200, body: { state: 'signed_in', displayName: 'Samir' } },
  });
  const event = { threadId: crypto.randomUUID(), state: 'blocked', code: 'bank_handoff' };
  const response = new Response('event: result\ndata: ' + JSON.stringify(event) + '\n\n',
    { headers: { 'Content-Type': 'text/event-stream' } });
  vi.stubGlobal('fetch', vi.fn().mockResolvedValue(response));
  render(
    <SessionGate transport={transport} queryClient={createQueryClient()}>
      <MemoryRouter>
        <PermissionsProvider><AgentPanel threads={[]} onBack={vi.fn()} onLink={vi.fn()} /></PermissionsProvider>
      </MemoryRouter>
    </SessionGate>,
  );
  fireEvent.change(await screen.findByTestId('agent-message'), { target: { value: 'Rapproche la ligne bancaire 2' } });
  fireEvent.click(screen.getByTestId('agent-send'));
  await waitFor(() => expect(screen.getByRole('status')).toHaveTextContent('Aucun rapprochement effectué'));
  if (allowed) expect(await screen.findByRole('link')).toHaveAttribute('href', '/a/comptabilite/rapprocher');
  else expect(screen.queryByRole('link')).toBeNull();
});

it.each([
  ['document.read_extraction', { totalCentimes: 12000, vatCentimes: 2000 }, 'Total TTC'],
  ['document.verify_invoice', { arithmetic: { status: 'mismatch' } }, 'ne concordent pas'],
  ['finance.draft_follow_up', null, 'Aucune relance créée ni envoyée'],
] as const)('renders only safe facts and guidance for %s', async (tool, data, expected) => {
  const transport = fixtureTransport([fixture(mePermissions, [])], {
    'GET /v1/web/session': { status: 200, body: { state: 'signed_in', displayName: 'Samir' } },
  });
  const frame = (kind: string, body: object) => 'event: ' + kind + '\ndata: ' + JSON.stringify(body) + '\n\n';
  const text = (data ? frame('citation', { tool, recordRefs: [], rows: [{ ...data, description: 'PRIVATE OCR', route: '/unsafe' }] }) : '')
    + frame('result', { threadId: crypto.randomUUID(), state: data ? 'done' : 'blocked', code: data ? 'read_complete' : 'follow_up_handoff' });
  vi.stubGlobal('fetch', vi.fn().mockResolvedValue(new Response(text, { headers: { 'Content-Type': 'text/event-stream' } })));
  render(
    <SessionGate transport={transport} queryClient={createQueryClient()}>
      <MemoryRouter>
        <PermissionsProvider><AgentPanel threads={[]} onBack={vi.fn()} onLink={vi.fn()} /></PermissionsProvider>
      </MemoryRouter>
    </SessionGate>,
  );
  fireEvent.change(await screen.findByTestId('agent-message'), { target: { value: 'Vérifie les calculs de cette facture' } });
  fireEvent.click(screen.getByTestId('agent-send'));
  await waitFor(() => expect(screen.getByTestId('agent-turn')).toHaveTextContent(expected));
  expect(screen.getByTestId('agent-turn')).not.toHaveTextContent('PRIVATE OCR');
  expect(screen.queryByRole('link')).toBeNull();
});

for (const lang of ['fr', 'ar'] as const) {
  it.each([
    ['document_unavailable', 'montants de ce document', 'مبالغ هذه الوثيقة', '/a/inbox/boite'],
    ['manual_only', 'Vérifiez le document', 'راجع الوثيقة', '/a/inbox/boite'],
    ['supplier_not_found', 'fournisseur actif', 'مورّد نشط', '/a/achats/fournisseurs'],
  ] as const)('guides a blocked %s request to its own screen in ' + lang, async (code, fr, ar, path) => {
    await setLanguage(lang, document, '');
    const item = crypto.randomUUID();
    const transport = fixtureTransport([fixture(mePermissions, ['inbox.view', 'inbox.submit', 'purchases.view', 'partners.view'])], {
      'GET /v1/web/session': { status: 200, body: { state: 'signed_in', displayName: 'Samir' } },
    });
    const event = { threadId: crypto.randomUUID(), state: 'blocked', code };
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(new Response('event: result\ndata: ' + JSON.stringify(event) + '\n\n',
      { headers: { 'Content-Type': 'text/event-stream' } })));
    render(
      <SessionGate transport={transport} queryClient={createQueryClient()}>
        <MemoryRouter initialEntries={['/a/inbox/boite?item=' + item]}>
          <PermissionsProvider><AgentPanel threads={[]} onBack={vi.fn()} onLink={vi.fn()} /></PermissionsProvider>
        </MemoryRouter>
      </SessionGate>,
    );
    fireEvent.change(await screen.findByTestId('agent-message'), { target: { value: lang === 'fr' ? 'Lis les montants de ce document' : 'اقرأ مبالغ هذه الوثيقة' } });
    fireEvent.click(screen.getByTestId('agent-send'));
    await waitFor(() => expect(screen.getByRole('status')).toHaveTextContent(lang === 'fr' ? fr : ar));
    expect(await screen.findByRole('link')).toHaveAttribute('href', path === '/a/inbox/boite' ? path + '?item=' + item : path);
  });
}
