// Mosaid IA drafts (1310): what the assistant PREPARES and a person decides in "Propositions de Mosaid IA".
//   transfer : a stock transfer between two stores; nothing moves until a person validates it (stock.post + PIN).
//   partner  : a new client / supplier record; accepting it creates the record (partners.edit, Checker as usual).
//   filing   : where an existing Drive document should go (folder / tags / linked record); accepting it applies it
//              (drive.upload, folder write). Never on an RH / identity / HR-routed document, never into RH.
// The creates are replay-safe on clientEventId (same id + same content -> the first draft; other content -> invalid_event).
import { z } from 'zod';
import { defineOp } from '../op.js';
import { RecordType } from './chatter.js';
import { Decimal, Id, IdAnswer, Ok, PositiveQty } from './common.js';
import { PartnerLegal } from './partners.js';

export const AiDraftKind = z.enum(['transfer', 'partner', 'filing']);
export const AiDraftStatus = z.enum(['proposed', 'accepted', 'rejected']);
const Note = z.string().trim().max(1000);

export const AiDraftRow = z.strictObject({
  id: Id,
  kind: AiDraftKind,
  status: AiDraftStatus,
  note: z.string().nullable(),
  createdAtLocal: z.string(),
  createdByName: z.string().nullable(),
  decidedAtLocal: z.string().nullable(),
  decidedByName: z.string().nullable(),
  /** The transfer, partner or document the acceptance made / changed. */
  resultId: Id.nullable(),
  rejectReason: z.string().nullable(),
  transfer: z
    .strictObject({
      fromLocationId: Id,
      fromLocationName: z.string().nullable(),
      toLocationId: Id,
      toLocationName: z.string().nullable(),
      lines: z.array(
        z.strictObject({ itemId: Id, itemName: z.string().nullable(), unitCode: z.string().nullable(), batchId: Id.nullable(), batchNumber: z.string().nullable(), qtyBase: Decimal }),
      ),
    })
    .nullable(),
  partner: z
    .strictObject({
      partnerKind: z.enum(['customer', 'supplier']),
      name: z.string(),
      ice: z.string().nullable(),
      legalName: z.string().nullable(),
      city: z.string().nullable(),
      address: z.string().nullable(),
      phone: z.string().nullable(),
      isCompany: z.boolean().nullable(),
    })
    .nullable(),
  filing: z
    .strictObject({
      documentId: Id,
      documentName: z.string().nullable(),
      currentFolderName: z.string().nullable(),
      folderId: Id.nullable(),
      folderName: z.string().nullable(),
      tags: z.array(z.strictObject({ id: Id, name: z.string() })),
      recordType: RecordType.nullable(),
      recordId: Id.nullable(),
    })
    .nullable(),
});

/**
 * stock.view_movements AND purchases.draft. A transfer draft between two active stores (not the damaged place,
 * not a site store hidden from the caller): items, base quantities, optional batch. Moves nothing.
 */
export const aiDraftsTransferCreate = defineOp({
  name: 'ai_drafts.transfer_create',
  input: z.strictObject({
    clientEventId: Id,
    fromLocationId: Id,
    toLocationId: Id,
    lines: z.array(z.strictObject({ itemId: Id, batchId: Id.nullable().default(null), qtyBase: PositiveQty })).min(1).max(200),
    note: Note.nullable().default(null),
  }),
  output: IdAnswer,
});

/**
 * sales.manage OR purchases.manage. A new client / supplier proposal (the partner rule of 0197: ICE stored as digits,
 * invalid -> invalid_ice). A partner of that kind with the same ICE, or a waiting proposal -> 409 duplicate_partner.
 */
export const aiDraftsPartnerCreate = defineOp({
  name: 'ai_drafts.partner_create',
  input: z.strictObject({
    clientEventId: Id,
    partnerKind: z.enum(['customer', 'supplier']),
    name: z.string().trim().min(1).max(200),
    legal: PartnerLegal.pick({ legalName: true, ice: true, city: true, address: true, phone: true, isCompany: true }).default({}),
    note: Note.nullable().default(null),
  }),
  output: IdAnswer,
});

/**
 * drive.view. Where a document should be filed: a folder, tags (added to its own) and / or a linked record (at least
 * one). The document and the target must be visible to the caller and outside the HR wall, else 404 not_found.
 */
export const aiDraftsFilingPropose = defineOp({
  name: 'ai_drafts.filing_propose',
  input: z.strictObject({
    clientEventId: Id,
    documentId: Id,
    folderId: Id.nullable().default(null),
    tagIds: z.array(Id).max(50).default([]),
    link: z.strictObject({ recordType: RecordType, recordId: Id }).nullable().default(null),
    note: Note.nullable().default(null),
  }),
  output: IdAnswer,
});

/** Any member (not the shop phone): one proposal the caller may see (per kind), else null. */
export const aiDraftsGet = defineOp({
  name: 'ai_drafts.get',
  input: z.strictObject({ id: Id }),
  output: AiDraftRow.nullable(),
});

/** Any member (not the shop phone): the latest 200 proposals the caller may see, newest first. */
export const aiDraftsList = defineOp({
  name: 'ai_drafts.list',
  input: z.strictObject({ status: AiDraftStatus.nullable().default('proposed') }),
  output: z.array(AiDraftRow),
});

/** stock.post, PIN step-up (stock moves). A transfer draft -> the multi-line transfer; not proposed -> already_decided. */
export const aiDraftsAcceptTransfer = defineOp({
  name: 'ai_drafts.accept_transfer',
  input: z.strictObject({ clientEventId: Id, id: Id }),
  output: z.strictObject({ transferId: Id }),
  stepUp: true,
});

/** partner: partners.edit (creates the record); filing: drive.upload (applies it). Not proposed -> already_decided. */
export const aiDraftsAccept = defineOp({
  name: 'ai_drafts.accept',
  input: z.strictObject({ id: Id }),
  output: z.strictObject({ resultId: Id }),
});

/** The right that would accept it, or its author. Not proposed -> already_decided. */
export const aiDraftsReject = defineOp({
  name: 'ai_drafts.reject',
  input: z.strictObject({ id: Id, reason: z.string().trim().max(500).nullable().default(null) }),
  output: Ok,
});

export const AI_DRAFTS_OPS = [
  aiDraftsTransferCreate,
  aiDraftsPartnerCreate,
  aiDraftsFilingPropose,
  aiDraftsGet,
  aiDraftsList,
  aiDraftsAcceptTransfer,
  aiDraftsAccept,
  aiDraftsReject,
] as const;
