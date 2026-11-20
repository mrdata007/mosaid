// Automatic e-mails (design 2026-11-20). Writes: one app.* call each; reads: one app.* read function.
// The functions check the rights themselves (owner / own person); the guards repeat the outer gate.
import { customersGetMail, customersSetMail, mailOutboxList, mailPrefsGet, mailPrefsSet, mailSettingsGet, mailSettingsSet, type OpOutput } from '@erp/contract';
import { registerOp } from '../op-registry.js';
import { int, iso, isoOrNull, ok, str, strOrNull } from '../rows.js';

const value = <T>(rows: Record<string, unknown>[]): T => rows[0]?.v as T;
type OutboxRow = OpOutput<typeof mailOutboxList>[number];

export const MAIL_ENTRIES = [
  registerOp(customersSetMail, {
    sql: `SELECT app.set_customer_mail($1, $2, $3, $4) AS done`,
    params: (i) => [i.customerId, i.email, i.language, i.optedOut],
    guard: { permission: 'partners.edit' },
    map: ok,
  }),
  registerOp(customersGetMail, {
    sql: `SELECT app.customer_mail($1) AS v`,
    params: (i) => [i.customerId],
    guard: { permission: 'partners.view' },
    map: (rows) => value(rows),
  }),
  registerOp(mailSettingsGet, {
    sql: `SELECT app.mail_settings_get() AS v`,
    params: () => [],
    guard: 'owner',
    map: (rows) => value(rows),
  }),
  registerOp(mailSettingsSet, {
    sql: `SELECT app.mail_settings_set($1::jsonb) AS done`,
    params: (i) => [JSON.stringify(i.fields)],
    guard: 'owner',
    map: ok,
  }),
  registerOp(mailPrefsGet, {
    sql: `SELECT app.mail_prefs_get() AS v`,
    params: () => [],
    guard: 'member_no_shop',
    map: (rows) => value(rows),
  }),
  registerOp(mailPrefsSet, {
    sql: `SELECT app.mail_prefs_set($1::jsonb) AS done`,
    params: (i) => [JSON.stringify(i.fields)],
    guard: 'member_no_shop',
    map: ok,
  }),
  registerOp(mailOutboxList, {
    sql: `SELECT * FROM app.mail_outbox_list($1)`,
    params: (i) => [i.limit],
    guard: 'owner',
    map: (rows) =>
      rows.map((r) => ({
        id: str(r.id),
        createdAt: iso(r.created_at),
        kind: str(r.kind) as OutboxRow['kind'],
        recipientKind: str(r.recipient_kind) as OutboxRow['recipientKind'],
        recipientName: strOrNull(r.recipient_name),
        periodKey: str(r.period_key),
        status: str(r.status) as OutboxRow['status'],
        attempts: int(r.attempts),
        errorCode: strOrNull(r.error_code),
        sentAt: isoOrNull(r.sent_at),
        createdLocal: str(r.created_local),
        sentLocal: strOrNull(r.sent_local),
      })),
  }),
];
