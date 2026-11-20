// A small stateful chatter "server" for tests and Playwright (invented people and notes, no company data).
// It plays the database's part (who may post, follower counts, due states, the thread order) only so the
// chatter screens can be exercised; the app itself decides none of it. Every answer is still parsed by the
// op's output schema inside callOp (fixture()), so it cannot drift from the contract.
import {
  activitiesCancel,
  activitiesDone,
  activitiesForRecord,
  activitiesMine,
  activitiesMySummary,
  activitiesPlan,
  activitiesReschedule,
  activityTypesList,
  chatterSummary,
  chatterThread,
  followersAdd,
  followersFollow,
  followersList,
  followersRemove,
  followersUnfollow,
  membersPick,
  notesDelete,
  notesPost,
  type OpOutput,
} from '@erp/contract';
import { fixture, type FixtureEntry } from '../api/transport';
import { DEMO_USER_ID } from './fixtures';

type Item = OpOutput<typeof chatterThread>['items'][number];
type Activity = OpOutput<typeof activitiesForRecord>[number];
type Person = OpOutput<typeof followersList>[number];
type ActivityType = OpOutput<typeof activityTypesList>[number];

const uuid = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;

export const DEMO_MEMBERS: Person[] = [
  { userId: DEMO_USER_ID, displayName: 'Samir Démo', facePhotoPath: null },
  { userId: uuid(3001), displayName: 'Nadia Bennani', facePhotoPath: null },
  { userId: uuid(3002), displayName: 'Youssef Alami', facePhotoPath: null },
];

/** The six types every company is seeded with (0045), in their order. */
export const DEMO_ACTIVITY_TYPES: ActivityType[] = [
  { id: uuid(3101), key: 'email', name: 'Email', icon: null, defaultDays: 0, sort: 10, active: true },
  { id: uuid(3102), key: 'call', name: 'Appeler', icon: null, defaultDays: 2, sort: 20, active: true },
  { id: uuid(3103), key: 'meeting', name: 'Réunion', icon: null, defaultDays: 0, sort: 30, active: true },
  { id: uuid(3104), key: 'todo', name: 'À faire', icon: null, defaultDays: 5, sort: 40, active: true },
  { id: uuid(3105), key: 'reminder', name: 'Rappel', icon: null, defaultDays: 0, sort: 50, active: true },
  { id: uuid(3106), key: 'upload', name: 'Télécharger un document', icon: null, defaultDays: 5, sort: 60, active: true },
];

/** Thread of a confirmed quote as the reference shows it (V-03-form-chatter): a status change and the creation. */
export function demoThread(at = '2026-11-16T15:31:42Z'): Item[] {
  return [
    {
      id: 'audit:2:status',
      cursorAt: at,
      kind: 'tracking',
      at,
      authorId: DEMO_USER_ID,
      authorName: 'Samir Démo',
      authorFace: null,
      body: null,
      labelKey: 'status',
      valueKind: 'status',
      oldValue: 'draft',
      newValue: 'accepted',
    },
    {
      id: 'audit:1',
      cursorAt: '2026-11-16T15:30:00Z',
      kind: 'created',
      at: '2026-11-16T15:30:00Z',
      authorId: DEMO_USER_ID,
      authorName: 'Samir Démo',
      authorFace: null,
      body: null,
      labelKey: null,
      valueKind: null,
      oldValue: null,
      newValue: null,
    },
  ];
}

export interface ChatterServer {
  entries: FixtureEntry[];
  items: Item[];
  activities: (Activity & { recordId: string; state: 'planned' | 'done' | 'cancelled' })[];
  followers: Set<string>;
}

/**
 * canPost: the caller holds chatter.post. today: the server's "today" for due states (Africa/Casablanca).
 */
