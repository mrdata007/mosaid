// Messages (database 1628): the list, a conversation, sending (and what happens when it fails), files, groups, monitoring,
// the bar's counter, the owner's switch, both languages.
import { mePermissions, teamChatSend, type OpDef } from '@erp/contract';
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { createMemoryRouter, RouterProvider } from 'react-router';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { appRoutes } from '../../../router';
import { createQueryClient } from '../../../api/query';
import { failure, fixture, fixtureTransport, type FixtureEntry } from '../../../api/transport';
import { SessionGate } from '../../../auth/SessionGate';
import { setLanguage } from '../../../i18n';
import { demoFixtures } from '../../fixtures';
import { CHATS, messagesServer, SALMA } from '../fixtures';
import { follows, textParts } from '../logic';

const USE = ['team_chat.use'];
const LIST = '/a/messages/discussions';

function open(path: string, { permissions = USE, server = messagesServer(), first = [] as FixtureEntry[], uploads = 200, sendAfter = Promise.resolve() } = {}) {
  const has = (op: OpDef) => first.some((f) => f.op === op);
  const transport = fixtureTransport(
    // a failure given first answers once, then the server
    [...first, ...server.entries, fixture(mePermissions, permissions), ...demoFixtures().filter((f) => f.op !== mePermissions && !has(f.op))],
    {
      'GET /v1/web/session': { status: 200, body: { state: 'signed_in', displayName: 'Samir Démo' } },
      'POST /v1/files': (body) => (uploads === 200
        ? { status: 200, body: { id: new URLSearchParams((body as { query: string }).query).get('id'), mime: 'application/pdf', bytes: 10 } }
        : { status: uploads, body: { code: 'quota_exceeded' } }),
    },
  );
  const answer = transport.post.bind(transport);
  transport.post = async (...args) => {
    if (args[0].endsWith(teamChatSend.name)) await sendAfter;
    return answer(...args);
  };
  const router = createMemoryRouter(appRoutes(), { initialEntries: [path] });
  const queryClient = createQueryClient();
  const rendered = render(<SessionGate transport={transport} queryClient={queryClient}><RouterProvider router={router} /></SessionGate>);
  return { ...rendered, router, queryClient, server, user: userEvent.setup(), calls: (name: string) => transport.calls.filter((c) => c.name === name) };
}

afterEach(async () => {
  vi.useRealTimers();
  await act(() => setLanguage('fr'));
});

describe('pieces', () => {
  it('only http(s) addresses become links, closing punctuation stays out', () => {
    expect(textParts('voir https://a.ma/x?y=1. ok')).toEqual([{ text: 'voir ' }, { text: 'https://a.ma/x?y=1', href: 'https://a.ma/x?y=1' }, { text: '. ok' }]);
    expect(textParts('javascript:alert(1) data:text/html,x')).toEqual([{ text: 'javascript:alert(1) data:text/html,x' }]);
    expect(textParts('')).toEqual([]);
  });

  it('a new day and a new author start a new block; the same author within five minutes does not', () => {
    const m = (authorId: string, at: string) => ({ authorId, at }) as Parameters<typeof follows>[1];
    expect(follows(undefined, m('a', '2026-12-27T10:00:00Z'))).toEqual({ newDay: true, sameAuthor: false });
    expect(follows(m('a', '2026-12-27T10:00:00Z'), m('a', '2026-12-27T10:04:00Z'))).toEqual({ newDay: false, sameAuthor: true });
    expect(follows(m('a', '2026-12-27T10:00:00Z'), m('a', '2026-12-27T10:06:00Z')).sameAuthor).toBe(false);
    expect(follows(m('a', '2026-12-26T23:58:00Z'), m('a', '2026-12-27T00:01:00Z'))).toEqual({ newDay: true, sameAuthor: false });
  });
});

