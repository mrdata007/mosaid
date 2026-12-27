// The WhatsApp inbox screens: badge, list, conversation of every kind, closed window, refused and uncertain messages,
// typed text never lost, one send per click, refresh only while somebody is there. Invented people and numbers.
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { I18nextProvider } from 'react-i18next';
import { MemoryRouter } from 'react-router';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import ar from '../../i18n/ar/admin-whatsapp.json';
import fr from '../../i18n/fr/admin-whatsapp.json';
import { adminI18n } from '../i18n';
import { AdminSessionProvider } from '../session';
import { AdminApp } from '../AdminApp';
import { mergeShown, reasonOf, type WaMessage } from '../whatsapp/model';
import { COMPANY_ID, fail, fakeServer, ok, renderAdmin, sessionAs, type Handler } from './kit';

const A = 'aaaaaaaa-0000-4000-8000-000000000001';
const B = 'aaaaaaaa-0000-4000-8000-000000000002';
const PHONE = '+212600000001';
let n = 0;
const msg = (over: Partial<WaMessage> = {}): WaMessage => {
  n++;
  const at = new Date(Date.now() - 3_600_000 + n * 1000).toISOString();
  return {
    id: `bbbbbbbb-0000-4000-8000-${String(n).padStart(12, '0')}`,
    direction: 'in',
    kind: 'text',
    body: 'Bonjour',
    status: null,
    errorCode: null,
    staffName: null,
    at,
    createdAt: at.replace('Z', '000Z'),
    media: null,
    ...over,
  };
};
const ours = (over: Partial<WaMessage>): WaMessage => msg({ direction: 'staff', staffName: 'Ali', status: 'sent', ...over });
const thread = (messages: WaMessage[], over: Record<string, unknown> = {}) => ({
  id: A,
  name: 'Contact Exemple',
  phone: PHONE,
  companies: [],
  botPaused: false,
  unread: 0,
  // as the server: the last incoming message that is not a reaction nor a change of number
  answersId: messages.filter((m) => m.direction === 'in' && m.kind !== 'reaction' && m.body !== 'number_changed').at(-1)?.id ?? null,
  reachable: true,
  replyUntil: new Date(Date.now() + 20 * 3_600_000).toISOString(),
  older: false,
  messages,
  ...over,
});
const row = (over: Record<string, unknown> = {}) => ({
  id: A,
  name: 'Contact Exemple',
  phone: PHONE,
  companies: [],
  lastMessageAt: new Date().toISOString(),
  unread: 0,
  preview: { direction: 'in', kind: 'text', body: 'Bonjour', status: null },
  ...over,
});
const routes = (over: Record<string, Handler[]> = {}): Record<string, Handler[]> => ({
  'GET /session': [sessionAs('exploitation')],
  'GET /whatsapp/unread': [ok({ unread: 0 })],
  'GET /whatsapp/conversations': [ok({ total: 1, rows: [row()] })],
  [`GET /whatsapp/conversations/${A}`]: [ok(thread([msg()]))],
  [`POST /whatsapp/conversations/${A}/read`]: [ok({ ok: true })],
  ...over,
});
const box = () => screen.findByRole('textbox', { name: 'Votre réponse' });
const count = (calls: { method: string; path: string }[], key: string) => calls.filter((c) => `${c.method} ${c.path}` === key).length;

beforeEach(() => {
  n = 0;
  // a fixed morning: the messages of the last hour are today's, whatever the hour the test runs at
  vi.setSystemTime(new Date('2026-12-24T10:00:00Z'));
  URL.createObjectURL = vi.fn(() => 'blob:test');
  URL.revokeObjectURL = vi.fn();
});
afterEach(async () => {
  vi.useRealTimers();
  await adminI18n.changeLanguage('fr');
});

