// Messages (database 1628): people of one company write to each other, one to one or in a group. Every check is in the
// database (app.team_chat_*): the company switch, team_chat.use (office staff), the person's own seat in the chat;
// team_chat.monitor (the owner, and who the owner gives it to) reads every chat, each look logged. No op is shop, and none
// is offered to Mosaid IA or to a connector. Text is plain text: the web renders it as text nodes only.
//
// Errors: 409 team_chat_off (company switch), team_chat_person_gone (the other person left); 404 not_found (no seat in it,
// or no such chat); 403 forbidden_role (not the one who runs the group; not one's own message or older than 24 hours).
import { z } from 'zod';
import { defineOp } from '../op.js';
import { ActivityRecordType, RecordType } from './chatter.js';
import { Id, IdAnswer, Ok, Timestamp } from './common.js';

export const TEAM_CHAT_MAX_FILES = 10;
export const TEAM_CHAT_MAX_BODY = 4000;
export const TEAM_CHAT_MAX_PEOPLE = 100;

/** A message number, as text: it is a database bigint. */
const Seq = z.string().regex(/^[0-9]{1,18}$/);
const Title = z.string().trim().min(1).max(80);
const People = z.array(Id).min(1).max(TEAM_CHAT_MAX_PEOPLE);

export const TeamChatPerson = z.strictObject({ userId: Id, displayName: z.string(), facePhotoPath: z.string().nullable() });
export type TeamChatPersonValue = z.infer<typeof TeamChatPerson>;
export const TeamChatFile = z.strictObject({ fileId: Id, name: z.string(), mime: z.string(), bytes: z.number().int() });

/**
 * Asked every few seconds by an open Messages screen and now and then by the bar. listMark / chatMark change only when
 * something changed: the screens ask for the content again only then. me = the caller. chatMark is null when the caller is not in that chat.
 */
export const teamChatState = defineOp({
  name: 'team_chat.state',
  input: z.strictObject({ chatId: Id.nullable().default(null) }),
  output: z.strictObject({ me: Id, enabled: z.boolean(), unread: z.number().int(), listMark: z.string(), chatMark: z.string().nullable(),
    /** Unread notes on records (team_chat.work), and the mark of that list. */
    workUnread: z.number().int(), workMark: z.string() }),
});

/** Owner only: Messages on or off for the company. Off hides everything and deletes nothing. */
export const companySetTeamChat = defineOp({ name: 'company.set_team_chat', input: z.strictObject({ on: z.boolean() }), output: z.strictObject({ on: z.boolean() }) });
export const companyTeamChat = defineOp({ name: 'company.team_chat', input: z.strictObject({}), output: z.strictObject({ on: z.boolean() }), shop: true });

/** The colleagues one may write to (without oneself). */
export const teamChatPeople = defineOp({
  name: 'team_chat.people',
  input: z.strictObject({ q: z.string().trim().min(1).max(100).nullable().default(null) }),
  output: z.array(TeamChatPerson),
});

export const TeamChatRow = z.strictObject({
  id: Id,
  kind: z.enum(['direct', 'group']),
  /** Group only. */
  title: z.string().nullable(),
  /** One to one only: the other person. */
  person: TeamChatPerson.nullable(),
  members: z.number().int(),
  lastAt: Timestamp,
  last: z.strictObject({ authorId: Id, authorName: z.string(), body: z.string().nullable(), deleted: z.boolean(), files: z.number().int() }).nullable(),
  unread: z.number().int(),
});
export type TeamChatRowValue = z.infer<typeof TeamChatRow>;
export const teamChatList = defineOp({ name: 'team_chat.list', input: z.strictObject({}), output: z.array(TeamChatRow) });

export const TeamChatHead = z.strictObject({
  id: Id,
  kind: z.enum(['direct', 'group']),
  title: z.string().nullable(),
  personId: Id.nullable(),
  /** Group only: who renames it, adds and takes out. */
  adminUserId: Id.nullable(),
  people: z.array(TeamChatPerson),
  /** False when the other person of a one-to-one chat has left. */
  canWrite: z.boolean(),
});
export const teamChatGet = defineOp({ name: 'team_chat.get', input: z.strictObject({ chatId: Id }), output: TeamChatHead });

export const TeamChatMessage = z.strictObject({
  id: Id,
  seq: Seq,
  authorId: Id,
  authorName: z.string(),
  authorFace: z.string().nullable(),
  /** Null when deleted (a monitor still reads it). */
  body: z.string().nullable(),
  at: Timestamp,
  deleted: z.boolean(),
  files: z.array(TeamChatFile),
});
export type TeamChatMessageValue = z.infer<typeof TeamChatMessage>;
const Page = { chatId: Id, before: Seq.nullable().default(null), limit: z.number().int().min(1).max(50).default(30) };
const Thread = z.strictObject({ items: z.array(TeamChatMessage), hasMore: z.boolean() });

/** Newest first; `before` = the smallest seq already shown. */
export const teamChatThread = defineOp({ name: 'team_chat.thread', input: z.strictObject(Page), output: Thread });

/** The one-to-one chat with a colleague, made the first time. */
export const teamChatOpen = defineOp({ name: 'team_chat.open', input: z.strictObject({ userId: Id }), output: IdAnswer });
export const teamChatGroupCreate = defineOp({ name: 'team_chat.group_create', input: z.strictObject({ title: Title, userIds: People, clientEventId: Id }), output: IdAnswer });
export const teamChatGroupRename = defineOp({ name: 'team_chat.group_rename', input: z.strictObject({ chatId: Id, title: Title }), output: Ok });
/** Whoever joins reads from that moment on. */
export const teamChatGroupAdd = defineOp({ name: 'team_chat.group_add', input: z.strictObject({ chatId: Id, userIds: People }), output: Ok });
/** Oneself = leave the group. */
export const teamChatGroupRemove = defineOp({ name: 'team_chat.group_remove', input: z.strictObject({ chatId: Id, userId: Id }), output: Ok });

