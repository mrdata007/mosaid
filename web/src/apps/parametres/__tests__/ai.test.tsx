// Audit S4: Paramètres › Assistants IA. Mes connexions IA (ai_connections.mine, any member) with "Couper la
// connexion" asked first and sent once (ai_connections.revoke_mine); Connexions IA and Journal IA (ai_log.view),
// read only. Without ai_log.view the two admin screens are neither in the menu nor reachable.
import { aiConnectionsList, aiConnectionsMine, aiConnectionsRevokeMine, aiToolCallsList, mePermissions, type OpOutput } from '@erp/contract';
import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { createMemoryRouter, RouterProvider } from 'react-router';
import { describe, expect, it } from 'vitest';
import { createQueryClient } from '../../../api/query';
import { failure, fixture, fixtureTransport, type FixtureEntry } from '../../../api/transport';
import { SessionGate } from '../../../auth/SessionGate';
import '../../../i18n';
import { appRoutes } from '../../../router';
import { ShellConfigProvider, type ViewRenderers } from '../../../shell/context';
import { FormView } from '../../../views/form/FormView';
import { ListView } from '../../../views/list/ListView';
import { companyServer } from '../../fixtures';
import { visibleMenu } from '../../registry';
import { assistantText, connectionState, logAssistantText, resultText } from '../ai';
import { PARAMETRES } from '../app';

const VIEWS: ViewRenderers = {
  list: (p) => <ListView {...p} />,
  form: (p) => (p.action.form && p.recordId ? <FormView def={p.action.form} recordId={p.recordId} /> : null),
};

type Conn = OpOutput<typeof aiConnectionsMine>[number];
const DEV = { claude: '11111111-1111-4111-8111-111111111111', gpt: '22222222-2222-4222-8222-222222222222', other: '33333333-3333-4333-8333-333333333333' } as const;
const ME = '44444444-4444-4444-8444-444444444444';
const conn = (deviceId: string, label: string, over: Partial<Conn> = {}): Conn => ({
  deviceId,
  label,
  userId: ME,
  displayName: 'Samir Démo',
  vendor: 'claude',
  clientName: 'Claude',
  scopes: ['mosaid.read'],
  createdAt: '2026-11-18T09:00:00.000Z',
  expiresAt: '2099-01-01T00:00:00.000Z',
  lastUsedAt: '2026-11-19T10:00:00.000Z',
  revokedAt: null,
  ...over,
});
const MINE: Conn[] = [conn(DEV.claude, 'Claude du bureau'), conn(DEV.gpt, 'ChatGPT ancien', { vendor: 'chatgpt', clientName: 'ChatGPT', revokedAt: '2026-11-19T12:00:00.000Z' })];
const ALL: Conn[] = [...MINE, conn(DEV.other, 'Claude de Nadia', { userId: '55555555-5555-4555-8555-555555555555', displayName: 'Nadia Fictive', scopes: ['mosaid.read', 'mosaid.draft'] })];
const LOG: OpOutput<typeof aiToolCallsList> = [
  {
    id: 9,
    at: '2026-11-19T10:00:00.000Z',
    userId: ME,
    displayName: 'Samir Démo',
    deviceId: DEV.claude,
    vendor: 'claude',
    clientName: 'Claude',
    event: 'tool_call',
    tool: 'list_invoices',
    ops: ['invoices.list'],
    argsSummary: null,
    result: 'ok',
    rowCount: 12,
    bytes: 900,
    durationMs: 40,
    createdId: null,
  },
  { id: 8, at: '2026-11-19T09:00:00.000Z', userId: ME, displayName: 'Samir Démo', deviceId: DEV.claude, vendor: 'claude', clientName: 'Claude', event: 'tool_call', tool: 'list_orders', ops: [], argsSummary: null, result: 'rate_limited', rowCount: null, bytes: null, durationMs: null, createdId: null },
  { id: 7, at: '2026-11-19T08:00:00.000Z', userId: ME, displayName: 'Samir Démo', deviceId: DEV.claude, vendor: 'claude', clientName: 'Claude', event: 'tool_call', tool: 'list_items', ops: [], argsSummary: null, result: 'some_new_code', rowCount: null, bytes: null, durationMs: null, createdId: null },
];

