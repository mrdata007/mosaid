// Mosaid IA drafts (1310): transfer / partner / filing proposals the assistant prepares and a person decides.
// Every rule is in the database functions (rights per kind, HR wall, duplicates, replay on clientEventId).
import {
  aiDraftsAccept,
  aiDraftsAcceptTransfer,
  aiDraftsFilingPropose,
  aiDraftsGet,
  aiDraftsList,
  aiDraftsPartnerCreate,
  aiDraftsReject,
  aiDraftsTransferCreate,
} from '@erp/contract';
import { registerOp, type RegistryEntry } from '../op-registry.js';
import { idOf, ok, snakeKeys, str } from '../rows.js';

/** Present, non-null fields only (the partner rule refuses a null boolean). */
const legalJson = (o: Record<string, unknown>): string =>
  JSON.stringify(snakeKeys(Object.fromEntries(Object.entries(o).filter(([, v]) => v !== null && v !== undefined))));

export const AI_DRAFTS_ENTRIES: readonly RegistryEntry[] = [
  registerOp(aiDraftsTransferCreate, {
    sql: `SELECT app.ai_draft_transfer_create_once($1, $2, $3, $4::jsonb, $5)::text AS id`,
    params: (i) => [
      i.clientEventId,
      i.fromLocationId,
      i.toLocationId,
      JSON.stringify(i.lines.map((l) => ({ item_id: l.itemId, batch_id: l.batchId ?? null, qty_base: l.qtyBase }))),
      i.note,
    ],
    guard: { allOf: ['stock.view_movements', 'purchases.draft'] },
    map: idOf,
  }),
  registerOp(aiDraftsPartnerCreate, {
    sql: `SELECT app.ai_draft_partner_create($1, $2, $3, $4::jsonb, $5)::text AS id`,
    params: (i) => [i.clientEventId, i.partnerKind, i.name, legalJson(i.legal), i.note],
    guard: { anyOf: ['sales.manage', 'purchases.manage'] },
    map: idOf,
  }),
  registerOp(aiDraftsFilingPropose, {
    sql: `SELECT app.ai_draft_filing_propose($1, $2, $3, $4::uuid[], $5::app.chatter_record_type, $6, $7)::text AS id`,
    params: (i) => [i.clientEventId, i.documentId, i.folderId, i.tagIds, i.link?.recordType ?? null, i.link?.recordId ?? null, i.note],
    guard: { permission: 'drive.view' },
    map: idOf,
  }),
  registerOp(aiDraftsGet, {
    sql: `SELECT app.ai_draft_get($1) AS draft`,
    params: (i) => [i.id],
    guard: 'member_no_shop',
    map: (rows) => (rows[0]?.draft ?? null) as never,
  }),
  registerOp(aiDraftsList, {
    sql: `SELECT app.ai_drafts_list($1) AS list`,
    params: (i) => [i.status],
    guard: 'member_no_shop',
    map: (rows) => (Array.isArray(rows[0]?.list) ? rows[0]!.list : []) as never,
  }),
  registerOp(aiDraftsAcceptTransfer, {
    sql: `SELECT app.ai_draft_accept_transfer($1, $2)::text AS id`,
    params: (i) => [i.clientEventId, i.id],
    guard: { permission: 'stock.post' },
    map: (rows) => ({ transferId: str(rows[0]?.id) }),
  }),
  registerOp(aiDraftsAccept, {
    sql: `SELECT app.ai_draft_accept($1)::text AS id`,
    params: (i) => [i.id],
    guard: 'member_no_shop',
    map: (rows) => ({ resultId: str(rows[0]?.id) }),
  }),
  registerOp(aiDraftsReject, {
    sql: `SELECT app.ai_draft_reject($1, $2) AS done`,
    params: (i) => [i.id, i.reason],
    guard: 'member_no_shop',
    map: ok,
  }),
];
