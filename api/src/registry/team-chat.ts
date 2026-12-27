// Messages (1628): one app.team_chat_* call each. The database decides everything (company switch, team_chat.use, the
// person's seat in the chat, team_chat.monitor and its log); the guard here only refuses earlier.
import {
  companySetTeamChat,
  companyTeamChat,
  defineOp,
  teamChatDelete,
  teamChatGet,
  teamChatGroupAdd,
  teamChatGroupCreate,
  teamChatGroupRemove,
  teamChatGroupRename,
  teamChatList,
  teamChatMonitorList,
  teamChatMonitorLog,
  teamChatMonitorThread,
  teamChatOpen,
  teamChatPeople,
  teamChatPushKey,
  teamChatPushOn,
  teamChatRead,
  teamChatSend,
  teamChatState,
  teamChatThread,
  teamChatWork,
  teamChatWorkPeople,
  teamChatWorkRead,
} from '@erp/contract';
import { z } from 'zod';
import { registerOp, type RegistryEntry } from '../op-registry.js';
import { bool, idOf, int, iso, ok, str, strOrNull } from '../rows.js';

const USE = { permission: 'team_chat.use' } as const;
const MONITOR = { permission: 'team_chat.monitor' } as const;
type Row = Record<string, unknown>;
const people = (rows: Row[]) => rows.map((r) => ({ userId: str(r.user_id), displayName: str(r.display_name), facePhotoPath: strOrNull(r.face_photo_path) }));

const page = (rows: Row[]) => ({
  hasMore: bool(rows.at(-1)?.more),
  items: rows.map((r) => ({
    id: str(r.id),
    seq: str(r.seq),
    authorId: str(r.author_id),
    authorName: str(r.author_name),
    authorFace: strOrNull(r.author_face),
    body: strOrNull(r.body),
    at: iso(r.at),
    deleted: bool(r.deleted),
    files: r.files as never,
  })),
});
const watched = (r: Row, id: unknown) => ({ id: str(id), kind: r.kind as never, title: strOrNull(r.title), people: r.people as never });
/** The list is asked with one more: its presence says whether there is more. */
const MONITOR_PAGE = 100;

/** 1629: the public key of this server's alerts; server.ts swaps in the real one (withTeamChatAlerts). */
const pushKeyEntry = (key: string | null): RegistryEntry =>
  registerOp(teamChatPushKey, {
    sql: `SELECT app.team_chat_on() AS chat_on FROM app.team_chat_state(NULL)`,
    params: () => [],
    guard: USE,
    map: (rows) => ({ key: rows[0]?.chat_on === true ? key : null }),
  });
export function withTeamChatAlerts(registry: ReadonlyMap<string, RegistryEntry>, key: string | null): ReadonlyMap<string, RegistryEntry> {
  if (registry.get(teamChatPushKey.name)?.op !== teamChatPushKey) return registry;
  return new Map(registry).set(teamChatPushKey.name, pushKeyEntry(key));
}