describe('menu', () => {
  it('« WhatsApp » with the number of unread conversations; « Modules » is behind « Plus »; still seven entries', async () => {
    const { user } = renderAdmin(routes({ 'GET /whatsapp/unread': [ok({ unread: 3 })] }), '/whatsapp');
    expect(await screen.findByRole('link', { name: 'WhatsApp, conversations non lues : 3' })).toHaveAttribute('href', '/whatsapp');
    const entries = [...document.querySelectorAll('.mo-adm-sections > li')].map((li) => li.textContent);
    expect(entries).toHaveLength(7);
    expect(entries.slice(3, 6)).toEqual(['Entreprises', 'WhatsApp3', 'Diagnostics']);
    expect(screen.queryByRole('link', { name: 'Modules' })).toBeNull();
    await user.click(screen.getByRole('button', { name: 'Plus' }));
    expect(screen.getByRole('menuitem', { name: 'Modules' })).toHaveAttribute('href', '/modules');
    // the phone's menu button says it too
    expect(screen.getByRole('button', { name: "Menu de l'administration, conversations WhatsApp non lues : 3" })).toBeInTheDocument();
  });

  it('role lecture: no entry, no page, nothing asked', async () => {
    const { calls } = renderAdmin(routes({ 'GET /session': [sessionAs('lecture')] }), `/whatsapp/${A}`);
    expect(await screen.findByRole('link', { name: 'Aperçu' })).toBeInTheDocument();
    expect(screen.queryByText('WhatsApp')).toBeNull();
    expect(calls.filter((c) => c.path.startsWith('/whatsapp'))).toEqual([]);
  });
});

describe('list', () => {
  it('name, else phone, else « Contact WhatsApp »; company, one-line preview, unread count; « Non lus » asks again', async () => {
    const rows = [
      row({ unread: 2, companies: [{ id: COMPANY_ID, name: 'Menuiserie Exemple' }] }),
      row({ id: B, name: null, preview: { direction: 'staff', kind: 'text', body: 'Oui,\nbien sûr', status: 'read' } }),
      row({ id: 'aaaaaaaa-0000-4000-8000-000000000003', name: null, phone: null, preview: { direction: 'in', kind: 'audio', body: null, status: null } }),
      row({ id: 'aaaaaaaa-0000-4000-8000-000000000004', name: 'Bot', preview: { direction: 'bot', kind: 'text', body: 'Nos tarifs', status: 'sent' } }),
      row({ id: 'aaaaaaaa-0000-4000-8000-000000000005', name: 'Raté', preview: { direction: 'staff', kind: 'text', body: 'Allô', status: 'failed' } }),
    ];
    const { user, calls } = renderAdmin(routes({ 'GET /whatsapp/conversations': [(_b, q) => ok(q.get('filter') === 'unread' ? { total: 0, rows: [] } : { total: 5, rows })] }), '/whatsapp');
    const list = await screen.findByRole('region', { name: 'Conversations WhatsApp' });
    const items = await within(list).findAllByRole('listitem');
    expect(items[0]).toHaveTextContent('Contact Exemple');
    expect(items[0]).toHaveTextContent('Menuiserie Exemple');
    expect(items[0]).toHaveTextContent('Non lus : 2');
    expect(items[1]).toHaveTextContent(PHONE);
    expect(items[1]).toHaveTextContent('Vous : Oui, bien sûr');
    expect(items[2]).toHaveTextContent('Contact WhatsApp');
    expect(items[2]).toHaveTextContent('Message vocal');
    expect(items[3]).toHaveTextContent('Réponse auto : Nos tarifs');
    expect(items[4]).toHaveTextContent('Non envoyé · Allô');
    expect(screen.getByText('Choisissez une conversation.')).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Non lus' }));
    expect(await screen.findByText('Tout est lu.')).toBeInTheDocument();
    expect(calls.some((c) => c.path === '/whatsapp/conversations' && c.query.get('filter') === 'unread')).toBe(true);
  });

  it('empty and error states', async () => {
    const { user } = renderAdmin(routes({ 'GET /whatsapp/conversations': [fail(500, 'internal'), ok({ total: 0, rows: [] })] }), '/whatsapp');
    await user.click(await screen.findByRole('button', { name: /réessayer/i }));
    expect(await screen.findByText('Aucun message pour le moment.')).toBeInTheDocument();
  });
});