describe('the list', () => {
  it('names, last words, unread, and who may read is said all the time', async () => {
    open(LIST);
    const salma = await screen.findByRole('link', { name: /Salma Bennis/ });
    expect(salma).toHaveTextContent('Tu peux valider avant midi ?');
    expect(salma).toHaveTextContent('2 messages non lus');
    expect(screen.getByRole('link', { name: /Livraisons Fès/ })).toHaveTextContent('Vous : شكرًا عمر');
    expect(screen.getByText(/La direction de votre société peut lire toutes les discussions, même les messages supprimés/)).toBeInTheDocument();
  });

  it('the first time: what to do, in place of an empty box', async () => {
    open(LIST, { server: messagesServer({ empty: true }) });
    expect(await screen.findByText('Aucune discussion')).toBeInTheDocument();
  });

  it('without the right (or the company switch) there is no app, no counter, no question to the server', async () => {
    const { calls } = open('/apps', { permissions: ['sales.view'] });
    await screen.findByRole('link', { name: 'Ouvrir Ventes' }).catch(() => undefined);
    expect(screen.queryByRole('link', { name: /Messages/ })).toBeNull();
    expect(calls('team_chat.state')).toHaveLength(0);
  });

  it('switched off while the screen is open: it says so', async () => {
    open(LIST, { server: messagesServer({ on: false }) });
    expect(await screen.findByText('Messages est désactivé')).toBeInTheDocument();
  });
});

