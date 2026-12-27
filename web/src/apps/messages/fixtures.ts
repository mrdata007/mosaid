// An in-memory Messages server for the tests: invented colleagues, the same answers as the API (contract/src/ops/team-chat.ts).
import {
  companySetTeamChat, companyTeamChat, teamChatDelete, teamChatGet, teamChatGroupAdd, teamChatGroupCreate, teamChatGroupRemove, teamChatGroupRename, teamChatList,
  teamChatMonitorList, teamChatMonitorLog, teamChatMonitorThread, teamChatOpen, teamChatPeople, teamChatPushKey, teamChatPushOn, teamChatRead, teamChatSend,
  teamChatState, teamChatThread, teamChatWork, teamChatWorkPeople, teamChatWorkRead,
  type TeamChatMessageValue, type TeamChatPersonValue, type TeamChatWorkRowValue,
} from '@erp/contract';
import { fixture } from '../../api/transport';

const uuid = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const person = (n: number, displayName: string): TeamChatPersonValue => ({ userId: uuid(n), displayName, facePhotoPath: null });
export const ME = person(7001, 'Samir Démo');
export const SALMA = person(7002, 'Salma Bennis');
export const OMAR = person(7003, 'عمر العلوي');
export const NADIA = person(7004, 'Nadia Tazi');
export const CHATS = { salma: uuid(7101), group: uuid(7102), old: uuid(7103) };

interface Chat {
  id: string;
  kind: 'direct' | 'group';
  title: string | null;
  people: TeamChatPersonValue[];
  admin: string | null;
  messages: (TeamChatMessageValue & { text: string })[];
  read: number;
  version: number;
  gone?: boolean;
}

