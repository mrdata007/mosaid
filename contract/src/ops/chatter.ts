// Chatter (Plan 4b W12a, design docs/superpowers/plans/2026-11-18-plan-4b-chatter.md; database 0045).
// Reading = the record's own See code; writing = chatter.post too. All checks are in the database
// (app.chatter_require). Text is plain text: the web renders it as text nodes only. No op is shop,
// none is step-up.
import { z } from 'zod';
import { defineOp } from '../op.js';
import { Id, IdAnswer, listPage, listQuery, Ok, Timestamp } from './common.js';
import { IsoDate } from './sales.js';

export const RecordType = z.enum([
  'quote', 'sales_order', 'delivery_note', 'invoice', 'customer', 'supplier', 'purchase_order', 'receipt',
  'supplier_invoice', 'payment', 'expense', 'product', 'item', 'production_run', 'project', 'employee',
  'project_task', 'tender', 'guarantee', 'opportunity',
  // 1630: a folder of Marchés > Dossiers (its project's id); construction pack
  'marche_folder',
]);
/**
 * The record types an activity of the caller's systray can sit on: RecordType plus the two the server plans by itself (no
 * chatter input op takes them): a Calculateur calculation (1448-1449: « À chiffrer », calc.ask_price) and a public contract
 * (0131: « Demander la mainlevée » after the final reception). A type missing here fails the caller's whole list.
 */
export const ActivityRecordType = z.enum([...RecordType.options, 'calc_estimate', 'public_contract']);
const Ref = { recordType: RecordType, recordId: Id };
export const DueState = z.enum(['overdue', 'today', 'planned']);
const Body = z.string().trim().min(1).max(4000);

export const chatterSummary = defineOp({
  name: 'chatter.summary',
  input: z.strictObject(Ref),
  output: z.strictObject({
    followerCount: z.number().int(),
    iFollow: z.boolean(),
    plannedActivities: z.number().int(),
    canPost: z.boolean(),
    attachments: z.number().int(),
  }),
});

export const ThreadItem = z.strictObject({
  id: z.string(),
  /** Exact instant as the database prints it: hand it back unchanged in `before.at` (0046). */
  cursorAt: z.string(),
  kind: z.enum(['note', 'activity_done', 'tracking', 'created']),
  at: Timestamp,
  authorId: Id.nullable(),
  authorName: z.string().nullable(),
  authorFace: z.string().nullable(),
  /** Plain text (notes and activity_done only). */
  body: z.string().nullable(),
  /** Tracking lines: which field, its kind, old / new as text (status codes, names, centimes). */
  labelKey: z.string().nullable(),
  valueKind: z.enum(['status', 'text', 'date', 'money', 'customer', 'supplier', 'user']).nullable(),
  oldValue: z.string().nullable(),
  newValue: z.string().nullable(),
});

/** A feed, newest first, keyset paging on (at, id). q: notes only (plain substring). */
export const chatterThread = defineOp({
  name: 'chatter.thread',
  input: z.strictObject({
    ...Ref,
    before: z.strictObject({ at: Timestamp, id: z.string().min(1).max(200) }).nullable().default(null),
    limit: z.number().int().min(1).max(50).default(30),
    q: z.string().trim().min(1).max(100).nullable().default(null),
  }),
  output: z.strictObject({ items: z.array(ThreadItem), hasMore: z.boolean() }),
});

export const notesPost = defineOp({
  name: 'notes.post',
  /** mentions: the colleagues named with @ (team_chat.work_people); with Messages on they are told, and follow the record from then on. */
  input: z.strictObject({ ...Ref, body: Body, clientEventId: Id, mentions: z.array(Id).max(20).default([]) }),
  output: IdAnswer,
});

/** Its author within 24 hours, or an owner. */
export const notesDelete = defineOp({ name: 'notes.delete', input: z.strictObject({ noteId: Id }), output: Ok });

export const Activity = z.strictObject({
  id: Id,
  activityTypeId: Id,
  typeKey: z.string(),
  typeName: z.string(),
  typeIcon: z.string().nullable(),
  summary: z.string(),
  note: z.string(),
  dueDate: IsoDate,
  dueState: DueState,
  assignedUserId: Id,
  assignedName: z.string(),
  createdBy: Id,
  createdAt: Timestamp,
});
export const activitiesForRecord = defineOp({ name: 'activities.for_record', input: z.strictObject(Ref), output: z.array(Activity) });