describe('a conversation', () => {
  it('shows it oldest first, tells the server it is read, and sends with Entrée or the button', async () => {
    const { user, calls } = open(`${LIST}?c=${CHATS.salma}`);
    const thread = await screen.findByRole('region', { name: 'Messages de la discussion' });
    await within(thread).findByText('Tu peux valider avant midi ?');
    expect(thread.textContent!.indexOf('le client a confirmé')).toBeLessThan(thread.textContent!.indexOf('avant midi'));
    expect(within(thread).getByRole('link', { name: 'https://exemple.ma/plan' })).toHaveAttribute('rel', expect.stringContaining('noopener'));
    expect(within(thread).getByRole('link', { name: 'Ouvrir plan-chantier.pdf' })).toBeInTheDocument();
    await waitFor(() => expect(calls('team_chat.read').at(-1)?.input).toEqual({ chatId: CHATS.salma, seq: '4' }));
    await user.type(screen.getByRole('textbox', { name: 'Écrire un message' }), '  Oui, validé  ');
    await user.click(screen.getByRole('button', { name: 'Envoyer' }));
    expect(await within(thread).findByText('Oui, validé')).toBeInTheDocument();
    await waitFor(() => expect(within(thread).queryByText('Envoi en cours')).toBeNull());
    expect(within(thread).getAllByText('Oui, validé')).toHaveLength(1);
    expect(screen.getByRole('textbox', { name: 'Écrire un message' })).toHaveValue('');
    expect(screen.getByText('La direction peut lire cette discussion.')).toBeInTheDocument();
  });

  it('a message that did not go stays on screen; Renvoyer sends the same one, never a second', async () => {
    const { user, calls } = open(`${LIST}?c=${CHATS.salma}`, { first: [failure(teamChatSend, 503, 'busy')] });
    await user.type(await screen.findByRole('textbox', { name: 'Écrire un message' }), 'Important');
    await user.click(screen.getByRole('button', { name: 'Envoyer' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('Non envoyé.');
    await user.click(screen.getByRole('button', { name: 'Renvoyer' }));
    await waitFor(() => expect(screen.queryByRole('alert')).toBeNull());
    const sent = calls('team_chat.send').map((c) => (c.input as { clientEventId: string }).clientEventId);
    expect(sent).toHaveLength(2);
    expect(new Set(sent).size).toBe(1);
  });

  it('fails while the person is on another screen: they are told, the bar leads back to it, and it can be sent again', async () => {
    let answer = () => undefined as void;
    const { user, router, calls } = open(`${LIST}?c=${CHATS.salma}`, { first: [failure(teamChatSend, 503, 'busy')], sendAfter: new Promise<void>((r) => { answer = r; }) });
    await user.type(await screen.findByRole('textbox', { name: 'Écrire un message' }), 'Important');
    await user.click(screen.getByRole('button', { name: 'Envoyer' }));
    await act(() => router.navigate('/apps'));
    await waitFor(() => expect(screen.queryByRole('textbox', { name: 'Écrire un message' })).toBeNull());
    answer();
    expect(await screen.findByText('Un message n\'a pas été envoyé. Ouvrez Messages pour le renvoyer.')).toBeInTheDocument();
    await user.click(await screen.findByRole('link', { name: 'Messages : un message n\'a pas été envoyé' }));
    expect(router.state.location.search).toBe(`?c=${CHATS.salma}`);
    expect(await screen.findByRole('link', { name: /Salma Bennis.*Non envoyé/ })).toBeInTheDocument();
    await user.click(await screen.findByRole('button', { name: 'Renvoyer' }));
    await waitFor(() => expect(screen.queryByRole('alert')).toBeNull());
    expect(screen.queryByRole('link', { name: 'Messages : un message n\'a pas été envoyé' })).toBeNull();
    expect(new Set(calls('team_chat.send').map((c) => (c.input as { clientEventId: string }).clientEventId)).size).toBe(1);
  });

  it('a message still waiting when the session ends never leaves under the next person’s name', async () => {
    let answer = () => undefined as void;
    const { user, queryClient, calls } = open(`${LIST}?c=${CHATS.salma}`, { sendAfter: new Promise<void>((r) => { answer = r; }) });
    const box = await screen.findByRole('textbox', { name: 'Écrire un message' });
    for (const text of ['un', 'deux']) {
      await user.type(box, text);
      await user.click(screen.getByRole('button', { name: 'Envoyer' }));
    }
    act(() => queryClient.clear()); // what signing out does
    answer();
    await waitFor(() => expect(calls('team_chat.send')).toHaveLength(1));
    await new Promise((r) => setTimeout(r, 50));
    expect(calls('team_chat.send')).toHaveLength(1);
  });

  it('files: a PDF leaves with the message; a Word file is refused with what to do', async () => {
    const { user, calls } = open(`${LIST}?c=${CHATS.salma}`);
    await screen.findByRole('textbox', { name: 'Écrire un message' });
    const picker = screen.getByTestId('chat-files');
    fireEvent.change(picker, { target: { files: [new File(['x'], 'contrat.docx', { type: 'application/msword' })] } });
    expect(await screen.findByRole('alert')).toHaveTextContent('Envoyez une photo (JPEG, PNG, WebP) ou un PDF');
    fireEvent.change(picker, { target: { files: [new File(['%PDF'], 'devis.pdf', { type: 'application/pdf' })] } });
    expect(screen.getByRole('button', { name: 'Retirer devis.pdf' })).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Envoyer' }));
    expect(await screen.findByRole('link', { name: 'Ouvrir devis.pdf' })).toBeInTheDocument();
    expect((calls('POST /v1/files')[0]!.input as { query: string }).query).toMatch(/kind=chat$/);
  });

  it('a refused file: the whole message waits, nothing half-sent', async () => {
    const { user, calls } = open(`${LIST}?c=${CHATS.salma}`, { uploads: 409 });
    await screen.findByRole('textbox', { name: 'Écrire un message' });
    fireEvent.change(screen.getByTestId('chat-files'), { target: { files: [new File(['%PDF'], 'devis.pdf', { type: 'application/pdf' })] } });
    await user.click(screen.getByRole('button', { name: 'Envoyer' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('Non envoyé.');
    expect(calls('team_chat.send')).toHaveLength(0);
    await user.click(screen.getByRole('button', { name: 'Abandonner' }));
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it('a colleague writes: it appears by itself', async () => {
    const { server } = open(`${LIST}?c=${CHATS.salma}`);
    await screen.findByText('Tu peux valider avant midi ?', { selector: '.mo-msg-item__text' });
    server.receive(CHATS.salma, SALMA, 'Alors ?');
    expect(await screen.findByText('Alors ?', { selector: '.mo-msg-item__text' }, { timeout: 6000 })).toBeInTheDocument();
  }, 10_000);

  it('deletes one’s own recent message only, after a question', async () => {
    const { user, server } = open(`${LIST}?c=${CHATS.group}`);
    const button = await screen.findByRole('button', { name: 'Supprimer ce message' });
    await user.click(button);
    await user.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Supprimer ce message' }));
    expect(await screen.findByText('Message supprimé', { selector: '.mo-msg-item__gone' })).toBeInTheDocument();
    expect(server.chats.find((c) => c.id === CHATS.group)!.messages[1]!.deleted).toBe(true);
    expect(screen.queryByRole('button', { name: 'Supprimer ce message' })).toBeNull();
  });

  it('the other person has left: still readable, no box to write in', async () => {
    open(`${LIST}?c=${CHATS.old}`);
    expect(await screen.findByText(/ne fait plus partie de la société/)).toBeInTheDocument();
    expect(screen.queryByRole('textbox')).toBeNull();
  });
});

describe('new conversations and groups', () => {
  it('picks a colleague: the conversation opens', async () => {
    const { user, router } = open(LIST);
    await user.click(await screen.findByRole('button', { name: 'Nouveau message' }));
    await user.click(await within(screen.getByRole('dialog')).findByRole('button', { name: /عمر العلوي/ }));
    await waitFor(() => expect(router.state.location.search).toMatch(/^\?c=/));
    expect(await screen.findByText('Écrivez le premier message.')).toBeInTheDocument();
  });

  it('a group needs a name and somebody; then it is made once', async () => {
    const { user, calls } = open(LIST);
    await user.click(await screen.findByRole('button', { name: 'Nouveau groupe' }));
    const dialog = screen.getByRole('dialog');
    await user.click(within(dialog).getByRole('button', { name: 'Créer le groupe' }));
    expect(within(dialog).getByRole('alert')).toHaveTextContent('Donnez un nom au groupe.');
    await user.type(within(dialog).getByLabelText('Nom du groupe'), 'Dépôt');
    await user.click(await within(dialog).findByRole('checkbox', { name: 'Salma Bennis' }));
    await user.click(within(dialog).getByRole('button', { name: 'Créer le groupe' }));
    expect(await screen.findByRole('heading', { name: 'Dépôt' })).toBeInTheDocument();
    expect(calls('team_chat.group_create')).toHaveLength(1);
  });

  it('whoever runs it takes somebody out after a question; leaving goes back to the list', async () => {
    const { user, server, router } = open(`${LIST}?c=${CHATS.group}`);
    await user.click(await screen.findByRole('button', { name: 'Voir le groupe' }));
    await user.click(screen.getByRole('button', { name: 'Retirer عمر العلوي' }));
    await user.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Retirer' }));
    await waitFor(() => expect(server.chats.find((c) => c.id === CHATS.group)!.people).toHaveLength(2));
    await user.click(await screen.findByRole('button', { name: 'Quitter le groupe' }));
    await user.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Quitter le groupe' }));
    await waitFor(() => expect(router.state.location.search).toBe(''));
    await waitFor(() => expect(screen.queryByRole('link', { name: /Livraisons Fès/ })).toBeNull());
  });
});

describe('monitoring', () => {
  it('is not in the menu, nor behind its address, without the right', async () => {
    const { calls } = open('/a/messages/controle');
    await waitFor(() => expect(screen.queryByRole('heading', { name: 'Contrôle des messages' })).toBeNull());
    expect(calls('team_chat.monitor_list')).toHaveLength(0);
  });

  it('reads any conversation, deleted words too, never writes, and the log says who looked', async () => {
    const server = messagesServer();
    server.chats[0]!.messages[0]!.deleted = true;
    const { user, router } = open('/a/messages/controle', { permissions: [...USE, 'team_chat.monitor'], server });
    await user.click(await screen.findByRole('link', { name: /Salma Bennis/ }));
    const thread = await screen.findByRole('region', { name: 'Messages de la discussion' });
    expect(await within(thread).findByText('Supprimé par son auteur')).toBeInTheDocument();
    expect(within(thread).getByText('Bonjour Samir, le client a confirmé pour lundi.')).toBeInTheDocument();
    expect(screen.getByText(/Lecture seule/)).toBeInTheDocument();
    expect(screen.queryByRole('textbox', { name: 'Écrire un message' })).toBeNull();
    await act(() => router.navigate('/a/messages/journal'));
    expect(await screen.findByText('Samir Démo a ouvert : Samir Démo · Salma Bennis')).toBeInTheDocument();
  });
});

describe('around it', () => {
  it('the bar counts unread messages', async () => {
    open('/apps');
    expect(await screen.findByRole('link', { name: 'Messages : 2 non lus' })).toHaveAttribute('href', LIST);
  });

  it('in Arabic', async () => {
    await act(() => setLanguage('ar'));
    open(`${LIST}?c=${CHATS.group}`);
    expect(await screen.findByRole('textbox', { name: 'اكتبوا رسالة' })).toBeInTheDocument();
    expect(screen.getByText('3 أشخاص')).toBeInTheDocument();
    expect(screen.getByText('يمكن للإدارة قراءة هذه المحادثة.')).toBeInTheDocument();
  });
});
