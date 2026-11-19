// Boîte de réception (0115, slice S1): the public inbox ops, and the internal file ops of the
// /v1/files routes for kind inbox (key, register, open). The reading worker is not here: it runs
// the intake.* functions under app_auth (api/src/inbox/worker.ts), never through /v1/op.
import {
  defineOp,
  inboxBin,
  inboxBinList,
  inboxRestore,
  inboxCounts,
  inboxCreateDraft,
  inboxGet,
  inboxList,
  inboxReclassify,
  inboxReject,
  inboxRetry,
  inboxUpload,
  z,
} from '@erp/contract';
import { registerOp } from '../op-registry.js';
import { idOf, int, ok, str } from '../rows.js';

const json = (v: unknown): never => v as never;

export const INBOX_ENTRIES = [
  // inbox.submit (own items) or inbox.view; the function refuses anyone else (forbidden_role).
  registerOp(inboxList, {
    sql: `SELECT app.inbox_list($1, $2, $3, $4, $5) AS item`,
    params: (i) => [i.status, i.class, i.mine, i.limit, i.offset],
    guard: { permission: 'inbox.submit' },
    map: (rows) => json(rows.map((r) => r.item)),
  }),
  registerOp(inboxCounts, {
    sql: `SELECT c.bucket, c.n FROM app.inbox_counts() c`,
    params: () => [],
    guard: { permission: 'inbox.submit' },
    map: (rows) => rows.map((r) => ({ bucket: str(r.bucket) as never, n: int(r.n) })),
  }),
  // inbox.submit or inbox.view: an item the caller may not see is not_found (same answer as an unknown id).
  registerOp(inboxGet, {
    sql: `SELECT app.inbox_get($1) AS item`,
    params: (i) => [i.id],
    guard: { permission: 'inbox.submit' },
    map: (rows) => json(rows[0]?.item),
  }),
  registerOp(inboxUpload, {
    sql: `SELECT app.inbox_upload_once($1, $2::uuid[], $3)::text AS id`,
    params: (i) => [i.clientEventId, i.fileIds, i.note],
    guard: { permission: 'inbox.submit' },
    map: idOf,
  }),
  registerOp(inboxReclassify, {
    sql: `SELECT app.inbox_reclassify($1, $2) AS done`,
    params: (i) => [i.id, i.class],
    guard: { permission: 'inbox.process' },
    map: ok,
  }),
  registerOp(inboxCreateDraft, {
    sql: `SELECT app.inbox_create_draft($1, $2)::text AS id`,
    params: (i) => [i.id, i.supplierId],
    guard: { permission: 'inbox.process' },
    map: idOf,
  }),
  registerOp(inboxRetry, {
    sql: `SELECT app.inbox_retry($1) AS done`,
    params: (i) => [i.id],
    guard: { permission: 'inbox.process' },
    map: ok,
  }),
  registerOp(inboxReject, {
    sql: `SELECT app.inbox_reject($1) AS done`,
    params: (i) => [i.id],
    guard: { permission: 'inbox.process' },
    map: ok,
  }),
  // 0116 bin: the sender (own open item) or inbox.process; the function decides per item.
  registerOp(inboxBin, {
    sql: `SELECT app.inbox_bin_once($1, $2)::text AS id`,
    params: (i) => [i.clientEventId, i.id],
    guard: { permission: 'inbox.submit' },
    map: idOf,
  }),
  registerOp(inboxRestore, {
    sql: `SELECT app.inbox_restore_once($1, $2)::text AS id`,
    params: (i) => [i.clientEventId, i.id],
    guard: { permission: 'inbox.submit' },
    map: idOf,
  }),
  registerOp(inboxBinList, {
    sql: `SELECT app.inbox_bin_list() AS item`,
    params: () => [],
    guard: { permission: 'inbox.submit' },
    map: (rows) => json(rows.map((r) => r.item)),
  }),
];

// ---- internal (the /v1/files routes) ---------------------------------------------------------

/** The company's data key for an inbox upload (inbox.submit); inserts the server's candidate when none. */
export const filesInboxKey = defineOp({
  name: 'files.inbox_key',
  input: z.strictObject({ candidateId: z.uuid(), candidateWrapped: z.string() }),
  output: z.strictObject({ keyId: z.uuid(), wrappedKey: z.string(), companyId: z.uuid() }),
  shop: true,
});
/** One encrypted inbox page (inbox.submit). */
export const filesRegisterInbox = defineOp({
  name: 'files.register_inbox',
  input: z.strictObject({ id: z.uuid(), mime: z.string(), bytes: z.number().int(), sha256: z.string().regex(/^[0-9a-f]{64}$/), keyId: z.uuid() }),
  output: z.strictObject({ id: z.uuid(), companyId: z.uuid() }),
  shop: true,
});
/** The wrapped key of an inbox page the caller may see (else not_found). */
export const filesOpenInbox = defineOp({
  name: 'files.open_inbox',
  input: z.strictObject({ id: z.uuid() }),
  output: z.strictObject({ keyId: z.uuid(), wrappedKey: z.string() }),
  shop: true,
});

export const INBOX_INTERNAL_ENTRIES = [
  registerOp(filesInboxKey, {
    sql: `SELECT * FROM app.inbox_upload_key($1, $2)`,
    params: (i) => [i.candidateId, i.candidateWrapped],
    guard: { permission: 'inbox.submit' },
    map: (rows) => ({ keyId: str(rows[0]?.key_id), wrappedKey: str(rows[0]?.wrapped_key), companyId: str(rows[0]?.company_id) }),
  }),
  registerOp(filesRegisterInbox, {
    sql: `SELECT app.register_inbox_file($1::uuid, $2::text, $3::integer, $4::text, $5::uuid)::text AS id,
                 app.current_company_id()::text AS company_id`,
    params: (i) => [i.id, i.mime, i.bytes, i.sha256, i.keyId],
    guard: { permission: 'inbox.submit' },
    map: (rows) => ({ id: str(rows[0]?.id), companyId: str(rows[0]?.company_id) }),
  }),
  registerOp(filesOpenInbox, {
    sql: `SELECT * FROM app.inbox_open_file($1)`,
    params: (i) => [i.id],
    guard: 'member',
    map: (rows) => ({ keyId: str(rows[0]?.key_id), wrappedKey: str(rows[0]?.wrapped_key) }),
  }),
];