export function messagesServer({ on = true, empty = false, alertKey = null, notes = [], now = () => new Date() }: { on?: boolean; empty?: boolean; alertKey?: string | null; notes?: TeamChatWorkRowValue[]; now?: () => Date } = {}) {
  let enabled = on;
  const work = notes.map((n) => ({ ...n }));
  let next = 7200;
  const everybody = [ME, SALMA, OMAR, NADIA];
  const log: { id: string; at: string; viewerName: string; chatId: string }[] = [];
  const message = (chat: Chat, who: TeamChatPersonValue, text: string, minutesAgo = 0, files: TeamChatMessageValue['files'] = []) => {
    chat.messages.push({ id: uuid(next++), seq: String(chat.messages.length + 1), authorId: who.userId, authorName: who.displayName, authorFace: null, body: text, text, at: new Date(now().getTime() - minutesAgo * 60_000).toISOString(), deleted: false, files });
    chat.version++;
    return chat.messages.at(-1)!;
  };
  const make = (id: string, kind: Chat['kind'], title: string | null, people: TeamChatPersonValue[], admin: string | null): Chat => ({ id, kind, title, people, admin, messages: [], read: 0, version: 1 });
  const chats: Chat[] = [];
  if (!empty) {
    const salma = make(CHATS.salma, 'direct', null, [ME, SALMA], null);
    message(salma, SALMA, 'Bonjour Samir, le client a confirmé pour lundi.', 3000);
    message(salma, ME, 'Parfait, je prépare le bon de commande.', 2990);
    message(salma, SALMA, 'Voici le plan : https://exemple.ma/plan.', 42, [{ fileId: uuid(7901), name: 'plan-chantier.pdf', mime: 'application/pdf', bytes: 120_000 }]);
    message(salma, SALMA, 'Tu peux valider avant midi ?', 40);
    salma.read = 2;
    const group = make(CHATS.group, 'group', 'Livraisons Fès', [ME, SALMA, OMAR], ME.userId);
    message(group, OMAR, 'السلام عليكم، الشاحنة وصلت.\nالكمية 24 لوحًا.', 90);
    message(group, ME, 'شكرًا عمر', 88);
    group.read = 2;
    const old = make(CHATS.old, 'direct', null, [ME, NADIA], null);
    message(old, NADIA, 'Bonne continuation à tous !', 20_000);
    old.read = 1;
    old.gone = true;
    chats.push(salma, group, old);
  }
  const chat = (id: string) => {
    const c = chats.find((x) => x.id === id);
    if (!c) throw new Error('unknown chat');
    return c;
  };
  const shown = (m: Chat['messages'][number], watched: boolean): TeamChatMessageValue => {
    const { text, ...rest } = m;
    return m.deleted ? (watched ? { ...rest, body: text } : { ...rest, body: null, files: [] }) : rest;
  };
  const page = (c: Chat, before: string | null | undefined, limit = 30, watched = false) => {
    const rows = c.messages.filter((m) => before == null || Number(m.seq) < Number(before)).toReversed();
    return { items: rows.slice(0, limit).map((m) => shown(m, watched)), hasMore: rows.length > limit };
  };
  const unread = (c: Chat) => c.messages.filter((m) => Number(m.seq) > c.read && m.authorId !== ME.userId && !m.deleted).length;
  const mine = () => chats.filter((c) => c.people.some((p) => p.userId === ME.userId)).toSorted((a, b) => (b.messages.at(-1)?.at ?? '').localeCompare(a.messages.at(-1)?.at ?? ''));
  const found = (q: string | null | undefined) => (p: TeamChatPersonValue) => !q || p.displayName.toLowerCase().includes(q.toLowerCase());
  const ok = { ok: true } as const;
  const watched = (c: Chat) => ({ id: c.id, kind: c.kind, title: c.title, people: c.people });

  return {
    chats,
    /** The notes for the person, last first. */
    work,
    /** A colleague writes: the next "anything new?" says so. */
    receive: (chatId: string, who: TeamChatPersonValue, text: string) => message(chat(chatId), who, text),
    entries: [
      fixture(teamChatState, ({ chatId }) => ({
        me: ME.userId, enabled, unread: enabled ? mine().reduce((n, c) => n + unread(c), 0) : 0,
        listMark: mine().map((c) => `${c.version}.${c.read}`).join('-'), chatMark: mine().find((c) => c.id === chatId)?.version.toString() ?? null,
        workUnread: enabled ? work.reduce((n, r) => n + r.unread, 0) : 0, workMark: `${work.length}.${work.reduce((n, r) => n + r.unread, 0)}`,
      })),
      fixture(companyTeamChat, () => ({ on: enabled })),
      fixture(companySetTeamChat, (i) => ({ on: (enabled = i.on) })),
      fixture(teamChatWork, () => work),
      fixture(teamChatWorkPeople, () => [SALMA, OMAR]),
      fixture(teamChatWorkRead, (i) => {
        for (const r of work) if (r.recordId === i.recordId) Object.assign(r, { unread: 0, named: false });
        return ok;
      }),
      fixture(teamChatPushKey, () => ({ key: alertKey })),
      fixture(teamChatPushOn, () => ok),
      fixture(teamChatPeople, ({ q }) => everybody.filter((p) => p !== ME && p !== NADIA).filter(found(q))),
      fixture(teamChatList, () => mine().map((c) => {
        const last = c.messages.at(-1);
        return {
          id: c.id, kind: c.kind, title: c.title, person: c.kind === 'direct' ? c.people.find((p) => p.userId !== ME.userId)! : null, members: c.people.length,
          lastAt: last?.at ?? now().toISOString(), unread: unread(c),
          last: last ? { authorId: last.authorId, authorName: last.authorName, body: last.deleted ? null : last.text, deleted: last.deleted, files: last.files.length } : null,
        };
      })),
      fixture(teamChatGet, ({ chatId }) => {
        const c = chat(chatId);
        return { id: c.id, kind: c.kind, title: c.title, personId: c.kind === 'direct' ? c.people.find((p) => p.userId !== ME.userId)!.userId : null, adminUserId: c.admin, people: c.people, canWrite: !c.gone };
      }),
      fixture(teamChatThread, (i) => page(chat(i.chatId), i.before, i.limit)),
      fixture(teamChatOpen, ({ userId }) => {
        let c = chats.find((x) => x.kind === 'direct' && x.people.some((p) => p.userId === userId));
        if (!c) chats.push((c = make(uuid(next++), 'direct', null, [ME, everybody.find((p) => p.userId === userId)!], null)));
        return { id: c.id };
      }),
      fixture(teamChatGroupCreate, (i) => {
        const c = make(uuid(next++), 'group', i.title, [ME, ...everybody.filter((p) => i.userIds.includes(p.userId))], ME.userId);
        chats.push(c);
        return { id: c.id };
      }),
      fixture(teamChatGroupRename, (i) => {
        chat(i.chatId).title = i.title;
        chat(i.chatId).version++;
        return ok;
      }),
      fixture(teamChatGroupAdd, (i) => {
        chat(i.chatId).people.push(...everybody.filter((p) => i.userIds.includes(p.userId)));
        return ok;
      }),
      fixture(teamChatGroupRemove, (i) => {
        const c = chat(i.chatId);
        c.people = c.people.filter((p) => p.userId !== i.userId);
        return ok;
      }),
      fixture(teamChatSend, (i) => ({
        id: message(chat(i.chatId), ME, i.body ?? '', 0, (i.files ?? []).map((f) => ({ fileId: f.fileId, name: f.name, mime: f.name.endsWith('.pdf') ? 'application/pdf' : 'image/jpeg', bytes: 1000 }))).id,
      })),
      fixture(teamChatDelete, ({ messageId }) => {
        const c = chats.find((x) => x.messages.some((m) => m.id === messageId))!;
        c.messages.find((m) => m.id === messageId)!.deleted = true;
        c.version++;
        return ok;
      }),
      fixture(teamChatRead, (i) => {
        const c = chat(i.chatId);
        c.read = Math.max(c.read, Number(i.seq));
        return ok;
      }),
      fixture(teamChatMonitorList, ({ q }) => ({
        items: chats.filter((c) => c.people.some(found(q)) || (c.title ?? '').toLowerCase().includes((q ?? '').toLowerCase())).map((c) => ({ ...watched(c), messages: c.messages.length, lastAt: c.messages.at(-1)?.at ?? now().toISOString() })),
        hasMore: false,
      })),
      fixture(teamChatMonitorThread, (i) => {
        if (i.before == null) log.unshift({ id: uuid(next++), at: now().toISOString(), viewerName: ME.displayName, chatId: i.chatId });
        return page(chat(i.chatId), i.before, i.limit, true);
      }),
      fixture(teamChatMonitorLog, () => log.map(({ chatId, ...l }) => ({ ...l, chat: watched(chat(chatId)) }))),
    ],
  };
}
