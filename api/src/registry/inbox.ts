// Boîte de réception (0115, 0116, 1220-1222): the public inbox ops, and the internal file ops of
// the /v1/files routes for kind inbox (key, register, open). The reading worker is not here: it runs
// the intake.* functions under app_auth (api/src/inbox/worker.ts), never through /v1/op.
import {
  companySetInboxPublic,
  defineOp,
  inboxAcceptExternal,
  inboxBin,
  inboxBinList,
  inboxConfirmNotHr,
  inboxCounts,
  inboxCreateDraft,
  inboxGet,
  inboxBillArithmetic,
  inboxLinksCreate,
  inboxLinksList,
  inboxLinksRevoke,
  inboxLinksRotate,
  inboxList,
  inboxPublicStatus,
  inboxReclassify,
  inboxReject,
  inboxReleaseFromRh,
  inboxRestore,
  inboxRetry,
  inboxUpload,
  z,
} from '@erp/contract';
import { ApiError } from '../errors.js';
import { checkedInboxItem } from '../agent/verify/inbox.js';
import { MIN_INBOX_LINK_SECRET_LENGTH, signInboxLinkToken } from '../inbox/link-token.js';
import { registerOp, type RegistryEntry } from '../op-registry.js';
import { idOf, int, ok, str } from '../rows.js';

const json = (v: unknown): never => v as never;

function attachToken(row: unknown, secret?: string): Record<string, unknown> {
  const obj = (row ?? {}) as Record<string, unknown>;
  const id = typeof obj.id === 'string' ? obj.id : '';
  const version = typeof obj.version === 'number' ? obj.version : 0;
  const active = obj.active === true;
  const canSign = Boolean(secret && secret.length >= MIN_INBOX_LINK_SECRET_LENGTH && id && version >= 1 && active);
  return {
    ...obj,
    token: canSign ? signInboxLinkToken(id, version, secret!) : null,
  };
}

export function inboxPublicStatusEntry(available: boolean): RegistryEntry {
  return registerOp(inboxPublicStatus, {
    sql: `SELECT s."on", s.is_owner FROM app.inbox_public_status() s`,
    params: () => [],
    guard: 'member_no_shop',
    map: (rows) => {
      const r = rows[0];
      if (!r) throw new ApiError(403, 'not_member');
      return { available, on: r.on === true, isOwner: r.is_owner === true };
    },
  });
}

export function inboxLinksListEntry(secret?: string): RegistryEntry {
  return registerOp(inboxLinksList, {
    sql: `SELECT app.inbox_links_list() AS item`,
    params: () => [],
    guard: { permission: 'inbox.manage' },
    map: (rows) => json(rows.map((r) => attachToken(r.item, secret))),
  });
}

export function inboxLinksCreateEntry(secret?: string): RegistryEntry {
  return registerOp(inboxLinksCreate, {
    sql: `SELECT app.inbox_links_create($1, $2, $3, $4, $5, $6) AS item`,
    params: (i) => [i.label, i.partnerType, i.partnerId, i.expiresDays, i.maxFilesPerDay, i.maxBytesPerDay],
    guard: { permission: 'inbox.manage' },
    map: (rows) => json(attachToken(rows[0]?.item, secret)),
  });
}

export function inboxLinksRotateEntry(secret?: string): RegistryEntry {
  return registerOp(inboxLinksRotate, {
    sql: `SELECT app.inbox_links_rotate($1) AS item`,
    params: (i) => [i.id],
    guard: { permission: 'inbox.manage' },
    map: (rows) => json(attachToken(rows[0]?.item, secret)),
  });
}

