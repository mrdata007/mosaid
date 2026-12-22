import { chatterSummary, chatterThread, notesDelete } from '@erp/contract';
import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it } from 'vitest';
import { createQueryClient } from '../../../api/query';
import { failure, fixtureTransport, type FixtureEntry } from '../../../api/transport';
import { chatterServer, DEMO_MEMBERS, demoThread } from '../../../apps/chatter-fixtures';
import { companyServer, DEMO_USER_ID } from '../../../apps/fixtures';
import { SessionGate } from '../../../auth/SessionGate';
import '../../../i18n';
import { Chatter } from '../Chatter';
import { Thread } from '../Thread';
import { mayDeleteNote } from '../notes';
import { dayLabel, isoDatePlus, relativeTime } from '../time';

const RECORD = { recordType: 'quote' as const, recordId: '00000000-0000-4000-8000-000000000952' };
const NOW = new Date('2026-11-17T16:00:00Z');

function renderChatter(entries: FixtureEntry[]) {
  const transport = fixtureTransport(entries, {
    'GET /v1/web/session': { status: 200, body: { state: 'signed_in', displayName: 'Samir Démo' } },
  });
  const user = userEvent.setup();
  render(
    <SessionGate transport={transport} queryClient={createQueryClient()}>
      <Chatter record={RECORD} now={NOW} />
    </SessionGate>,
  );
  const calls = (name: string) => transport.calls.filter((c) => c.name === name).map((c) => c.input as Record<string, unknown>);
  return { user, calls };
}

describe('chatter time helpers', () => {
  it('day label, relative time and default due date (Casablanca)', () => {
    expect(dayLabel('2026-11-16T15:31:42Z')).toBe('16 novembre 2026');
    expect(relativeTime('2026-11-16T15:31:42Z', NOW)).toBe('il y a 1 jour');
    expect(relativeTime('2026-11-17T15:55:00Z', NOW)).toBe('il y a 5 minutes');
    expect(isoDatePlus(NOW, 5)).toBe('2026-11-22');
    // 23:30 UTC on 17 June 2024 is already the 18th in Casablanca (UTC+1)
    expect(isoDatePlus(new Date('2024-06-17T23:30:00Z'), 0)).toBe('2024-06-18');
  });
});

describe('chatter: reading', () => {
  it('top bar, followers count, Abonné(e), day separator and the tracking line of the reference', async () => {
    renderChatter(chatterServer().entries);
    expect(await screen.findByText('16 novembre 2026')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Note' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Activités' })).toBeInTheDocument();
    // pilot build: the e-mail button and WhatsApp are not drawn (stub / drop)
    expect(screen.queryByRole('button', { name: 'Envoyer un message' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'WhatsApp' })).toBeNull();
    expect(screen.getByRole('button', { name: 'Afficher les abonnés' })).toHaveTextContent('2');
    expect(screen.getByRole('button', { name: /Abonné\(e\)/ })).toHaveAttribute('aria-pressed', 'true');
    const tracking = document.querySelector('.o-chatter__tracking')!;
    expect(tracking).toHaveTextContent(/^Devis/);
    expect(tracking.querySelector('.o-chatter__new')).toHaveTextContent('Bon de commande');
    expect(tracking.querySelector('.o-chatter__field')).toHaveTextContent('(Statut)');
    expect(screen.getAllByText('- il y a 1 jour')).toHaveLength(2);
    expect(screen.getByText('Document créé')).toBeInTheDocument();
  });

  it('without chatter.post: reads work, no write button is drawn', async () => {
    renderChatter(chatterServer({ canPost: false }).entries);
    expect(await screen.findByText('16 novembre 2026')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Note' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Activités' })).toBeNull();
    expect(screen.queryByRole('button', { name: /Abonné|Suivre/ })).toBeNull();
    expect(screen.getByRole('button', { name: 'Afficher les abonnés' })).toBeInTheDocument();
  });

  it('empty thread and error + retry states', async () => {
    const s = chatterServer({ items: [] });
    renderChatter(s.entries);
    expect(await screen.findByText("Aucun message pour l'instant.")).toBeInTheDocument();
  });

  it('a failing thread shows the error with a retry', async () => {
    const s = chatterServer();
    renderChatter([failure(chatterThread, 500, 'internal', 'req-7'), ...s.entries.filter((e) => e.op !== chatterThread)]);
    expect(await screen.findByText(/req-7/)).toBeInTheDocument();
    expect(screen.getAllByRole('button', { name: 'Réessayer' }).length).toBeGreaterThan(0);
  });

  it('does not offer to retry a permission refusal if rights changed since the form opened', async () => {
    const s = chatterServer();
    renderChatter([failure(chatterSummary, 403, 'forbidden_role'), ...s.entries.filter((e) => e.op !== chatterSummary)]);
    expect(await screen.findByRole('alert')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Réessayer' })).toBeNull();
  });

  it('a record of another company (403 / 404 on the summary) shows the error, nothing else breaks', async () => {
    const s = chatterServer();
    renderChatter([failure(chatterSummary, 404, 'not_found'), ...s.entries.filter((e) => e.op !== chatterSummary)]);
    expect((await screen.findAllByRole('alert')).length).toBeGreaterThan(0);
    expect(screen.queryByRole('button', { name: 'Note' })).toBeNull();
  });

  it('pages older messages with the keyset cursor (no duplicate)', async () => {
    const items = Array.from({ length: 35 }, (_, i) => ({
      ...demoThread()[0]!,
      id: `n${String(i).padStart(2, '0')}`,
      kind: 'note' as const,
      at: `2026-11-${String(10 + Math.floor(i / 5)).padStart(2, '0')}T10:${String(i).padStart(2, '0')}:00Z`,
      cursorAt: `2026-11-${String(10 + Math.floor(i / 5)).padStart(2, '0')}T10:${String(i).padStart(2, '0')}:00Z`,
      body: `Note ${i}`,
      labelKey: null,
      valueKind: null,
      oldValue: null,
      newValue: null,
    }));
    const { user, calls } = renderChatter(chatterServer({ items }).entries);
    await screen.findByText('Note 34');
    expect(document.querySelectorAll('.o-chatter__msg')).toHaveLength(30);
    await user.click(screen.getByRole('button', { name: 'Charger plus' }));
    await screen.findByText('Note 0');
    expect(document.querySelectorAll('.o-chatter__msg')).toHaveLength(35);
    const last = calls('chatter.thread').at(-1)!;
    expect(last.before).toEqual({ at: '2026-11-11T10:05:00Z', id: 'n05' });
    expect(screen.queryByRole('button', { name: 'Charger plus' })).toBeNull();
  });
});