export const activitiesPlan = defineOp({
  name: 'activities.plan',
  input: z.strictObject({
    ...Ref,
    activityTypeId: Id,
    summary: z.string().trim().max(200).default(''),
    note: z.string().trim().max(2000).default(''),
    dueDate: IsoDate,
    assignedUserId: Id,
    clientEventId: Id,
  }),
  output: IdAnswer,
});
export const activitiesDone = defineOp({
  name: 'activities.done',
  input: z.strictObject({ activityId: Id, feedback: z.string().trim().max(2000).nullable().default(null) }),
  output: Ok,
});
export const activitiesCancel = defineOp({ name: 'activities.cancel', input: z.strictObject({ activityId: Id }), output: Ok });
/** A key left null keeps its value. */
export const activitiesReschedule = defineOp({
  name: 'activities.reschedule',
  input: z.strictObject({
    activityId: Id,
    dueDate: IsoDate.nullable().default(null),
    assignedUserId: Id.nullable().default(null),
    summary: z.string().trim().max(200).nullable().default(null),
  }),
  output: Ok,
});

export const MyActivity = z.strictObject({
  id: Id,
  recordType: ActivityRecordType,
  recordId: Id,
  recordLabel: z.string().nullable(),
  activityTypeId: Id,
  typeKey: z.string(),
  typeName: z.string(),
  typeIcon: z.string().nullable(),
  summary: z.string(),
  dueDate: IsoDate,
  dueState: DueState,
});
/** The caller's own planned activities. Filters: due states, OR-ed. Search: summary (contains). */
export const ActivitiesQuery = listQuery({
  filters: ['overdue', 'today', 'planned'],
  groupBys: ['type', 'record_type', 'due_state'],
  searchFields: ['summary'],
  sortFields: ['due_date'],
  defaultSort: { field: 'due_date', dir: 'asc' },
});
export const activitiesMine = defineOp({ name: 'activities.mine', input: ActivitiesQuery, output: listPage(MyActivity) });

/** Systray clock: the caller's planned activities per record type. */
export const activitiesMySummary = defineOp({
  name: 'activities.my_summary',
  input: z.strictObject({}),
  output: z.array(
    z.strictObject({ recordType: ActivityRecordType, overdue: z.number().int(), today: z.number().int(), planned: z.number().int() }),
  ),
});

export const ActivityType = z.strictObject({
  id: Id,
  key: z.string(),
  name: z.string(),
  icon: z.string().nullable(),
  defaultDays: z.number().int(),
  sort: z.number().int(),
  active: z.boolean(),
});
export const activityTypesList = defineOp({ name: 'activity_types.list', input: z.strictObject({}), output: z.array(ActivityType) });
/** company.edit. id absent = create (key required). */
export const activityTypesSave = defineOp({
  name: 'activity_types.save',
  input: z.strictObject({
    id: Id.nullable().default(null),
    key: z.string().regex(/^[a-z_]{1,40}$/).nullable().default(null),
    name: z.string().trim().min(1).max(60),
    icon: z.string().trim().max(60).nullable().default(null),
    defaultDays: z.number().int().min(0).max(365).default(0),
    sort: z.number().int().min(0).max(1000).default(0),
    active: z.boolean().default(true),
  }),
  output: IdAnswer,
});

const Person = z.strictObject({ userId: Id, displayName: z.string(), facePhotoPath: z.string().nullable() });
export const followersList = defineOp({ name: 'followers.list', input: z.strictObject(Ref), output: z.array(Person) });
export const followersFollow = defineOp({ name: 'followers.follow', input: z.strictObject(Ref), output: Ok });
export const followersUnfollow = defineOp({ name: 'followers.unfollow', input: z.strictObject(Ref), output: Ok });
export const followersAdd = defineOp({ name: 'followers.add', input: z.strictObject({ ...Ref, userId: Id }), output: Ok });
export const followersRemove = defineOp({ name: 'followers.remove', input: z.strictObject({ ...Ref, userId: Id }), output: Ok });

/** Active non-shop members of the company (assignee / follower pickers), at most 20. */
export const membersPick = defineOp({
  name: 'members.pick',
  input: z.strictObject({ q: z.string().trim().min(1).max(60).nullable().default(null) }),
  output: z.array(Person),
});

export const CHATTER_OPS = [
  chatterSummary,
  chatterThread,
  notesPost,
  notesDelete,
  activitiesForRecord,
  activitiesPlan,
  activitiesDone,
  activitiesCancel,
  activitiesReschedule,
  activitiesMine,
  activitiesMySummary,
  activityTypesList,
  activityTypesSave,
  followersList,
  followersFollow,
  followersUnfollow,
  followersAdd,
  followersRemove,
  membersPick,
] as const;
