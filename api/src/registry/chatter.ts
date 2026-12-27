// Chatter (Plan 4b W12a, database 0045): one app.* call per op. Every record check is in the
// database (app.chatter_require: not_found for another company or an unknown id, forbidden_role
// without the record's See code, chatter.post for writes). Declared guards below are for the item
// record used by the matrix test (items are visible to every member): reads 'member_no_shop',
// writes chatter.post.
import {
  activitiesCancel,
  activitiesDone,
  activitiesForRecord,
  activitiesMine,
  activitiesMySummary,
  activitiesPlan,
  activitiesReschedule,
  activityTypesList,
  activityTypesSave,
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
} from '@erp/contract';
import { registerOp } from '../op-registry.js';
import { bool, idOf, int, iso, ok, pageOf, str, strOrNull } from '../rows.js';

const person = (r: Record<string, unknown>) => ({
  userId: str(r.user_id),
  displayName: str(r.display_name),
  facePhotoPath: strOrNull(r.face_photo_path),
});

export const CHATTER_ENTRIES = [
  registerOp(chatterSummary, {
    sql: `SELECT follower_count, i_follow, planned_activities, can_post, attachments FROM app.chatter_summary($1, $2)`,
    params: (i) => [i.recordType, i.recordId],
    guard: 'member_no_shop',
    map: (rows) => {
      const r = rows[0] ?? {};
      return {
        followerCount: int(r.follower_count),
        iFollow: bool(r.i_follow),
        plannedActivities: int(r.planned_activities),
        canPost: bool(r.can_post),
        attachments: int(r.attachments),
      };
    },
  }),

  // Asks for limit + 1 rows; `req` carries the limit asked so the map can tell hasMore.
  registerOp(chatterThread, {
    sql: `SELECT t.*, $5::int AS req FROM app.record_thread($1, $2, $3, $4, $5::int + 1, $6) t`,
    params: (i) => [i.recordType, i.recordId, i.before?.at ?? null, i.before?.id ?? null, i.limit, i.q],
    guard: 'member_no_shop',
    map: (rows) => {
      const req = rows.length > 0 ? int(rows[0]!.req) : 0;
      return {
        items: rows.slice(0, req).map((r) => ({
          id: str(r.item_id),
          cursorAt: str(r.at_text),
          kind: str(r.kind) as 'note',
          at: iso(r.at),
          authorId: strOrNull(r.author_id),
          authorName: strOrNull(r.author_name),
          authorFace: strOrNull(r.author_face),
          body: strOrNull(r.body),
          labelKey: strOrNull(r.label_key),
          valueKind: strOrNull(r.value_kind) as 'text' | null,
          oldValue: strOrNull(r.old_value),
          newValue: strOrNull(r.new_value),
        })),
        hasMore: rows.length > req,
      };
    },
  }),

  registerOp(notesPost, {
    sql: `SELECT app.post_note($1, $2, $3, $4, $5::uuid[])::text AS id`,
    params: (i) => [i.recordType, i.recordId, i.body, i.clientEventId, i.mentions],
    guard: { permission: 'chatter.post' },
    map: idOf,
  }),
  // The matrix body is a note written by the owner: only the owner (or its author) may delete it.
  registerOp(notesDelete, {
    sql: `SELECT app.delete_note($1) AS done`,
    params: (i) => [i.noteId],
    guard: 'owner',
    map: ok,
  }),

  registerOp(activitiesForRecord, {
    sql: `SELECT id::text AS id, activity_type_id::text AS activity_type_id, type_key, type_name, type_icon, summary, note,
                 due_date::text AS due_date, due_state, assigned_user_id::text AS assigned_user_id, assigned_name,
                 created_by::text AS created_by, created_at
            FROM app.record_activities($1, $2)`,
    params: (i) => [i.recordType, i.recordId],
    guard: 'member_no_shop',
    map: (rows) =>
      rows.map((r) => ({
        id: str(r.id),
        activityTypeId: str(r.activity_type_id),
        typeKey: str(r.type_key),
        typeName: str(r.type_name),
        typeIcon: strOrNull(r.type_icon),
        summary: str(r.summary),
        note: str(r.note),
        dueDate: str(r.due_date),
        dueState: str(r.due_state) as 'planned',
        assignedUserId: str(r.assigned_user_id),
        assignedName: str(r.assigned_name),
        createdBy: str(r.created_by),
        createdAt: iso(r.created_at),
      })),
  }),
  registerOp(activitiesPlan, {
    sql: `SELECT app.plan_activity($1, $2, $3, $4, $5, $6::date, $7, $8)::text AS id`,
    params: (i) => [i.recordType, i.recordId, i.activityTypeId, i.summary, i.note, i.dueDate, i.assignedUserId, i.clientEventId],
    guard: { permission: 'chatter.post' },
    map: idOf,
  }),
  registerOp(activitiesDone, {
    sql: `SELECT app.complete_activity($1, $2) AS done`,
    params: (i) => [i.activityId, i.feedback],
    guard: { permission: 'chatter.post' },
    map: ok,
  }),
  registerOp(activitiesCancel, {
    sql: `SELECT app.cancel_activity($1) AS done`,
    params: (i) => [i.activityId],
    guard: { permission: 'chatter.post' },
    map: ok,
  }),
  registerOp(activitiesReschedule, {
    sql: `SELECT app.reschedule_activity($1, $2::date, $3, $4) AS done`,
    params: (i) => [i.activityId, i.dueDate, i.assignedUserId, i.summary],
    guard: { permission: 'chatter.post' },
    map: ok,
  }),

  // ListQuery over the caller's own planned activities. $1 filters, $2 groupBy, $3 search field,
  // $4 search text, $5 sort field (due_date only), $6 dir, $7 offset, $8 limit.
  registerOp(activitiesMine, {
    sql: `WITH base AS (
            SELECT m.* FROM app.my_activities() m
             WHERE (cardinality($1::text[]) = 0 OR m.due_state = ANY ($1::text[]))
               AND ($3::text IS NULL OR ($3::text = 'summary' AND strpos(lower(m.summary), lower($4::text)) > 0))
               AND $5::text = 'due_date'
          ),
          ranked AS (
            SELECT b.*, row_number() OVER (ORDER BY
                     CASE WHEN $6::text = 'asc' THEN b.due_date END ASC,
                     CASE WHEN $6::text = 'desc' THEN b.due_date END DESC,
                     b.id) AS rn
              FROM base b
          )
          SELECT (SELECT count(*)::int FROM base) AS total,
                 (SELECT json_agg(json_build_object(
                           'id', r.id, 'recordType', r.record_type, 'recordId', r.record_id, 'recordLabel', r.record_label,
                           'activityTypeId', r.activity_type_id, 'typeKey', r.type_key, 'typeName', r.type_name, 'typeIcon', r.type_icon,
                           'summary', r.summary, 'dueDate', r.due_date, 'dueState', r.due_state) ORDER BY r.rn)
                    FROM ranked r WHERE r.rn > $7::int AND r.rn <= $7::int + $8::int) AS list,
                 (SELECT json_agg(json_build_object('key', x.key, 'label', x.label, 'count', x.n, 'htCentimes', NULL, 'ttcCentimes', NULL)
                                  ORDER BY x.label, x.key)
                    FROM (SELECT CASE $2::text WHEN 'type' THEN b.type_key WHEN 'record_type' THEN b.record_type ELSE b.due_state END AS key,
                                 CASE $2::text WHEN 'type' THEN b.type_name WHEN 'record_type' THEN b.record_type ELSE b.due_state END AS label,
                                 count(*)::int AS n
                            FROM base b WHERE $2::text IS NOT NULL GROUP BY 1, 2) x) AS groups`,
    params: (i) => [i.filters, i.groupBy, i.search?.field ?? null, i.search?.text ?? null, i.sort.field, i.sort.dir, i.offset, i.limit],
    guard: 'member_no_shop',
    map: pageOf,
  }),
  registerOp(activitiesMySummary, {
    sql: `SELECT record_type, count(*) FILTER (WHERE due_state = 'overdue')::int AS overdue,
                 count(*) FILTER (WHERE due_state = 'today')::int AS today, count(*) FILTER (WHERE due_state = 'planned')::int AS planned
            FROM app.my_activities() GROUP BY record_type ORDER BY record_type`,
    params: () => [],
    guard: 'member_no_shop',
    map: (rows) =>
      rows.map((r) => ({ recordType: str(r.record_type) as 'quote', overdue: int(r.overdue), today: int(r.today), planned: int(r.planned) })),
  }),

  registerOp(activityTypesList, {
    sql: `SELECT id::text AS id, key, name, icon, default_days, sort, active FROM app.list_activity_types()`,
    params: () => [],
    guard: 'member_no_shop',
    map: (rows) =>
      rows.map((r) => ({
        id: str(r.id),
        key: str(r.key),
        name: str(r.name),
        icon: strOrNull(r.icon),
        defaultDays: int(r.default_days),
        sort: int(r.sort),
        active: bool(r.active),
      })),
  }),
  registerOp(activityTypesSave, {
    sql: `SELECT app.save_activity_type($1, $2, $3, $4, $5, $6, $7)::text AS id`,
    params: (i) => [i.id, i.key, i.name, i.icon, i.defaultDays, i.sort, i.active],
    guard: { permission: 'company.edit' },
    map: idOf,
  }),

  registerOp(followersList, {
    sql: `SELECT user_id::text AS user_id, display_name, face_photo_path FROM app.record_followers($1, $2)`,
    params: (i) => [i.recordType, i.recordId],
    guard: 'member_no_shop',
    map: (rows) => rows.map(person),
  }),
  registerOp(followersFollow, {
    sql: `SELECT app.follow($1, $2) AS done`,
    params: (i) => [i.recordType, i.recordId],
    guard: { permission: 'chatter.post' },
    map: ok,
  }),
  registerOp(followersUnfollow, {
    sql: `SELECT app.unfollow($1, $2) AS done`,
    params: (i) => [i.recordType, i.recordId],
    guard: { permission: 'chatter.post' },
    map: ok,
  }),
  registerOp(followersAdd, {
    sql: `SELECT app.add_follower($1, $2, $3) AS done`,
    params: (i) => [i.recordType, i.recordId, i.userId],
    guard: { permission: 'chatter.post' },
    map: ok,
  }),
  registerOp(followersRemove, {
    sql: `SELECT app.remove_follower($1, $2, $3) AS done`,
    params: (i) => [i.recordType, i.recordId, i.userId],
    guard: { permission: 'chatter.post' },
    map: ok,
  }),
  registerOp(membersPick, {
    sql: `SELECT user_id::text AS user_id, display_name, face_photo_path FROM app.chatter_members($1)`,
    params: (i) => [i.q],
    guard: { anyOf: ['chatter.post', 'users.manage'] },
    map: (rows) => rows.map(person),
  }),
];