function renderAt(path: string, opts: { permissions?: string[]; first?: FixtureEntry[] } = {}) {
  const transport = fixtureTransport(
    [
      ...(opts.first ?? []),
      fixture(mePermissions, opts.permissions ?? []),
      ...companyServer(),
      fixture(aiConnectionsMine, MINE),
      fixture(aiConnectionsList, ALL),
      fixture(aiToolCallsList, LOG),
      fixture(aiConnectionsRevokeMine, { ok: true }),
    ],
    { 'GET /v1/web/session': { status: 200, body: { state: 'signed_in', displayName: 'Samir Démo' } } },
  );
  const router = createMemoryRouter(appRoutes(), { initialEntries: [path] });
  render(
    <SessionGate transport={transport} queryClient={createQueryClient()}>
      <ShellConfigProvider views={VIEWS}>
        <RouterProvider router={router} />
      </ShellConfigProvider>
    </SessionGate>,
  );
  return { router, user: userEvent.setup(), calls: (name: string) => transport.calls.filter((c) => c.name === name) };
}

describe('S4 rules', () => {
  it('a connection is cut, past its end or live; the assistant says its vendor and client', () => {
    const now = Date.parse('2026-11-20T00:00:00Z');
    expect(connectionState({ revokedAt: '2026-11-19T00:00:00Z', expiresAt: '2099-01-01T00:00:00Z' }, now)).toBe('revoked');
    expect(connectionState({ revokedAt: null, expiresAt: '2026-11-19T00:00:00Z' }, now)).toBe('expired');
    expect(connectionState({ revokedAt: null, expiresAt: '2026-12-01T00:00:00Z' }, now)).toBe('active');
    expect(connectionState({ revokedAt: null, expiresAt: '' }, now)).toBe('expired');
    expect(connectionState({ revokedAt: null, expiresAt: 'jamais' }, now)).toBe('expired');
    expect(assistantText({ vendor: 'claude', clientName: 'Claude' })).toBe('Claude');
    expect(assistantText({ vendor: 'claude', clientName: 'Claude Desktop' })).toBe('Claude (Claude Desktop)');
    expect(assistantText({ vendor: 'inspector', clientName: 'x' })).toBe('MCP Inspector (x)');
    expect(logAssistantText({ vendor: 'chatgpt', clientName: null })).toBe('ChatGPT');
    expect(logAssistantText({ vendor: 'other_ai', clientName: null })).toBe('other_ai');
    expect(logAssistantText({ vendor: null, clientName: 'Outil' })).toBe('Outil');
    expect(resultText('ok')).toBe('Réussi');
    expect(resultText('rate_limited')).toBe('Limite atteinte');
    expect(resultText('weird_code')).toBe('weird_code');
  });

  it('every member has Mes connexions IA; the company list and the log need ai_log.view', () => {
    const menu = (granted: string[]) => JSON.stringify(visibleMenu(PARAMETRES, new Set(granted)));
    expect(menu([])).toContain('"mes-connexions-ia"');
    expect(menu([])).not.toMatch(/"connexions-ia"|"journal-ia"/);
    expect(menu(['ai_log.view'])).toContain('"connexions-ia"');
    expect(menu(['ai_log.view'])).toContain('"journal-ia"');
  });
});