export const TEAM_CHAT_ENTRIES = [
  pushKeyEntry(null),
  registerOp(teamChatPushOn, { sql: `SELECT app.team_chat_push_on($1, $2, $3, $4)`, params: (i) => [i.endpoint, i.p256dh, i.auth, i.lang], guard: USE, map: ok }),
  registerOp(teamChatState, {
    sql: `SELECT s.*, w.*, app.current_user_id() AS me FROM app.team_chat_state($1) s CROSS JOIN app.team_chat_work_state() w`,
    params: (i) => [i.chatId],
    guard: USE,
    map: (rows) => ({ me: str(rows[0]?.me), enabled: bool(rows[0]?.enabled), unread: int(rows[0]?.unread), listMark: str(rows[0]?.list_mark), chatMark: strOrNull(rows[0]?.chat_mark),
      workUnread: int(rows[0]?.work_unread), workMark: str(rows[0]?.work_mark) }),
  }),
  registerOp(companySetTeamChat, {
    sql: `SELECT app.set_company_team_chat($1) AS chat_on`,
    params: (i) => [i.on],
    guard: 'owner',
    map: (rows) => ({ on: bool(rows[0]?.chat_on) }),
  }),
  // for the owner's settings; whether it is on is no secret
  registerOp(companyTeamChat, { sql: `SELECT app.team_chat_on() AS chat_on`, params: () => [], guard: 'member', map: (rows) => ({ on: bool(rows[0]?.chat_on) }) }),
  registerOp(teamChatPeople, {
    sql: `SELECT * FROM app.team_chat_people($1)`,
    params: (i) => [i.q],
    guard: USE,
    map: people,
  }),
  registerOp(teamChatList, {
    sql: `SELECT * FROM app.team_chat_list()`,
    params: () => [],
    guard: USE,
    map: (rows) =>
      rows.map((r) => ({
        id: str(r.id),
        kind: r.kind as never,
        title: strOrNull(r.title),
        person: r.person_id === null ? null : { userId: str(r.person_id), displayName: str(r.person_name), facePhotoPath: strOrNull(r.person_face) },
        members: int(r.members),
        lastAt: iso(r.last_at),
        last:
          r.last_author_id === null
            ? null
            : { authorId: str(r.last_author_id), authorName: str(r.last_author_name), body: strOrNull(r.last_body), deleted: bool(r.last_deleted), files: int(r.last_files) },
        unread: int(r.unread),
      })),
  }),
  registerOp(teamChatGet, {
    sql: `SELECT * FROM app.team_chat_get($1)`,
    params: (i) => [i.chatId],
    guard: USE,
    map: (rows) => ({
      id: str(rows[0]?.id),
      kind: rows[0]?.kind as never,
      title: strOrNull(rows[0]?.title),
      personId: strOrNull(rows[0]?.person_id),
      adminUserId: strOrNull(rows[0]?.admin_user_id),
      people: rows[0]?.people as never,
      canWrite: bool(rows[0]?.can_write),
    }),
  }),
  registerOp(teamChatThread, {
    sql: `SELECT * FROM app.team_chat_thread($1, $2::bigint, $3)`,
    params: (i) => [i.chatId, i.before, i.limit],
    guard: USE,
    map: page,
  }),
  registerOp(teamChatOpen, { sql: `SELECT app.team_chat_open($1)::text AS id`, params: (i) => [i.userId], guard: USE, map: idOf }),
  registerOp(teamChatGroupCreate, {
    sql: `SELECT app.team_chat_group_create($1, $2, $3::uuid[])::text AS id`,
    params: (i) => [i.clientEventId, i.title, i.userIds],
    guard: USE,
    map: idOf,
  }),
  registerOp(teamChatGroupRename, { sql: `SELECT app.team_chat_group_rename($1, $2)`, params: (i) => [i.chatId, i.title], guard: USE, map: ok }),
  registerOp(teamChatGroupAdd, { sql: `SELECT app.team_chat_group_add($1, $2::uuid[])`, params: (i) => [i.chatId, i.userIds], guard: USE, map: ok }),
  registerOp(teamChatGroupRemove, { sql: `SELECT app.team_chat_group_remove($1, $2)`, params: (i) => [i.chatId, i.userId], guard: USE, map: ok }),
  registerOp(teamChatSend, {
    sql: `SELECT app.team_chat_send($1, $2, $3, $4::uuid[], $5::text[])::text AS id`,
    params: (i) => [i.chatId, i.clientEventId, i.body, i.files.map((f) => f.fileId), i.files.map((f) => f.name)],
    guard: USE,
    map: idOf,
  }),
  registerOp(teamChatDelete, { sql: `SELECT app.team_chat_delete($1)`, params: (i) => [i.messageId], guard: USE, map: ok }),
  registerOp(teamChatRead, { sql: `SELECT app.team_chat_read($1, $2::bigint)`, params: (i) => [i.chatId, i.seq], guard: USE, map: ok }),
  registerOp(teamChatMonitorList, {
    sql: `SELECT * FROM app.team_chat_monitor_list($1, 101)`,
    params: (i) => [i.q],
    guard: MONITOR,
    map: (rows) => ({
      hasMore: rows.length > MONITOR_PAGE,
      items: rows.slice(0, MONITOR_PAGE).map((r) => ({ ...watched(r, r.id), messages: int(r.messages), lastAt: iso(r.last_at) })),
    }),
  }),
  registerOp(teamChatMonitorThread, {
    sql: `SELECT * FROM app.team_chat_monitor_thread($1, $2::bigint, $3)`,
    params: (i) => [i.chatId, i.before, i.limit],
    guard: MONITOR,
    map: page,
  }),
  registerOp(teamChatMonitorLog, {
    sql: `SELECT * FROM app.team_chat_monitor_log(200)`,
    params: () => [],
    guard: MONITOR,
    map: (rows) => rows.map((r) => ({ id: str(r.id), at: iso(r.at), viewerName: str(r.viewer_name), chat: watched(r, r.chat_id) })),
  }),
  // 1631: chat on the work
  registerOp(teamChatWork, {
    sql: `SELECT * FROM app.team_chat_work()`,
    params: () => [],
    guard: USE,
    map: (rows) =>
      rows.map((r) => ({
        recordType: str(r.record_type) as 'quote', recordId: str(r.record_id), label: strOrNull(r.label), lastAt: iso(r.last_at),
        authorName: str(r.author_name), body: str(r.body), unread: int(r.unread), named: bool(r.named),
      })),
  }),
  registerOp(teamChatWorkPeople, {
    sql: `SELECT * FROM app.team_chat_work_people($1, $2)`,
    params: (i) => [i.recordType, i.recordId],
    guard: USE,
    map: people,
  }),
  registerOp(teamChatWorkRead, { sql: `SELECT app.team_chat_work_read($1, $2)`, params: (i) => [i.recordType, i.recordId], guard: USE, map: ok }),
];