export const INBOX_ENTRIES = [
  // inbox.submit (own items) or inbox.view; the function refuses anyone else (forbidden_role).
  registerOp(inboxList, {
    sql: `SELECT app.inbox_list($1, $2, $3, $4, $5, $6) AS item`,
    params: (i) => [i.status, i.class, i.mine, i.limit, i.offset, i.external],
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
    // Keep both RLS policies, including ai_log.view. Never select raw page
    // text or return a proposal. Old readings can lack the printed HT.
    sql: `WITH doc AS MATERIALIZED (SELECT app.inbox_get($1) AS item)
          SELECT item, $2::boolean AS requested,
            CASE WHEN $2 AND item->>'full' = 'true' AND item->>'hrGate' = 'clear'
                   AND item->>'class' = 'supplier_invoice' THEN (
              SELECT jsonb_build_object('ht', p.payload #> '{fields,htCentimes}',
                'vat', p.payload #> '{fields,vatCentimes}', 'lines', (
                SELECT coalesce(jsonb_agg(jsonb_build_object(
                  'ht', l->'htCentimes', 'unit', l->'unitHtCentimes', 'rate', l->'vatRateBp',
                  'allowed', CASE WHEN l->>'vatRateBp' ~ '^[0-9]{1,5}$'
                    THEN app.vat_2026_rate_ok((l->>'vatRateBp')::integer) ELSE false END
                ) ORDER BY n), '[]'::jsonb)
                FROM jsonb_array_elements(CASE WHEN jsonb_typeof(p.payload->'lines') = 'array'
                  THEN p.payload->'lines' ELSE '[]'::jsonb END) WITH ORDINALITY AS e(l,n) WHERE n <= 200
              ))
              FROM public.inbox_items i JOIN public.ai_proposals p ON p.company_id = i.company_id AND p.id = i.ai_proposal_id
              WHERE i.company_id = app.current_company_id() AND i.id = $1 AND p.kind = 'inbox_read'
                AND p.source_ref = 'inbox:' || i.id::text
            ) END AS evidence FROM doc`,
    params: (i) => [i.id, i.includeArithmetic === true],
    guard: { permission: 'inbox.submit' },
    map: ([r]) => json(r?.requested === true ? checkedInboxItem(r.item, r.evidence) : r?.item),
  }),
  registerOp(inboxBillArithmetic, {
    sql: 'SELECT app.inbox_bill_arithmetic($1) AS evidence',
    params: i => [i.id],
    guard: { allOf: ['inbox.process', 'purchases.view', 'purchases.draft', 'partners.view'] },
    map: ([r]) => json(r?.evidence),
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
    sql: `SELECT app.inbox_verified_bill_once($1, $2, $3, $4::jsonb)::text AS id`,
    params: (i) => [i.id, i.supplierId, i.clientEventId ?? null, i.expected ? JSON.stringify(i.expected) : null],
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
  // 1220-1222 (W5-5): external triage, RH gatekeeper confirmation/release, public upload links & switch.
  registerOp(inboxAcceptExternal, {
    sql: `SELECT app.inbox_accept_external($1, $2) AS done`,
    params: (i) => [i.id, i.accept],
    guard: { permission: 'inbox.process' },
    map: ok,
  }),
  registerOp(inboxConfirmNotHr, {
    sql: `SELECT app.inbox_confirm_not_hr($1) AS done`,
    params: (i) => [i.id],
    guard: { permission: 'inbox.process' },
    map: ok,
  }),
  registerOp(inboxReleaseFromRh, {
    sql: `SELECT app.inbox_release_from_rh($1) AS done`,
    params: (i) => [i.id],
    guard: { allOf: ['inbox.process', 'employees.edit'] },
    map: ok,
  }),
  inboxPublicStatusEntry(false),
  registerOp(companySetInboxPublic, {
    sql: `SELECT app.set_company_inbox_public($1::boolean) AS "on"`,
    params: (i) => [i.on],
    guard: 'owner',
    map: (rows) => ({ on: rows[0]?.on === true }),
  }),
  inboxLinksListEntry(undefined),
  inboxLinksCreateEntry(undefined),
  inboxLinksRotateEntry(undefined),
  registerOp(inboxLinksRevoke, {
    sql: `SELECT app.inbox_links_revoke($1) AS done`,
    params: (i) => [i.id],
    guard: { permission: 'inbox.manage' },
    map: ok,
  }),
];

/** Binds server INBOX_PUBLIC availability and INBOX_LINK_SECRET token signing into the registry. */
export function withInboxPublic(
  registry: ReadonlyMap<string, RegistryEntry>,
  opts: { available: boolean; secret?: string },
): ReadonlyMap<string, RegistryEntry> {
  if (!registry.has('inbox_public.status') && !registry.has('inbox_links.list')) return registry;
  const copy = new Map(registry);
  if (copy.get('inbox_public.status')?.op === inboxPublicStatus) {
    copy.set('inbox_public.status', inboxPublicStatusEntry(opts.available));
  }
  if (copy.get('inbox_links.list')?.op === inboxLinksList) {
    copy.set('inbox_links.list', inboxLinksListEntry(opts.secret));
  }
  if (copy.get('inbox_links.create')?.op === inboxLinksCreate) {
    copy.set('inbox_links.create', inboxLinksCreateEntry(opts.secret));
  }
  if (copy.get('inbox_links.rotate')?.op === inboxLinksRotate) {
    copy.set('inbox_links.rotate', inboxLinksRotateEntry(opts.secret));
  }
  return copy;
}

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