describe('conversation', () => {
  it('every kind of message, as plain text; ours with their state; the last message shown is marked read', async () => {
    const file = (over: object) => ({ status: 'stored', reason: null, mime: 'image/jpeg', fileName: null, bytes: 2048, ...over }) as WaMessage['media'];
    const list = [
      msg({ body: 'Voir https://exemple.test <b>gras</b>' }),
      msg({ kind: 'button', body: 'Tarifs' }),
      msg({ kind: 'image', body: 'la façade', media: file({}) }),
      msg({ kind: 'audio', body: null, media: file({ mime: 'audio/ogg' }) }),
      msg({ kind: 'document', body: null, media: file({ mime: 'application/pdf', fileName: 'plan.pdf' }) }),
      msg({ kind: 'image', body: null, media: file({ status: 'expired', mime: null, bytes: null }) }),
      msg({ kind: 'document', body: null, media: file({ status: 'refused', reason: 'virus' }) }),
      msg({ kind: 'video', body: null }),
      msg({ kind: 'location', body: '33.5,-7.6 Dépôt' }),
      msg({ kind: 'contacts', body: 'Autre Exemple : +212600000009' }),
      msg({ kind: 'reaction', body: '👍' }),
      msg({ kind: 'company_document', body: 'passed' }),
      msg({ kind: 'other', body: 'number_changed' }),
      msg({ kind: 'other', body: null }),
      msg({ direction: 'bot', status: 'delivered', body: 'Bienvenue' }),
      ours({ body: 'Un', status: 'queued' }),
      ours({ body: 'Deux', status: 'read' }),
    ];
    const { calls } = renderAdmin(
      routes({
        [`GET /whatsapp/conversations/${A}`]: [ok(thread(list, { unread: 3, companies: [{ id: COMPANY_ID, name: 'Menuiserie Exemple' }] }))],
        [`GET /whatsapp/messages/${list[2]!.id}/file`]: [ok(new Blob(['x']))],
        [`GET /whatsapp/messages/${list[3]!.id}/file`]: [ok(new Blob(['x']))],
      }),
      `/whatsapp/${A}`,
    );
    expect(await screen.findByText('Voir https://exemple.test <b>gras</b>')).toHaveAttribute('dir', 'auto');
    const pane = screen.getAllByRole('region', { name: 'Messages' })[0]!;
    expect(within(pane).queryByRole('link', { name: /exemple\.test/ })).toBeNull();
    for (const text of ['A choisi : Tarifs', 'la façade', 'plan.pdf', 'Dépôt', '33.5, -7.6', 'Autre Exemple : +212600000009', 'A réagi : 👍', 'Bienvenue', 'Réponse automatique', 'Ce contact a changé de numéro WhatsApp.', "Message d'un type que cette boîte n'affiche pas.", 'Document envoyé à son entreprise dans Mosaid. Il n\'est pas visible ici.', "En cours d'envoi", 'Reçu', 'Lu', "Aujourd'hui"]) {
      expect(within(pane).getAllByText(text).length, text).toBeGreaterThan(0);
    }
    expect(pane).toHaveTextContent('Fichier supprimé après 90 jours');
    expect(pane).toHaveTextContent('Fichier refusé : un virus a été détecté.');
    expect(await screen.findByRole('button', { name: 'Ouvrir la photo en grand' })).toBeInTheDocument();
    await waitFor(() => expect(document.querySelector('audio')).toHaveAttribute('controls'));
    expect(screen.getByRole('link', { name: PHONE })).toHaveAttribute('href', `tel:${PHONE}`);
    expect(screen.getByRole('link', { name: 'Menuiserie Exemple' })).toHaveAttribute('href', `/entreprises/${COMPANY_ID}`);
    expect(screen.queryByRole('button', { name: 'Supprimer la conversation' })).toBeNull(); // admin only
    await waitFor(() => expect(calls.find((c) => c.path.endsWith('/read'))?.body).toEqual({ upTo: list.at(-1)!.createdAt }));
  });

  it('older messages on request, above, once', async () => {
    const [old, recent] = [msg({ body: 'ancien' }), msg({ body: 'récent' })];
    const { user, calls } = renderAdmin(
      routes({ [`GET /whatsapp/conversations/${A}`]: [(_b, q) => ok(q.get('before') ? thread([old]) : thread([recent], { older: true }))] }),
      `/whatsapp/${A}`,
    );
    await user.click(await screen.findByRole('button', { name: 'Afficher les messages plus anciens' }));
    expect(await screen.findByText('ancien')).toBeInTheDocument();
    expect(calls.some((c) => c.query.get('before') === recent.id)).toBe(true);
    expect(screen.queryByRole('button', { name: 'Afficher les messages plus anciens' })).toBeNull();
  });

  it('window closed: no box; a call or one\'s own WhatsApp; without a number it says so', async () => {
    renderAdmin(routes({ [`GET /whatsapp/conversations/${A}`]: [ok(thread([msg(), ours({ status: 'failed', errorCode: 'meta_1' })], { replyUntil: null }))] }), `/whatsapp/${A}`);
    expect(await screen.findByText("Plus de 24 h depuis son dernier message : WhatsApp n'accepte plus de réponse ici.")).toBeInTheDocument();
    expect(screen.queryByRole('textbox')).toBeNull();
    expect(screen.queryByRole('button', { name: 'Reprendre le texte' })).toBeNull();
    expect(screen.getByRole('link', { name: 'Appeler' })).toHaveAttribute('href', `tel:${PHONE}`);
    expect(screen.getByRole('link', { name: 'Écrire depuis mon WhatsApp' })).toHaveAttribute('href', 'https://wa.me/212600000001');
  });

  it('window closed without a number', async () => {
    renderAdmin(routes({ [`GET /whatsapp/conversations/${A}`]: [ok(thread([msg()], { replyUntil: null, phone: null, name: null }))] }), `/whatsapp/${A}`);
    expect(await screen.findByText("Ce contact n'a pas partagé son numéro.")).toBeInTheDocument();
    expect(screen.queryByRole('link', { name: 'Appeler' })).toBeNull();
    expect(screen.getByRole('heading', { name: 'Contact WhatsApp' })).toBeInTheDocument();
  });

  it('nothing left to reach the person: it says so, no box, no call', async () => {
    const waiting = ours({ body: 'En attente', status: 'failed', errorCode: 'no_address' });
    renderAdmin(routes({ [`GET /whatsapp/conversations/${A}`]: [ok(thread([msg(), waiting], { replyUntil: null, phone: null, reachable: false }))] }), `/whatsapp/${A}`);
    expect(await screen.findAllByText("Ce contact a changé de numéro : vous pourrez répondre quand il écrira de nouveau.")).toHaveLength(2);
    expect(screen.queryByText(/Plus de 24 h/)).toBeNull();
    expect(screen.queryByRole('button', { name: 'Reprendre le texte' })).toBeNull();
    expect(screen.queryByRole('textbox', { name: 'Votre réponse' })).toBeNull();
    expect(screen.queryByRole('link', { name: 'Appeler' })).toBeNull();
  });

  it("WhatsApp's *bold* is bold, as text; other stars stay", async () => {
    renderAdmin(
      routes({
        'GET /whatsapp/conversations': [ok({ total: 1, rows: [row({ preview: { direction: 'bot', kind: 'text', body: '*Mosaid* bonjour', status: 'sent' } })] })],
        [`GET /whatsapp/conversations/${A}`]: [ok(thread([msg({ body: '*Gras* et *<b>deux mots</b>*, 5*3*2, * rien *' })]))],
      }),
      `/whatsapp/${A}`,
    );
    const p = (await screen.findByText('Gras')).closest('p')!;
    expect([...p.querySelectorAll('strong')].map((x) => x.textContent)).toEqual(['Gras', '<b>deux mots</b>']);
    expect(p).toHaveTextContent('Gras et <b>deux mots</b>, 5*3*2, * rien *');
    expect(screen.getByText('Mosaid bonjour')).toBeInTheDocument();
  });

  it('narrow: the switch and the deletion are behind « Plus d\'actions »', async () => {
    vi.stubGlobal('matchMedia', (q: string) => ({ matches: q === '(width < 68em)', addEventListener() {}, removeEventListener() {} }));
    try {
      const { user, calls } = renderAdmin(
        routes({
          'GET /session': [sessionAs('admin')],
          [`GET /whatsapp/conversations/${A}`]: [ok(thread([msg()])), ok(thread([msg()], { botPaused: true }))],
          [`POST /whatsapp/conversations/${A}/bot`]: [ok({ data: { conversationId: A, paused: true } })],
        }),
        `/whatsapp/${A}`,
      );
      const more = await screen.findByRole('button', { name: "Plus d'actions" });
      expect(screen.queryByRole('button', { name: 'Supprimer la conversation' })).toBeNull();
      await user.click(more);
      const sw = screen.getByRole('menuitemcheckbox', { name: /Réponses automatiques/ });
      expect(sw).toHaveAttribute('aria-checked', 'true');
      await user.click(sw);
      await waitFor(() => expect(screen.getByRole('menuitemcheckbox')).toHaveAttribute('aria-checked', 'false'));
      expect(calls.find((c) => c.path.endsWith('/bot'))!.body).toEqual({ clientEventId: expect.any(String), paused: true });
      await user.click(screen.getByRole('menuitem', { name: 'Supprimer la conversation' }));
      expect(await screen.findByRole('dialog', { name: 'Supprimer la conversation avec Contact Exemple' })).toBeInTheDocument();
      expect(screen.queryByRole('menu')).toBeNull();
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it('an answer names the last incoming message on screen, and keeps it when the same send is asked again', async () => {
    const [first, last, newer] = [msg({ body: 'Un' }), msg({ body: 'Deux' }), msg({ body: 'Trois' })];
    const around = [first, last, ours({ body: 'Déjà' }), msg({ kind: 'reaction', body: '👍' }), msg({ kind: 'other', body: 'number_changed' })];
    const { user, calls } = renderAdmin(
      routes({
        [`GET /whatsapp/conversations/${A}`]: [ok(thread(around)), ok(thread([...around, newer]))],
        [`POST /whatsapp/conversations/${A}/reply`]: [fail(500, 'internal'), ok({ data: { conversationId: A, messageId: B } })],
      }),
      `/whatsapp/${A}`,
    );
    const bodies = () => calls.filter((c) => c.path.endsWith('/reply')).map((c) => c.body as { answersId: string; text: string });
    await user.type(await box(), 'Bonjour');
    await user.click(screen.getByRole('button', { name: 'Envoyer' }));
    expect(await screen.findByText('Trois')).toBeInTheDocument();
    await user.click(await screen.findByRole('button', { name: 'Envoyer' }));
    await waitFor(async () => expect(await box()).toHaveValue(''));
    await user.type(await box(), 'Suite');
    await user.click(screen.getByRole('button', { name: 'Envoyer' }));
    await waitFor(() => expect(bodies().map((b) => [b.text, b.answersId])).toEqual([['Bonjour', last.id], ['Bonjour', last.id], ['Suite', newer.id]]));
  });

  it('not sent: the reason and « Reprendre le texte », back in the box and nothing sent before « Envoyer »; uncertain: said in words', async () => {
    const [bad, maybe] = [ours({ body: 'Raté', status: 'failed', errorCode: 'meta_131026' }), ours({ body: 'Peut-être', status: 'unknown' })];
    const { user, calls } = renderAdmin(
      routes({
        [`GET /whatsapp/conversations/${A}`]: [ok(thread([msg(), bad, maybe]))],
        [`POST /whatsapp/conversations/${A}/reply`]: [ok({ data: { conversationId: A, messageId: B } })],
      }),
      `/whatsapp/${A}`,
    );
    expect(await screen.findByText('Ce contact ne peut pas recevoir ce message sur WhatsApp.')).toBeInTheDocument();
    expect(screen.getByText("La connexion a coupé pendant l'envoi : le client l'a peut-être reçu.")).toBeInTheDocument();
    expect(screen.getByText('Envoi incertain')).toBeInTheDocument();
    const back = () => screen.getAllByRole('button', { name: 'Reprendre le texte' });
    const sent = () => calls.filter((c) => c.path.endsWith('/reply'));
    await user.click(back()[0]!);
    const field = (await box()) as HTMLTextAreaElement;
    expect(field).toHaveValue('Raté');
    expect(field).toHaveFocus();
    expect(field.selectionStart).toBe(4);
    // what is typed stays, the text comes after it
    await user.click(back()[1]!);
    expect(field).toHaveValue('Raté\nPeut-être');
    expect(field.selectionStart).toBe(field.value.length);
    expect(sent()).toHaveLength(0);
    await user.click(screen.getByRole('button', { name: 'Envoyer' }));
    await waitFor(() => expect(field).toHaveValue(''));
    expect(sent().map((c) => c.body)).toEqual([{ clientEventId: expect.any(String), answersId: expect.any(String), text: 'Raté\nPeut-être' }]);
    // the failed answer stays, marked
    expect(screen.getByText('Ce contact ne peut pas recevoir ce message sur WhatsApp.')).toBeInTheDocument();
    expect(back()).toHaveLength(2);
  });

  it('automatic answers: the switch', async () => {
    const { user, calls } = renderAdmin(
      routes({
        [`GET /whatsapp/conversations/${A}`]: [ok(thread([msg()])), ok(thread([msg()], { botPaused: true }))],
        [`POST /whatsapp/conversations/${A}/bot`]: [ok({ data: { conversationId: A, paused: true } })],
      }),
      `/whatsapp/${A}`,
    );
    const sw = await screen.findByRole('switch', { name: /Réponses automatiques/ });
    expect(sw).toBeChecked();
    await user.click(sw);
    await waitFor(() => expect(screen.getByRole('switch')).not.toBeChecked());
    expect(calls.find((c) => c.path.endsWith('/bot'))!.body).toEqual({ clientEventId: expect.any(String), paused: true });
  });

  it('delete: admin, with a reason, then back to the list', async () => {
    const { user, calls } = renderAdmin(
      routes({ 'GET /session': [sessionAs('admin')], [`POST /whatsapp/conversations/${A}/delete`]: [ok({ data: { conversationId: A } })] }),
      `/whatsapp/${A}`,
    );
    await user.click(await screen.findByRole('button', { name: 'Supprimer la conversation' }));
    const dialog = await screen.findByRole('dialog', { name: 'Supprimer la conversation avec Contact Exemple' });
    expect(dialog).toHaveTextContent('supprimés pour toujours');
    fireEvent.change(within(dialog).getByRole('textbox'), { target: { value: 'la personne le demande' } });
    await user.click(within(dialog).getByRole('button', { name: 'Continuer' }));
    expect(await screen.findByText('Choisissez une conversation.')).toBeInTheDocument();
    expect(calls.find((c) => c.path.endsWith('/delete'))!.body).toEqual({ clientEventId: expect.any(String), reason: 'la personne le demande' });
  });
});

describe('the answer', () => {
  it('typed text stays while the page refreshes, when another conversation opens and after a refusal', async () => {
    const { user } = renderAdmin(
      routes({
        'GET /whatsapp/conversations': [ok({ total: 2, rows: [row(), row({ id: B, name: 'Autre Contact' })] })],
        [`GET /whatsapp/conversations/${B}`]: [ok(thread([msg()], { id: B, name: 'Autre Contact' }))],
        [`POST /whatsapp/conversations/${A}/reply`]: [fail(409, 'window_closed')],
      }),
      `/whatsapp/${A}`,
    );
    await user.type(await box(), 'Bonjour{enter}voici');
    expect(await box()).toHaveValue('Bonjour\nvoici'); // Enter alone = a new line
    await user.click(screen.getByRole('link', { name: /Autre Contact/ }));
    await waitFor(async () => expect(await box()).toHaveValue(''));
    await user.click(screen.getByRole('link', { name: /Contact Exemple/ }));
    await waitFor(async () => expect(await box()).toHaveValue('Bonjour\nvoici'));
    await user.click(screen.getByRole('button', { name: 'Envoyer' }));
    expect(await screen.findByRole('alert')).toHaveTextContent("WhatsApp n'accepte plus de réponse ici");
    expect(await box()).toHaveValue('Bonjour\nvoici');
  });

  it('Ctrl+Enter sends; no answer from the server: the same text goes again with the SAME id, then the box empties', async () => {
    const { user, calls } = renderAdmin(
      routes({ [`POST /whatsapp/conversations/${A}/reply`]: [fail(500, 'internal'), ok({ data: { conversationId: A, messageId: B } })] }),
      `/whatsapp/${A}`,
    );
    await user.type(await box(), 'Bonjour');
    await user.keyboard('{Control>}{Enter}{/Control}');
    expect(await screen.findByRole('alert')).toHaveTextContent('le message ne partira pas deux fois');
    await user.click(screen.getByRole('button', { name: 'Envoyer' }));
    await waitFor(async () => expect(await box()).toHaveValue(''));
    const ids = calls.filter((c) => c.path.endsWith('/reply')).map((c) => (c.body as { clientEventId: string }).clientEventId);
    expect(ids).toHaveLength(2);
    expect(ids[0]).toBe(ids[1]);
    expect(screen.getByRole('button', { name: 'Envoyer' })).toBeDisabled();
  });
});

describe('refresh', () => {
  it('only in a visible tab, and not after 30 minutes without a touch or a key; the first touch starts it again', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const { calls } = renderAdmin(routes(), `/whatsapp/${A}`);
    await box();
    const key = `GET /whatsapp/conversations/${A}`;
    const pass = (ms: number) => act(() => vi.advanceTimersByTimeAsync(ms));
    fireEvent.keyDown(window, { key: 'a' });
    let before = count(calls, key);
    await pass(12_500);
    expect(count(calls, key)).toBe(before + 2);
    expect(count(calls, 'GET /whatsapp/unread')).toBeLessThan(3);

    const visible = vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('hidden');
    before = calls.length;
    await pass(60_000);
    expect(calls.length).toBe(before);
    visible.mockReturnValue('visible');
    fireEvent(document, new Event('visibilitychange'));
    await pass(10);
    expect(count(calls.slice(before), key)).toBe(1);
    visible.mockRestore();

    await pass(31 * 60_000);
    before = calls.length;
    await pass(5 * 60_000);
    expect(calls.length).toBe(before);
    fireEvent.pointerDown(document.body);
    await pass(10);
    expect(count(calls.slice(before), key)).toBe(1);
  });

  it('no connection: what is on screen stays, and one line says it', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    renderAdmin(routes({ [`GET /whatsapp/conversations/${A}`]: [ok(thread([msg({ body: 'toujours là' })])), fail(503, 'busy')] }), `/whatsapp/${A}`);
    await screen.findByText('toujours là');
    fireEvent.keyDown(window, { key: 'a' });
    await act(() => vi.advanceTimersByTimeAsync(6_500));
    expect(screen.getByText('toujours là')).toBeInTheDocument();
    expect(screen.getByText('Pas de connexion au serveur : la page se mettra à jour toute seule.')).toBeInTheDocument();
  });

  it('a refresh joins what is shown: new state, new message, order kept, a long silence starts over', () => {
    const [a, b, c, d] = [msg(), ours({ status: 'queued' }), msg(), msg()];
    const one = mergeShown(null, { messages: [b!, c!], older: true }, 'last');
    const two = mergeShown(one, { messages: [a!], older: false }, 'older');
    expect(two).toEqual({ messages: [a, b, c], older: false });
    const three = mergeShown(two, { messages: [{ ...b!, status: 'read' }, c!, d!], older: true }, 'last');
    expect(three.messages.map((m) => m.id)).toEqual([a!.id, b!.id, c!.id, d!.id]);
    expect(three.messages[1]!.status).toBe('read');
    expect(three.older).toBe(false);
    const far = { messages: [msg()], older: true };
    expect(mergeShown(three, far, 'last')).toBe(far);
  });
});

describe('words', () => {
  const keys = (o: object, p = ''): string[] => Object.entries(o).flatMap(([k, v]) => (typeof v === 'object' ? keys(v as object, `${p}${k}.`) : [`${p}${k}`]));
  const texts = (o: object): string[] => Object.values(o).flatMap((v) => (typeof v === 'object' ? texts(v as object) : [v as string]));

  it('French and Arabic have the same keys, Western digits, no long dash', () => {
    const plain = (o: object) => keys(o).sort();
    expect(plain(ar)).toEqual(plain(fr));
    for (const s of [...texts(fr), ...texts(ar)]) expect(s).not.toMatch(/[—\u0660-\u0669\u06f0-\u06f9]/);
    const holes = (s: string) => (s.match(/\{\{\w+\}\}/g) ?? []).sort().join();
    const flat = (o: object, p = ''): Record<string, string> => Object.fromEntries(Object.entries(o).flatMap(([k, v]) => (typeof v === 'object' ? Object.entries(flat(v as object, `${p}${k}.`)) : [[`${p}${k}`, v as string]])));
    const [f, a] = [flat(fr), flat(ar)];
    for (const k of plain(fr)) expect(holes(a[k]!), k).toBe(holes(f[k]!));
  });

  it('refusals in words; an unknown code shows its number only', () => {
    const t = (k: string, o?: Record<string, unknown>) => (o ? `${k}:${JSON.stringify(o)}` : k);
    expect(reasonOf('window_closed', t)).toBe('reason.window');
    expect(reasonOf('meta_190', t)).toBe('reason.access');
    expect(reasonOf('meta_99999', t)).toBe('reason.other:{"code":"99999"}');
    expect(reasonOf('invalid_request', t)).toBe('reason.noCode');
  });

  it('the conversation in Arabic: every word on the pane is Arabic, digits stay Western', async () => {
    await adminI18n.changeLanguage('ar');
    const server = fakeServer(routes({ [`GET /whatsapp/conversations/${A}`]: [ok(thread([msg(), ours({ status: 'read' })]))] }));
    vi.stubGlobal('fetch', server.fetch);
    render(
      <I18nextProvider i18n={adminI18n}>
        <MemoryRouter initialEntries={[`/whatsapp/${A}`]}>
          <AdminSessionProvider apiOptions={{ fetch: server.fetch }}>
            <AdminApp />
          </AdminSessionProvider>
        </MemoryRouter>
      </I18nextProvider>,
    );
    expect(await screen.findByRole('textbox', { name: 'ردّكم' })).toBeInTheDocument();
    expect(screen.getByText('قُرئت')).toBeInTheDocument();
    expect(screen.getByText(/^يمكنكم الرد حتى/)).toHaveTextContent(/[0-9]{2}:[0-9]{2}/);
    expect(document.body.textContent).not.toMatch(/[\u0660-\u0669]/);
  });
});
