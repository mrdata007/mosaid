// Chat on the work (1631), the screens: naming a colleague with @ in a note, the Notes tab, the bar's counter, what is read.
import { mePermissions, notesPost, type TeamChatWorkRowValue } from '@erp/contract';
import { act, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { createMemoryRouter, RouterProvider } from 'react-router';
import { afterEach, describe, expect, it } from 'vitest';
import { createQueryClient } from '../../../api/query';
import { fixture, fixtureTransport } from '../../../api/transport';
import { SessionGate } from '../../../auth/SessionGate';
import { setLanguage } from '../../../i18n';
import { appRoutes } from '../../../router';
import { PermissionsProvider, ShellConfigProvider } from '../../../shell/context';
import { Chatter } from '../../../views/chatter/Chatter';
import { mentionsIn } from '../../../views/chatter/mentions';
import { APPS } from '../../registry';
import { chatterServer } from '../../chatter-fixtures';
import { demoFixtures } from '../../fixtures';
import { folderId, foldersServer } from '../../marches/folders-fixtures';
import { messagesServer, OMAR, SALMA } from '../fixtures';

const QUOTE = '00000000-0000-4000-8000-000000000952';
const FOLDER = folderId(1);
const row = (over: Partial<TeamChatWorkRowValue>): TeamChatWorkRowValue =>
  ({ recordType: 'quote', recordId: QUOTE, label: 'S00042', lastAt: new Date().toISOString(), authorName: SALMA.displayName, body: '@Samir Démo tu valides ?', unread: 2, named: true, ...over });
const NOTES = [row({}), row({ recordType: 'marche_folder', recordId: FOLDER, label: 'École de Fès', body: 'Livraison lundi', unread: 1, named: false })];
const RIGHTS = ['team_chat.use', 'sales.view', 'contracts.view', 'tenders.view'];

function setup(what: string | 'quote', { rights = RIGHTS, notes = NOTES } = {}) {
  const server = messagesServer({ notes });
  const chatter = chatterServer();
  const mine = [fixture(mePermissions, rights), ...chatter.entries, ...server.entries, ...foldersServer()];
  const transport = fixtureTransport([...mine, ...demoFixtures().filter((f) => !mine.some((m) => m.op === f.op))], {
    'GET /v1/web/session': { status: 200, body: { state: 'signed_in', displayName: 'Samir Démo' } },
  });
  const client = createQueryClient();
  const router = createMemoryRouter(what === 'quote' ? [{ path: '*', element: <Chatter record={{ recordType: 'quote', recordId: QUOTE }} /> }] : appRoutes(), { initialEntries: [what === 'quote' ? '/' : what] });
  render(
    <SessionGate transport={transport} queryClient={client}>
      {what === 'quote' ? <ShellConfigProvider apps={APPS} views={{}}><PermissionsProvider><RouterProvider router={router} /></PermissionsProvider></ShellConfigProvider> : <RouterProvider router={router} />}
    </SessionGate>,
  );
  return { server, router, user: userEvent.setup(), calls: (name: string) => transport.calls.filter((c) => c.name === name).map((c) => c.input as Record<string, unknown>) };
}

afterEach(async () => {
  await act(() => setLanguage('fr'));
});

describe('naming a colleague in a note', () => {
  it('only the people whose name is still in the text are told', () => {
    expect(mentionsIn('@Salma Bennis ok', [SALMA, OMAR, SALMA])).toEqual([SALMA.userId]);
    expect(mentionsIn('Salma Bennis ok', [SALMA])).toEqual([]);
  });

  it('@ lists who may open the record; the choice goes in the text, and to the server', async () => {
    const { user, calls } = setup('quote');
    await user.click(await screen.findByRole('button', { name: 'Note' }));
    const box = screen.getByRole('textbox', { name: /note/i });
    await user.type(box, 'Bonjour @sal');
    const list = await screen.findByRole('listbox', { name: 'Collègues à prévenir' });
    expect(within(list).getAllByRole('option')).toHaveLength(1);
    await user.keyboard('{Enter}');
    expect(box).toHaveValue('Bonjour @Salma Bennis ');
    expect(screen.queryByRole('listbox')).toBeNull();
    await user.type(box, 'et @');
    await user.click(await screen.findByRole('option', { name: OMAR.displayName }));
    await user.click(screen.getByRole('button', { name: 'Publier' }));
    await waitFor(() => expect(calls(notesPost.name)).toHaveLength(1));
    expect(calls(notesPost.name)[0]).toMatchObject({ body: `Bonjour @Salma Bennis et @${OMAR.displayName}`, mentions: [SALMA.userId, OMAR.userId] });
  });

  it('an e-mail address opens no list, Escape closes it, and it stays closed for that text', async () => {
    const { user } = setup('quote');
    await user.click(await screen.findByRole('button', { name: 'Note' }));
    const box = screen.getByRole('textbox', { name: /note/i });
    await user.type(box, 'a@s');
    expect(screen.queryByRole('listbox')).toBeNull();
    await user.type(box, ' @s');
    await screen.findByRole('listbox');
    await user.keyboard('{Escape}');
    expect(screen.queryByRole('listbox')).toBeNull();
    expect(box).toHaveValue('a@s @s');
  });

  it('without Messages: notes as before, nothing asked', async () => {
    const { user, calls } = setup('quote', { rights: ['sales.view'] });
    await user.click(await screen.findByRole('button', { name: 'Note' }));
    await user.type(screen.getByRole('textbox', { name: /note/i }), '@s');
    expect(screen.queryByText(/Écrivez @/)).toBeNull();
    expect(calls('team_chat.work_people')).toEqual([]);
  });
});

describe('Messages › Notes', () => {
  it('who wrote, on what, named or not; the line opens the document at its notes', async () => {
    const { user } = setup('/a/messages/discussions');
    await user.click(await screen.findByRole('link', { name: /^Notes/ }));
    const quote = await screen.findByRole('link', { name: /Devis S00042/ });
    expect(quote).toHaveTextContent('Salma Bennis : @Samir Démo tu valides ?');
    expect(quote).toHaveTextContent('On vous a cité');
    expect(quote.getAttribute('href')).toMatch(new RegExp(`${QUOTE}.*#notes$`));
    const folder = screen.getByRole('link', { name: /Dossier École de Fès/ });
    expect(folder).toHaveAttribute('href', `/a/marches/dossiers?id=${FOLDER}&tab=notes#notes`);
    expect(folder).not.toHaveTextContent('On vous a cité');
  });

  it('empty, in words; Arabic', async () => {
    await act(() => setLanguage('ar'));
    setup('/a/messages/discussions?v=notes', { notes: [] });
    expect(await screen.findByText('لا توجد ملاحظات لكم')).toBeInTheDocument();
  });

  it('the bar counts messages and notes together', async () => {
    setup('/apps');
    expect(await screen.findByRole('link', { name: 'Messages : 5 non lus' })).toHaveAttribute('href', '/a/messages/discussions');
  });

  it('a folder opened on its notes marks them read', async () => {
    const { calls, server } = setup(`/a/marches/dossiers?id=${FOLDER}&tab=notes`);
    await waitFor(() => expect(calls('team_chat.work_read')).toContainEqual({ recordType: 'marche_folder', recordId: FOLDER }));
    expect(server.work[1]!.unread).toBe(0);
  });
});