describe('chatter: writing', () => {
  it('Note: light-primary toggle, Publier disabled while empty, posts plain text with one clientEventId, shows it as text', async () => {
    const { user, calls } = renderChatter(chatterServer().entries);
    await screen.findByText('16 novembre 2026');
    const note = screen.getByRole('button', { name: 'Note' });
    await user.click(note);
    expect(note).toHaveClass('o-btn--light-primary');
    const box = screen.getByRole('textbox', { name: 'Enregistrer une note interne…' });
    expect(box).toHaveFocus();
    const publish = screen.getByRole('button', { name: 'Publier' });
    expect(publish).toBeDisabled();
    const html = '<b>gras</b><script>alert(1)</script> & co';
    await user.type(box, html);
    await user.click(publish);
    // shown as the same text, never as HTML
    const body = await screen.findByText(html);
    expect(body.tagName).toBe('P');
    expect(body.querySelector('b, script')).toBeNull();
    const posted = calls('notes.post');
    expect(posted).toHaveLength(1);
    expect(posted[0]).toMatchObject({ recordType: 'quote', recordId: RECORD.recordId, body: html });
    expect(posted[0]!.clientEventId).toMatch(/^[0-9a-f-]{36}$/);
    expect(box).toHaveValue('');
  });

  it('a note refused by the server shows the error and keeps the text', async () => {
    const s = chatterServer();
    const { user } = renderChatter([failure(s.entries.find((e) => e.op.name === 'notes.post')!.op, 403, 'forbidden_role'), ...s.entries.filter((e) => e.op.name !== 'notes.post')]);
    await screen.findByText('16 novembre 2026');
    await user.click(screen.getByRole('button', { name: 'Note' }));
    const box = screen.getByRole('textbox', { name: 'Enregistrer une note interne…' });
    await user.type(box, 'Rappeler le client');
    await user.click(screen.getByRole('button', { name: 'Publier' }));
    expect(await screen.findByRole('alert')).toBeInTheDocument();
    expect(box).toHaveValue('Rappeler le client');
  });

  it('Planifier une activité: defaults (À faire, +5 days, me), then the activity is listed and can be marked done', async () => {
    const s = chatterServer();
    const { user, calls } = renderChatter(s.entries);
    await screen.findByText('16 novembre 2026');
    await user.click(screen.getByRole('button', { name: 'Activités' }));
    const dialog = await screen.findByRole('dialog', { name: 'Planifier une activité' });
    expect(within(dialog).getByRole('combobox', { name: "Type d'activité" })).toHaveDisplayValue('À faire');
    expect(within(dialog).getByRole('textbox', { name: "Date d'échéance" })).toHaveValue('22/11/2026');
    expect(within(dialog).getByRole('combobox', { name: 'Assigné à' })).toHaveDisplayValue('Samir Démo');
    // changing the type moves the default date (Appeler: 2 days)
    await user.selectOptions(within(dialog).getByRole('combobox', { name: "Type d'activité" }), 'Appeler');
    expect(within(dialog).getByRole('textbox', { name: "Date d'échéance" })).toHaveValue('19/11/2026');
    await user.type(within(dialog).getByRole('textbox', { name: 'Résumé' }), 'Relancer');
    await user.click(within(dialog).getByRole('button', { name: 'Planifier' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(calls('activities.plan')[0]).toMatchObject({ summary: 'Relancer', dueDate: '2026-11-19', assignedUserId: DEMO_USER_ID });
    expect(await screen.findByText('Activités planifiées')).toBeInTheDocument();
    expect(screen.getByText('Appeler', { selector: 'strong' })).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Marquer comme terminée' }));
    await waitFor(() => expect(screen.queryByText('Activités planifiées')).toBeNull());
    expect(await screen.findByText('Activité terminée')).toBeInTheDocument();
  });

  it('Planifier & Marquer comme fait: plans then completes; Fait & Planifier suivant keeps the dialog open', async () => {
    const s = chatterServer();
    const { user, calls } = renderChatter(s.entries);
    await screen.findByText('16 novembre 2026');
    await user.click(screen.getByRole('button', { name: 'Activités' }));
    let dialog = await screen.findByRole('dialog');
    await user.click(within(dialog).getByRole('button', { name: 'Terminer et planifier la suivante' }));
    await waitFor(() => expect(calls('activities.done')).toHaveLength(1));
    dialog = screen.getByRole('dialog');
    await user.click(within(dialog).getByRole('button', { name: 'Planifier et marquer comme terminée' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(calls('activities.plan')).toHaveLength(2);
    // two different events: the second is a new activity, not a replay
    expect(calls('activities.plan')[0]!.clientEventId).not.toBe(calls('activities.plan')[1]!.clientEventId);
    expect(calls('activities.done')).toHaveLength(2);
  });

  it('a mistyped date: none of the three buttons plans the activity (it used to be planned for the date before it)', async () => {
    const { user, calls } = renderChatter(chatterServer().entries);
    await screen.findByText('16 novembre 2026');
    await user.click(screen.getByRole('button', { name: 'Activités' }));
    const dialog = await screen.findByRole('dialog', { name: 'Planifier une activité' });
    const due = within(dialog).getByRole('textbox', { name: "Date d'échéance" });
    await user.clear(due);
    await user.type(due, '31/11/2026');
    for (const name of ['Planifier', 'Planifier et marquer comme terminée', 'Terminer et planifier la suivante']) {
      await user.click(within(dialog).getByRole('button', { name }));
      expect(due).toHaveFocus();
      expect(due).toHaveValue('31/11/2026');
    }
    expect(calls('activities.plan')).toHaveLength(0);
    await user.clear(due);
    await user.type(due, '30/11/2026');
    await user.click(within(dialog).getByRole('button', { name: 'Planifier et marquer comme terminée' }));
    await waitFor(() => expect(calls('activities.plan')).toHaveLength(1));
    expect(calls('activities.plan')[0]).toMatchObject({ dueDate: '2026-11-30' });
  });

  it('phone: the two "mark done" actions wait under Plus', async () => {
    const real = window.matchMedia;
    window.matchMedia = ((q: string) => ({ matches: q === '(width < 48em)', addEventListener() {}, removeEventListener() {} })) as unknown as typeof window.matchMedia;
    try {
      const { user, calls } = renderChatter(chatterServer().entries);
      await screen.findByText('16 novembre 2026');
      await user.click(screen.getByRole('button', { name: 'Activités' }));
      const dialog = await screen.findByRole('dialog');
      const more = await within(dialog).findByRole('button', { name: 'Plus' });
      expect(within(dialog).queryByRole('button', { name: 'Planifier et marquer comme terminée' })).toBeNull();
      expect(within(dialog).queryByRole('button', { name: 'Terminer et planifier la suivante' })).toBeNull();
      await user.click(more);
      expect(within(dialog).getByRole('button', { name: 'Terminer et planifier la suivante' })).toBeInTheDocument();
      await user.click(within(dialog).getByRole('button', { name: 'Planifier et marquer comme terminée' }));
      await waitFor(() => expect(calls('activities.done')).toHaveLength(1));
    } finally {
      window.matchMedia = real;
    }
  });

  it('follow / unfollow, followers list, add and remove a follower', async () => {
    const s = chatterServer({ followers: [] });
    const { user } = renderChatter(s.entries);
    const follow = await screen.findByRole('button', { name: 'Suivre' });
    await user.click(follow);
    expect(await screen.findByRole('button', { name: /Abonné\(e\)/ })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Afficher les abonnés' })).toHaveTextContent('1');
    await user.click(screen.getByRole('button', { name: 'Afficher les abonnés' }));
    expect(await screen.findByText('Samir Démo', { selector: '.o-chatter__follower-name' })).toBeInTheDocument();
    await user.click(screen.getByRole('menuitem', { name: 'Ajouter des abonnés' }));
    const dialog = await screen.findByRole('dialog', { name: 'Ajouter des abonnés' });
    await user.selectOptions(within(dialog).getByRole('combobox', { name: 'Personne' }), DEMO_MEMBERS[1]!.displayName);
    await user.click(within(dialog).getByRole('button', { name: 'Ajouter' }));
    await waitFor(() => expect(screen.getByRole('button', { name: 'Afficher les abonnés' })).toHaveTextContent('2'));
    expect(s.followers.has(DEMO_MEMBERS[1]!.userId)).toBe(true);
  });

  it('search: only notes matching, then the empty message', async () => {
    const s = chatterServer();
    s.items.push({ ...demoThread()[0]!, id: 'n1', kind: 'note', body: 'Client rappelé', labelKey: null, valueKind: null, oldValue: null, newValue: null });
    const { user, calls } = renderChatter(s.entries);
    await screen.findByText('Client rappelé');
    await user.click(screen.getByRole('button', { name: 'Rechercher des messages', pressed: false }));
    await user.type(screen.getByRole('searchbox'), 'rappel{Enter}');
    await waitFor(() => expect(document.querySelector('.o-chatter__tracking')).toBeNull());
    expect(screen.getByText('Client rappelé')).toBeInTheDocument();
    expect(calls('chatter.thread').at(-1)!.q).toBe('rappel');
    await user.clear(screen.getByRole('searchbox'));
    await user.type(screen.getByRole('searchbox'), 'introuvable{Enter}');
    expect(await screen.findByText('Aucun message trouvé.')).toBeInTheDocument();
  });
});

describe('chatter: delete a note and move an activity (S5)', () => {
  const N1 = '00000000-0000-4000-8000-000000004901';
  const N2 = '00000000-0000-4000-8000-000000004902';
  const N3 = '00000000-0000-4000-8000-000000004903';
  const note = (id: string, author: string, at: string, body: string) => ({ ...demoThread()[0]!, id, kind: 'note' as const, at, cursorAt: at, authorName: author, body, labelKey: null, valueKind: null, oldValue: null, newValue: null });

  it('who sees Supprimer: notes only; the author within 24 hours, an owner always', () => {
    const mine = note(N1, 'Samir Démo', '2026-11-17T10:00:00Z', 'x');
    expect(mayDeleteNote(mine, 'Samir Démo', false, NOW)).toBe(true);
    expect(mayDeleteNote({ ...mine, at: '2026-11-16T15:00:00Z' }, 'Samir Démo', false, NOW)).toBe(false);
    expect(mayDeleteNote({ ...mine, authorName: 'Nadia Bennani' }, 'Samir Démo', false, NOW)).toBe(false);
    expect(mayDeleteNote({ ...mine, authorName: 'Nadia Bennani', at: '2026-01-01T00:00:00Z' }, 'Samir Démo', true, NOW)).toBe(true);
    expect(mayDeleteNote({ ...mine, kind: 'activity_done' }, 'Samir Démo', true, NOW)).toBe(false);
    expect(mayDeleteNote(mine, undefined, false, NOW)).toBe(false);
  });

  it('the author deletes his recent note after a confirmation; an older note and another person\'s have no button', async () => {
    const s = chatterServer({
      items: [note(N3, 'Samir Démo', '2026-11-17T15:00:00Z', 'Ma note récente'), note(N2, 'Samir Démo', '2026-11-15T15:00:00Z', 'Ma vieille note'), note(N1, 'Nadia Bennani', '2026-11-17T14:00:00Z', 'Note de Nadia')],
    });
    const { user, calls } = renderChatter([...s.entries, ...companyServer({ isOwner: false })]);
    await screen.findByText('Ma note récente');
    const buttons = screen.getAllByRole('button', { name: 'Supprimer' });
    expect(buttons).toHaveLength(1);
    expect(buttons[0]!.closest('.o-chatter__msg')).toHaveTextContent('Ma note récente');
    await user.click(buttons[0]!);
    const dialog = await screen.findByRole('dialog', { name: 'Supprimer cette note ?' });
    // Annuler: nothing sent
    await user.click(within(dialog).getByRole('button', { name: 'Annuler' }));
    expect(calls('notes.delete')).toHaveLength(0);
    await user.click(screen.getByRole('button', { name: 'Supprimer' }));
    await user.click(within(await screen.findByRole('dialog')).getByRole('button', { name: 'Supprimer' }));
    await waitFor(() => expect(screen.queryByText('Ma note récente')).toBeNull());
    expect(calls('notes.delete')).toEqual([{ noteId: N3 }]);
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(screen.getByText('Note de Nadia')).toBeInTheDocument();
  });

  it('an owner may delete any note; a refusal shows the error in the dialog', async () => {
    const s = chatterServer({ items: [note(N1, 'Nadia Bennani', '2026-11-01T14:00:00Z', 'Note de Nadia')] });
    const { user } = renderChatter([failure(notesDelete, 403, 'forbidden_role'), ...s.entries, ...companyServer({ isOwner: true })]);
    await screen.findByText('Note de Nadia');
    await user.click(await screen.findByRole('button', { name: 'Supprimer' }));
    const dialog = await screen.findByRole('dialog', { name: 'Supprimer cette note ?' });
    await user.click(within(dialog).getByRole('button', { name: 'Supprimer' }));
    expect(await within(dialog).findByRole('alert')).toBeInTheDocument();
    expect(screen.getByText('Note de Nadia', { selector: '.o-chatter__thread p' })).toBeInTheDocument();
  });

  it('without chatter.post: no Supprimer, me.company is not even asked', async () => {
    const s = chatterServer({ canPost: false, items: [note(N1, 'Samir Démo', '2026-11-17T15:00:00Z', 'Ma note')] });
    const { calls } = renderChatter([...s.entries, ...companyServer({ isOwner: true })]);
    await screen.findByText('Ma note');
    expect(screen.queryByRole('button', { name: 'Supprimer' })).toBeNull();
    expect(calls('me.company')).toHaveLength(0);
  });

  it('Reporter: changes the due date of a planned activity (activities.reschedule), the row shows the new date', async () => {
    const s = chatterServer();
    const { user, calls } = renderChatter(s.entries);
    await screen.findByText('16 novembre 2026');
    await user.click(screen.getByRole('button', { name: 'Activités' }));
    const plan = await screen.findByRole('dialog', { name: 'Planifier une activité' });
    await user.click(within(plan).getByRole('button', { name: 'Planifier' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    await screen.findByText('Activités planifiées');
    expect(screen.getByText('22/11/2026')).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Reporter' }));
    const dialog = await screen.findByRole('dialog', { name: "Changer l'échéance" });
    const save = within(dialog).getByRole('button', { name: 'Enregistrer' });
    // same date: nothing to save
    expect(save).toBeDisabled();
    const date = within(dialog).getByRole('textbox', { name: "Date d'échéance" });
    await user.clear(date);
    await user.type(date, '30/11/2026');
    await user.tab();
    await user.click(save);
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(calls('activities.reschedule')).toEqual([{ activityId: s.activities[0]!.id, dueDate: '2026-11-30', assignedUserId: null, summary: null }]);
    expect(await screen.findByText('30/11/2026')).toBeInTheDocument();
  });
});

describe('chatter: status words (BTP-011 / EPI-010)', () => {
  const track = (oldValue: string, newValue: string) => ({ ...demoThread()[0]!, oldValue, newValue });

  it('a supplier bill reads its states in words, never proposed / needs_check', () => {
    render(<Thread items={[track('proposed', 'needs_check'), { ...track('needs_check', 'proposed'), id: 'audit:3:status' }]} now={NOW} recordType="supplier_invoice" />);
    const rows = [...document.querySelectorAll('.o-chatter__tracking-row')].map((r) => r.textContent);
    expect(rows).toEqual(['BrouillonÀ compléter(Statut)', 'À compléterBrouillon(Statut)']);
    expect(document.body.textContent).not.toMatch(/proposed|needs_check/);
  });

  it('another record type: the shared words (décompte states included), never the raw key', () => {
    render(<Thread items={[track('brouillon', 'propose')]} now={NOW} recordType="decompte" />);
    expect(document.querySelector('.o-chatter__tracking-row')!.textContent).toBe('BrouillonProposé(Statut)');
  });
});