export function chatterServer(opts: { canPost?: boolean; items?: Item[]; followers?: string[]; today?: string; recordLabel?: (recordId: string) => string | null } = {}): ChatterServer {
  const canPost = opts.canPost ?? true;
  const today = opts.today ?? '2026-11-17';
  const s: ChatterServer = {
    entries: [],
    items: opts.items ? [...opts.items] : demoThread(),
    activities: [],
    followers: new Set(opts.followers ?? [DEMO_USER_ID, uuid(3001)]),
  };
  let n = 4000;
  // a write without chatter.post: the database answers 403 forbidden_role (app.chatter_require)
  class Refused extends Error {}
  const forbidden = (): never => {
    throw new Refused('forbidden_role');
  };
  const refusing = (e: FixtureEntry): FixtureEntry => ({
    op: e.op,
    answer: (input) => {
      try {
        return e.answer(input);
      } catch (err) {
        if (err instanceof Refused) return { status: 403, body: { code: 'forbidden_role' } };
        return { status: 409, body: { code: 'invalid_event' } };
      }
    },
  });
  const dueState = (d: string) => (d < today ? 'overdue' : d === today ? 'today' : 'planned');
  const person = (id: string) => DEMO_MEMBERS.find((m) => m.userId === id) ?? { userId: id, displayName: '?', facePhotoPath: null };
  const now = () => new Date(Date.UTC(2026, 10, 17, 9, 0, n % 60)).toISOString();
  const planned = () => s.activities.filter((a) => a.state === 'planned');

  s.entries = [
    fixture(chatterSummary, () => ({
      followerCount: s.followers.size,
      iFollow: s.followers.has(DEMO_USER_ID),
      plannedActivities: planned().length,
      canPost,
      attachments: 0,
    })),
    fixture(chatterThread, (q) => {
      let items = [...s.items].sort((a, b) => (a.at < b.at ? 1 : a.at > b.at ? -1 : a.id < b.id ? 1 : -1));
      if (q.q) items = items.filter((i) => (i.kind === 'note' || i.kind === 'activity_done') && (i.body ?? '').toLowerCase().includes(q.q!.toLowerCase()));
      if (q.before) items = items.filter((i) => i.at < q.before!.at || (i.at === q.before!.at && i.id < q.before!.id));
      const limit = q.limit ?? 30;
      return { items: items.slice(0, limit), hasMore: items.length > limit };
    }),
    fixture(notesPost, (q) => {
      if (!canPost) forbidden();
      const at = now();
      const id = uuid(n++);
      s.items.push({ id, cursorAt: at, kind: 'note', at, authorId: DEMO_USER_ID, authorName: 'Samir Démo', authorFace: null, body: q.body.trim(), labelKey: null, valueKind: null, oldValue: null, newValue: null });
      return { id };
    }),
    fixture(notesDelete, (q) => {
      if (!canPost) forbidden();
      const i = s.items.findIndex((x) => x.id === q.noteId && x.kind === 'note');
      if (i < 0) throw new Error('not a note');
      s.items.splice(i, 1);
      return { ok: true as const };
    }),
    fixture(activitiesForRecord, (q) => planned().filter((a) => a.recordId === q.recordId).map(({ recordId: _r, state: _s, ...a }) => a)),
    fixture(activitiesPlan, (q) => {
      if (!canPost) forbidden();
      const t = DEMO_ACTIVITY_TYPES.find((x) => x.id === q.activityTypeId)!;
      const id = uuid(n++);
      s.activities.push({
        id,
        recordId: q.recordId,
        state: 'planned',
        activityTypeId: t.id,
        typeKey: t.key,
        typeName: t.name,
        typeIcon: null,
        summary: q.summary ?? '',
        note: q.note ?? '',
        dueDate: q.dueDate,
        dueState: dueState(q.dueDate),
        assignedUserId: q.assignedUserId,
        assignedName: person(q.assignedUserId).displayName,
        createdBy: DEMO_USER_ID,
        createdAt: now(),
      });
      return { id };
    }),
    fixture(activitiesDone, (q) => {
      const a = s.activities.find((x) => x.id === q.activityId && x.state === 'planned');
      if (!a) throw new Error('not planned');
      a.state = 'done';
      const at = now();
      const body = [a.typeName, a.summary, q.feedback ?? ''].filter((x) => x !== '').join(' — ');
      s.items.push({ id: uuid(n++), cursorAt: at, kind: 'activity_done', at, authorId: DEMO_USER_ID, authorName: 'Samir Démo', authorFace: null, body, labelKey: null, valueKind: null, oldValue: null, newValue: null });
      return { ok: true as const };
    }),
    fixture(activitiesCancel, (q) => {
      const a = s.activities.find((x) => x.id === q.activityId && x.state === 'planned');
      if (!a) throw new Error('not planned');
      a.state = 'cancelled';
      return { ok: true as const };
    }),
    fixture(activitiesReschedule, (q) => {
      if (!canPost) forbidden();
      const a = s.activities.find((x) => x.id === q.activityId && x.state === 'planned');
      if (!a) throw new Error('not planned');
      if (q.dueDate) {
        a.dueDate = q.dueDate;
        a.dueState = dueState(q.dueDate);
      }
      if (q.summary !== null && q.summary !== undefined) a.summary = q.summary;
      return { ok: true as const };
    }),
    fixture(activitiesMySummary, () => {
      const mine = planned().filter((a) => a.assignedUserId === DEMO_USER_ID);
      if (mine.length === 0) return [];
      return [
        {
          recordType: 'quote' as const,
          overdue: mine.filter((a) => a.dueState === 'overdue').length,
          today: mine.filter((a) => a.dueState === 'today').length,
          planned: mine.filter((a) => a.dueState === 'planned').length,
        },
      ];
    }),
    fixture(activitiesMine, () => {
      const rows = planned()
        .filter((a) => a.assignedUserId === DEMO_USER_ID)
        .sort((x, y) => x.dueDate.localeCompare(y.dueDate))
        .map((a) => ({
          id: a.id,
          recordType: 'quote' as const,
          recordId: a.recordId,
          recordLabel: opts.recordLabel?.(a.recordId) ?? null,
          activityTypeId: a.activityTypeId,
          typeKey: a.typeKey,
          typeName: a.typeName,
          typeIcon: a.typeIcon,
          summary: a.summary,
          dueDate: a.dueDate,
          dueState: a.dueState,
        }));
      return { rows, total: rows.length, groups: [], totals: null };
    }),
    fixture(activityTypesList, DEMO_ACTIVITY_TYPES),
    fixture(followersList, () => [...s.followers].map(person)),
    fixture(followersFollow, () => {
      if (!canPost) forbidden();
      s.followers.add(DEMO_USER_ID);
      return { ok: true as const };
    }),
    fixture(followersUnfollow, () => {
      if (!canPost) forbidden();
      s.followers.delete(DEMO_USER_ID);
      return { ok: true as const };
    }),
    fixture(followersAdd, (q) => {
      s.followers.add(q.userId);
      return { ok: true as const };
    }),
    fixture(followersRemove, (q) => {
      s.followers.delete(q.userId);
      return { ok: true as const };
    }),
    fixture(membersPick, (q) => DEMO_MEMBERS.filter((m) => !q.q || m.displayName.toLowerCase().includes(q.q.toLowerCase()))),
  ].map(refusing);
  return s;
}