describe('S4 Mes connexions IA', () => {
  it('lists my connections; Couper la connexion asks first, Garder sends nothing, confirming sends once', async () => {
    const { user, calls } = renderAt('/a/parametres/mes-connexions-ia');
    expect(await screen.findByText('Claude du bureau')).toBeInTheDocument();
    expect(screen.getByText('ChatGPT ancien')).toBeInTheDocument();
    expect(screen.getByText('Coupée')).toBeInTheDocument();
    expect(calls(aiConnectionsList.name)).toHaveLength(0);
    await user.click(screen.getByText('Claude du bureau'));
    await user.click(await screen.findByRole('button', { name: 'Couper la connexion' }));
    let dialog = await screen.findByRole('dialog', { name: 'Couper la connexion IA' });
    expect(dialog).toHaveTextContent('Claude du bureau');
    await user.click(within(dialog).getByRole('button', { name: 'Garder' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(calls(aiConnectionsRevokeMine.name)).toHaveLength(0);
    await user.click(screen.getByRole('button', { name: 'Couper la connexion' }));
    dialog = await screen.findByRole('dialog', { name: 'Couper la connexion IA' });
    await user.click(within(dialog).getByRole('button', { name: 'Couper la connexion' }));
    expect(await screen.findByText('Connexion coupée')).toBeInTheDocument();
    expect(calls(aiConnectionsRevokeMine.name).map((c) => c.input)).toEqual([{ deviceId: DEV.claude }]);
  });

  it("another person's connection id: not among mine, no button", async () => {
    const { calls } = renderAt(`/a/parametres/mes-connexions-ia/${DEV.other}`);
    // the record is looked up in ai_connections.mine only: absent there, the form's not-found page
    await waitFor(() => expect(document.querySelector('.o-form-view .o-state--empty')).not.toBeNull());
    expect(calls(aiConnectionsList.name)).toHaveLength(0);
    expect(screen.queryByText('Claude de Nadia')).toBeNull();
    expect(screen.queryByRole('button', { name: 'Couper la connexion' })).toBeNull();
  });

  it('the shop phone is refused: said plainly, sent once', async () => {
    const { user, calls } = renderAt('/a/parametres/mes-connexions-ia', { first: [failure(aiConnectionsRevokeMine, 403, 'forbidden_role')] });
    await user.click(await screen.findByText('Claude du bureau'));
    await user.click(await screen.findByRole('button', { name: 'Couper la connexion' }));
    const dialog = await screen.findByRole('dialog', { name: 'Couper la connexion IA' });
    expect(dialog).toHaveTextContent('ne pourra plus accéder à vos données');
    await user.click(within(dialog).getByRole('button', { name: 'Couper la connexion' }));
    expect(await screen.findByText(/ne peut pas couper de connexion IA/)).toBeInTheDocument();
    expect(calls(aiConnectionsRevokeMine.name)).toHaveLength(1);
  });

  it('a connection already cut has no button', async () => {
    renderAt(`/a/parametres/mes-connexions-ia/${DEV.gpt}`);
    expect(await screen.findByText(/Cette connexion est coupée/)).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Couper la connexion' })).toBeNull();
  });

  it('none: the empty list', async () => {
    renderAt('/a/parametres/mes-connexions-ia', { first: [fixture(aiConnectionsMine, [])] });
    expect(await screen.findByText('Aucun enregistrement trouvé')).toBeInTheDocument();
  });

  it('refused by the server: the error state, no rows', async () => {
    renderAt('/a/parametres/mes-connexions-ia', { first: [failure(aiConnectionsMine, 403, 'forbidden_role')] });
    expect(await screen.findByRole('alert')).toBeInTheDocument();
    expect(screen.queryByText('Claude du bureau')).toBeNull();
  });
});

describe('S4 Connexions IA and Journal IA (ai_log.view)', () => {
  it('every connection of the company with its person, read only', async () => {
    const { user, router } = renderAt('/a/parametres/connexions-ia', { permissions: ['ai_log.view'] });
    expect(await screen.findByText('Claude de Nadia')).toBeInTheDocument();
    expect(screen.getByText('Nadia Fictive')).toBeInTheDocument();
    await user.click(screen.getByText('Claude de Nadia'));
    expect(router.state.location.pathname).toBe('/a/parametres/connexions-ia');
    expect(screen.queryByRole('button', { name: 'Couper la connexion' })).toBeNull();
  });

  it('the log: who, the tool, the result; limit 200 asked', async () => {
    const { calls } = renderAt('/a/parametres/journal-ia', { permissions: ['ai_log.view'] });
    expect(await screen.findByText('list_invoices')).toBeInTheDocument();
    expect(screen.getAllByText("Appel d'outil")).toHaveLength(3);
    expect(screen.getByText('Réussi')).toBeInTheDocument();
    expect(screen.getByText('Limite atteinte')).toBeInTheDocument();
    expect(screen.getByText('some_new_code')).toBeInTheDocument();
    expect(calls(aiToolCallsList.name)[0]!.input).toEqual({ limit: 200, before: null });
  });

  it('without ai_log.view both screens are refused and their ops never called', async () => {
    const { calls } = renderAt('/a/parametres/journal-ia');
    await waitFor(() => expect(document.querySelector('[data-no-access]')).not.toBeNull());
    expect(calls(aiToolCallsList.name)).toHaveLength(0);
  });

  it('without ai_log.view Connexions IA is refused', async () => {
    const { calls } = renderAt('/a/parametres/connexions-ia');
    await waitFor(() => expect(document.querySelector('[data-no-access]')).not.toBeNull());
    expect(calls(aiConnectionsList.name)).toHaveLength(0);
  });
});
