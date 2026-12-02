// W5-3 Debt collection reminders operation registry (migrations 1200-1202).
// Every SQL text is a fixed literal with $n parameters; every write op is one app.* call.
import {
  collectionLogShare,
  collectionPause,
  collectionPrepare,
  collectionQueue,
  collectionResume,
  collectionSettingsGet,
  collectionSettingsSet,
  customersLateStatus,
  defineOp,
  z,
  type OpOutput,
} from '@erp/contract';
import { registerOp } from '../op-registry.js';
import { bool, idOf, int, isoOrNull, ok, str, strOrNull } from '../rows.js';

const value = <T>(rows: Record<string, unknown>[]): T => rows[0]?.v as T;
type QueueRow = OpOutput<typeof collectionQueue>[number];

export const COLLECTION_ENTRIES = [
  registerOp(collectionSettingsGet, {
    sql: `SELECT app.collection_settings_get() AS v`,
    params: () => [],
    guard: { permission: 'collection.view' },
    map: (rows) => value(rows),
  }),
  registerOp(collectionSettingsSet, {
    sql: `SELECT app.collection_settings_set($1::jsonb) AS done`,
    params: (i) => [JSON.stringify(i.fields)],
    guard: 'owner',
    map: ok,
  }),
  registerOp(collectionQueue, {
    sql: `SELECT * FROM app.collection_queue($1::date)`,
    params: (i) => [i.asOf ?? null],
    guard: { permission: 'collection.view' },
    map: (rows) =>
      rows.map((r) => ({
        customerId: str(r.customer_id),
        customerName: str(r.customer_name),
        customerEmail: strOrNull(r.customer_email),
        emailOptedOut: bool(r.email_opted_out),
        preferredLanguage: (r.preferred_language === 'ar' ? 'ar' : 'fr') as QueueRow['preferredLanguage'],
        totalOpenCentimes: int(r.total_open_centimes),
        unpausedOpenCentimes: int(r.unpaused_open_centimes),
        oldestDaysLate: int(r.oldest_days_late),
        invoiceCount: int(r.invoice_count),
        nextStepDays: r.next_step_days === null || r.next_step_days === undefined ? null : int(r.next_step_days),
        lastReminderAt: isoOrNull(r.last_reminder_at),
        lastReminderLocal: strOrNull(r.last_reminder_local),
        lastReminderChannel: strOrNull(r.last_reminder_channel) as QueueRow['lastReminderChannel'],
        paused: bool(r.paused),
        pauseId: strOrNull(r.pause_id),
        pauseReason: strOrNull(r.pause_reason),
        pauseUntil: r.pause_until ? String(r.pause_until).slice(0, 10) : null,
        invoices: (r.invoices ?? []) as QueueRow['invoices'],
      })),
  }),
  registerOp(collectionPrepare, {
    sql: `SELECT app.collection_prepare($1::uuid, $2::uuid[], $3::date) AS v`,
    params: (i) => [i.customerId, i.invoiceIds ?? null, i.asOf ?? null],
    guard: { permission: 'collection.view' },
    map: (rows) => value(rows),
  }),
  registerOp(collectionLogShare, {
    sql: `SELECT app.collection_log($1::uuid, $2, $3::uuid[], NULL, $4::date)::text AS id`,
    params: (i) => [i.customerId, i.channel, i.invoiceIds, i.asOf ?? null],
    guard: { permission: 'collection.send' },
    map: idOf,
  }),
  registerOp(collectionPause, {
    sql: `SELECT app.collection_pause($1, $2::uuid, $3, $4::date)::text AS id`,
    params: (i) => [i.scope, i.refId, i.reason, i.untilOn ?? null],
    guard: { permission: 'collection.send' },
    map: idOf,
  }),
  registerOp(collectionResume, {
    sql: `SELECT app.collection_resume($1::uuid) AS done`,
    params: (i) => [i.pauseId],
    guard: { permission: 'collection.send' },
    map: ok,
  }),
  registerOp(customersLateStatus, {
    sql: `SELECT app.customer_late_status($1::uuid, $2::date) AS v`,
    params: (i) => [i.customerId, i.asOf ?? null],
    guard: { permission: 'sales.view' },
    map: (rows) => value(rows),
  }),
];

// Internal ops used exclusively by POST /v1/collection/send-email (never reachable via /v1/op).
export const collectionManualEmailClaimOp = defineOp({
  name: 'collection._manual_email_claim',
  input: z.strictObject({
    customerId: z.uuid(),
    invoiceIds: z.array(z.uuid()).nullable(),
    asOf: z.string().nullable(),
  }),
  output: z.record(z.string(), z.unknown()),
});

export const collectionManualEmailFinishOp = defineOp({
  name: 'collection._manual_email_finish',
  input: z.strictObject({
    outboxId: z.uuid(),
    customerId: z.uuid(),
    invoiceIds: z.array(z.uuid()),
    status: z.enum(['sent', 'failed', 'unknown']),
    error: z.string().nullable(),
    asOf: z.string().nullable(),
  }),
  output: z.strictObject({ reminderId: z.string().nullable() }),
});

export const COLLECTION_INTERNAL_ENTRIES = [
  registerOp(collectionManualEmailClaimOp, {
    sql: `SELECT app.collection_manual_email_claim($1::uuid, $2::uuid[], $3::date) AS v`,
    params: (i) => [i.customerId, i.invoiceIds, i.asOf],
    guard: { permission: 'collection.send' },
    map: (rows) => value(rows),
  }),
  registerOp(collectionManualEmailFinishOp, {
    sql: `SELECT app.collection_manual_email_finish($1::uuid, $2::uuid, $3::uuid[], $4, $5, $6::date)::text AS id`,
    params: (i) => [i.outboxId, i.customerId, i.invoiceIds, i.status, i.error, i.asOf],
    guard: { permission: 'collection.send' },
    map: (rows) => ({ reminderId: strOrNull(rows[0]?.id) }),
  }),
];