// ---- internal (the /v1/files routes) ---------------------------------------------------------

/** The company's data key for a photo or PDF of a chat (team_chat.use, switch on). */
export const filesTeamChatKey = defineOp({
  name: 'files.team_chat_key',
  input: z.strictObject({ candidateId: z.uuid(), candidateWrapped: z.string() }),
  output: z.strictObject({ keyId: z.uuid(), wrappedKey: z.string(), companyId: z.uuid() }),
});
export const filesRegisterTeamChat = defineOp({
  name: 'files.register_team_chat',
  input: z.strictObject({ id: z.uuid(), mime: z.string(), bytes: z.number().int(), sha256: z.string().regex(/^[0-9a-f]{64}$/), keyId: z.uuid() }),
  output: z.strictObject({ id: z.uuid(), companyId: z.uuid() }),
});
/** The wrapped key and the name of a chat file the caller may see (else not_found). */
export const filesOpenTeamChat = defineOp({
  name: 'files.open_team_chat',
  input: z.strictObject({ id: z.uuid() }),
  output: z.strictObject({ keyId: z.uuid(), wrappedKey: z.string(), name: z.string() }),
});

/** 1629: the phones to alert for a message the caller just wrote (api/src/team-chat/alerts.ts). Never a client's. */
export const teamChatAlerts = defineOp({
  name: 'team_chat.alerts',
  input: z.strictObject({ messageId: z.uuid() }),
  output: z.array(z.strictObject({
    id: z.uuid(), endpoint: z.string(), p256dh: z.string(), auth: z.string(), lang: z.enum(['fr', 'ar']), chatId: z.uuid(), title: z.string().nullable(), authorName: z.string(),
  })),
});
/** 1631: the same for a note under a record. */
export const teamChatWorkAlerts = defineOp({
  name: 'team_chat.work_alerts',
  input: z.strictObject({ noteId: z.uuid() }),
  output: z.array(z.strictObject({
    id: z.uuid(), endpoint: z.string(), p256dh: z.string(), auth: z.string(), lang: z.enum(['fr', 'ar']), recordId: z.uuid(), named: z.boolean(), authorName: z.string(),
  })),
});
export const teamChatPushGone = defineOp({ name: 'team_chat.push_gone', input: z.strictObject({ id: z.uuid(), endpoint: z.string() }), output: z.strictObject({ ok: z.literal(true) }) });

const phoneOf = (r: Row) => ({
  id: str(r.id), endpoint: str(r.endpoint), p256dh: str(r.p256dh), auth: str(r.auth), lang: r.lang === 'ar' ? ('ar' as const) : ('fr' as const), authorName: str(r.author_name),
});

export const TEAM_CHAT_INTERNAL_ENTRIES = [
  // whoever writes a note, with or without Messages themselves
  registerOp(teamChatWorkAlerts, {
    sql: `SELECT * FROM app.team_chat_work_alerts($1)`,
    params: (i) => [i.noteId],
    guard: { permission: 'chatter.post' },
    map: (rows) => rows.map((r) => ({ ...phoneOf(r), recordId: str(r.record_id), named: bool(r.named) })),
  }),
  registerOp(teamChatAlerts, {
    sql: `SELECT * FROM app.team_chat_alerts($1)`,
    params: (i) => [i.messageId],
    guard: USE,
    map: (rows) => rows.map((r) => ({ ...phoneOf(r), chatId: str(r.chat_id), title: strOrNull(r.title) })),
  }),
  registerOp(teamChatPushGone, { sql: `SELECT app.team_chat_push_gone($1, $2)`, params: (i) => [i.id, i.endpoint], guard: USE, map: ok }),
  registerOp(filesTeamChatKey, {
    sql: `SELECT * FROM app.team_chat_upload_key($1, $2)`,
    params: (i) => [i.candidateId, i.candidateWrapped],
    guard: USE,
    map: (rows) => ({ keyId: str(rows[0]?.key_id), wrappedKey: str(rows[0]?.wrapped_key), companyId: str(rows[0]?.company_id) }),
  }),
  registerOp(filesRegisterTeamChat, {
    sql: `SELECT app.register_team_chat_file($1::uuid, $2::text, $3::integer, $4::text, $5::uuid)::text AS id,
                 app.current_company_id()::text AS company_id`,
    params: (i) => [i.id, i.mime, i.bytes, i.sha256, i.keyId],
    guard: USE,
    map: (rows) => ({ id: str(rows[0]?.id), companyId: str(rows[0]?.company_id) }),
  }),
  registerOp(filesOpenTeamChat, {
    sql: `SELECT * FROM app.team_chat_open_file($1)`,
    params: (i) => [i.id],
    guard: USE,
    map: (rows) => ({ keyId: str(rows[0]?.key_id), wrappedKey: str(rows[0]?.wrapped_key), name: str(rows[0]?.name) }),
  }),
];