/** Files are uploaded first (POST /v1/files, kind `chat`: photo or PDF, 5 MB). The same clientEventId again = the same message. */
export const teamChatSend = defineOp({
  name: 'team_chat.send',
  input: z
    .strictObject({
      chatId: Id,
      clientEventId: Id,
      body: z.string().trim().max(TEAM_CHAT_MAX_BODY).default(''),
      files: z.array(z.strictObject({ fileId: Id, name: z.string().trim().min(1).max(200) })).max(TEAM_CHAT_MAX_FILES).default([]),
    })
    .refine((m) => m.body !== '' || m.files.length > 0, { message: 'empty' }),
  output: IdAnswer,
});
/** Its author, within 24 hours. */
export const teamChatDelete = defineOp({ name: 'team_chat.delete', input: z.strictObject({ messageId: Id }), output: Ok });
export const teamChatRead = defineOp({ name: 'team_chat.read', input: z.strictObject({ chatId: Id, seq: Seq }), output: Ok });

// ---- monitoring (team_chat.monitor) ----------------------------------------------------------------

const Watched = { id: Id, kind: z.enum(['direct', 'group']), title: z.string().nullable(), people: z.array(TeamChatPerson) };
/** Who talks with whom, never a word of a message. */
export const teamChatMonitorList = defineOp({
  name: 'team_chat.monitor_list',
  input: z.strictObject({ q: z.string().trim().min(1).max(100).nullable().default(null) }),
  output: z.strictObject({ items: z.array(z.strictObject({ ...Watched, messages: z.number().int(), lastAt: Timestamp })), hasMore: z.boolean() }),
});
/** Opens a chat to read, deleted messages included. Writes one line in the log (not a read op). */
export const teamChatMonitorThread = defineOp({ name: 'team_chat.monitor_thread', input: z.strictObject(Page), output: Thread });
export const teamChatMonitorLog = defineOp({
  name: 'team_chat.monitor_log',
  input: z.strictObject({}),
  output: z.array(z.strictObject({ id: Id, at: Timestamp, viewerName: z.string(), chat: z.strictObject(Watched) })),
});

/** The services that bring an alert to a phone or a browser (Chrome, Safari, Firefox, Edge). The server writes to no other address. */
export const PUSH_HOSTS = ['fcm.googleapis.com', 'web.push.apple.com', 'updates.push.services.mozilla.com'] as const;
export const isPushAddress = (raw: string): boolean => {
  if (!URL.canParse(raw)) return false;
  const u = new URL(raw);
  return u.protocol === 'https:' && u.port === '' && u.username === '' && u.password === ''
    && ((PUSH_HOSTS as readonly string[]).includes(u.hostname) || u.hostname.endsWith('.push.apple.com') || u.hostname.endsWith('.notify.windows.com'));
};
/** 1629: what a phone needs to say yes to alerts; null = this server sends none. */
export const teamChatPushKey = defineOp({ name: 'team_chat.push_key', input: z.strictObject({}), output: z.strictObject({ key: z.string().nullable() }) });
/** 1629: alert this phone when a colleague writes. The alert says who, never what. */
export const teamChatPushOn = defineOp({
  name: 'team_chat.push_on',
  input: z.strictObject({
    endpoint: z.string().max(1000).refine(isPushAddress),
    p256dh: z.string().regex(/^[A-Za-z0-9_-]{87}$/),
    auth: z.string().regex(/^[A-Za-z0-9_-]{22}$/),
    lang: z.enum(['fr', 'ar']),
  }),
  output: Ok,
});

// ---- chat on the work (1631): the notes under a record that name the caller or sit on a record they follow ----

export const TeamChatWorkRow = z.strictObject({
  recordType: ActivityRecordType,
  recordId: Id,
  /** The record's number or name; null when it has none yet. */
  label: z.string().nullable(),
  lastAt: Timestamp,
  authorName: z.string(),
  /** The start of the last note. */
  body: z.string(),
  unread: z.number().int(),
  /** An unread note names the caller. */
  named: z.boolean(),
});
export type TeamChatWorkRowValue = z.infer<typeof TeamChatWorkRow>;
/** The last 50 records with a note for the caller. A record they may no longer open is left out. */
export const teamChatWork = defineOp({ name: 'team_chat.work', input: z.strictObject({}), output: z.array(TeamChatWorkRow) });
const WorkRef = z.strictObject({ recordType: RecordType, recordId: Id });
/** The colleagues one can name with @ on this record: office staff who may open it. */
export const teamChatWorkPeople = defineOp({ name: 'team_chat.work_people', input: WorkRef, output: z.array(TeamChatPerson) });
export const teamChatWorkRead = defineOp({ name: 'team_chat.work_read', input: WorkRef, output: Ok });

export const TEAM_CHAT_OPS = [
  teamChatWork,
  teamChatWorkPeople,
  teamChatWorkRead,
  teamChatState,
  companySetTeamChat,
  companyTeamChat,
  teamChatPeople,
  teamChatList,
  teamChatGet,
  teamChatThread,
  teamChatOpen,
  teamChatGroupCreate,
  teamChatGroupRename,
  teamChatGroupAdd,
  teamChatGroupRemove,
  teamChatSend,
  teamChatDelete,
  teamChatRead,
  teamChatMonitorList,
  teamChatMonitorThread,
  teamChatMonitorLog,
  teamChatPushKey,
  teamChatPushOn,
] as const;
