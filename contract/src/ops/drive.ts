// Drive ("Documents", plan 2026-11-18-plan-new-apps.md §3; database 0064). Folders ("espaces de
// travail") with role rules, documents with versions, tags, a link to one record, a bin, a log.
//
// Bytes travel through the file routes, never through an op:
//   1. POST /v1/files?id=<new uuid>&kind=drive   body = the file (raw bytes, at most 25 MB;
//      DRIVE_FILE_MAX_BYTES). Allowed by the first bytes: pdf, jpeg, png, webp, docx, xlsx, plain
//      text (csv / txt -> text/plain). Refused: everything else (exe, zip, docm / xlsm, html, svg,
//      old .doc / .xls, ...) -> 400 invalid_file. Over 25 MB -> 413 too_large (before the body is read
//      when Content-Length says so). Needs drive.upload; read-only / blocked company -> 403
//      account_read_only / account_blocked before any byte is read. Over the company quota -> 409
//      quota_exceeded. The same id with the same bytes again = the same file (retry-safe).
//   2. drive_documents.create { fileId } (a new document) or drive_documents.new_version { fileId }.
//      A file id is used by ONE create / new_version, by the person who uploaded it.
//   3. GET /v1/files/:fileId  the bytes, if the caller may read a document version pointing to it
//      (else 404). Images and PDF: Content-Disposition inline; every other type: attachment. Each
//      GET writes one 'download' line in the log (also when the company is read-only).
// Files are encrypted on the server disk (AES-256-GCM, a key per company); nothing changes for a
// client.
//
// Rights (0064): drive.view opens the app; drive.upload creates / changes documents; drive.manage
// does folders, rules, tags, lock, bin. A folder rule narrows it: the nearest folder (itself, then its
// parents) with rules decides read / write per role; no rule anywhere = everyone with the codes.
// Owners always pass. A document linked to a record is visible only to who may see that record.
// Errors: not visible / other company -> 404 not_found; visible read-only -> 403 forbidden_role;
// in the bin or locked -> 409 invalid_transition; bin refused (posted invoice, payment, Marchés
// record) -> 409 document_linked; same name among sibling folders / tags -> 409 code_taken.
// Op names have one dot (defineOp rule): drive_folders.*, drive_documents.*, drive_versions.*,
// drive_tags.*, drive_events.*, drive.usage, drive.record_documents. None is shop, none step-up.
import { z } from 'zod';
import { defineOp } from '../op.js';
import { RecordType } from './chatter.js';
import { Id, IdAnswer, listPage, listQuery, Ok, Timestamp, GroupKey } from './common.js';
import { IsoDate } from './sales.js';

export const DRIVE_FILE_MAX_BYTES = 25 * 1024 * 1024;
export const DRIVE_MIMES = [
  'application/pdf',
  'image/jpeg',
  'image/png',
  'image/webp',
  'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  'text/plain',
] as const;
export const DriveMime = z.enum(DRIVE_MIMES);
/** Shown in the page (inline); every other Drive type is download-only. */
export const DRIVE_INLINE_MIMES: readonly string[] = ['application/pdf', 'image/jpeg', 'image/png', 'image/webp'];

export const DriveLevel = z.enum(['none', 'read', 'write']);
/** 'chantiers' (0079): made at a company's first chantier (Chantiers / <year> / <site>). */
export const DRIVE_SYSTEM_KEYS = ['societe', 'ventes', 'achats', 'rh', 'projets', 'marches', 'inbox_classes', 'chantiers'] as const;
export const DriveSystemKey = z.enum(DRIVE_SYSTEM_KEYS);
/** expires_on vs Casablanca today: expired (past), soon (within 30 days), valid; null = no date. M-DO-31 colours red / orange / green. */
export const DriveExpiry = z.enum(['expired', 'soon', 'valid']);
export const DriveSource = z.enum(['upload', 'inbox', 'generated']);
/** Paper type for M-DO-31 / Marchés (free key, lower snake case; the vault list comes with MP1). */
export const DocType = z.string().regex(/^[a-z][a-z0-9_]{0,39}$/);
const FolderName = z.string().trim().min(1).max(120);
const DocName = z.string().trim().min(1).max(200);
const TagName = z.string().trim().min(1).max(60);
const Position = z.number().int().min(0).max(100_000);
const ClientEvent = { clientEventId: Id };
export const DriveLink = z.strictObject({ recordType: RecordType, recordId: Id });

// ---- folders ------------------------------------------------------------------------------------

export const DRIVE_IDENTITY_TYPES = ['cin', 'cni', 'carte_sejour', 'passeport'] as const;

export const DriveFolder = z.strictObject({
  identityTypeRequired: z.literal(true).optional(),
  id: Id,
  parentId: Id.nullable(),
  name: z.string(),
  position: z.number().int(),
  systemKey: DriveSystemKey.nullable(),
  description: z.string(),
  archived: z.boolean(),
  /** The caller's level here ('none' only for drive.manage holders, who see every folder). */
  level: DriveLevel,
  /** Documents of this folder the caller can see, bin excluded. */
  documentCount: z.number().int(),
});

/** The tree as the caller may see it (drive.view): sorted by parent, position, name. */
export const driveFoldersList = defineOp({
  name: 'drive_folders.list',
  input: z.strictObject({ includeArchived: z.boolean().default(false) }),
  output: z.array(DriveFolder),
});

export const DriveAccessRule = z.strictObject({ roleId: Id, level: z.enum(['read', 'write']) });
/** One folder (DO-11 form). `access` = its own rules (empty without drive.manage, or when it inherits). */
export const driveFoldersGet = defineOp({
  name: 'drive_folders.get',
  input: z.strictObject({ id: Id }),
  output: DriveFolder.extend({
    access: z.array(DriveAccessRule.extend({ roleName: z.string().nullable() })),
    /** The folder whose rules apply here (itself, a parent), null = no rule anywhere (drive.manage only, else null). */
    rulesFromFolderId: Id.nullable(),
  }).nullable(),
});

/** Explicit per-document workflows. Configuration is for managers, execution is
 * restricted to actions whose source and destination the operator can write. */
export const DriveWorkspaceAction = z.strictObject({
  id: Id,
  folderId: Id,
  label: z.string().trim().min(1).max(80),
  destinationId: Id.nullable(),
  tagId: Id.nullable(),
  revision: z.number().int().positive().max(2_147_483_647),
  enabled: z.boolean(),
});

export const driveActionsList = defineOp({
  name: 'drive_actions.list',
  input: z.strictObject({ folderId: Id, config: z.boolean().default(false) }),
  output: z.array(DriveWorkspaceAction),
});

export const driveActionsSave = defineOp({
  name: 'drive_actions.save',
  input: z.strictObject({
    ...ClientEvent,
    ...DriveWorkspaceAction.shape,
    id: Id.nullable().default(null),
    revision: z.number().int().nonnegative().max(2_147_483_647).default(0),
    enabled: z.boolean().default(true),
  }).refine(i => (i.id === null) === (i.revision === 0)
    && (i.destinationId !== null || i.tagId !== null) && i.destinationId !== i.folderId),
  output: IdAnswer,
});

export const driveActionsRun = defineOp({
  name: 'drive_actions.run',
  input: z.strictObject({ ...ClientEvent, documentId: Id, actionId: Id, revision: DriveWorkspaceAction.shape.revision }),
  output: IdAnswer,
});

/** Create (id null, under parentId) or update name / description / position (drive.manage). */
export const driveFoldersSave = defineOp({
  name: 'drive_folders.save',
  input: z.strictObject({
    ...ClientEvent,
    id: Id.nullable().default(null),
    parentId: Id.nullable().default(null),
    name: FolderName,
    description: z.string().trim().max(2000).default(''),
    position: Position.nullable().default(null),
  }),
  output: IdAnswer,
});
/** parentId null = top level. System folders and cycles -> invalid_transition. */
export const driveFoldersMove = defineOp({ name: 'drive_folders.move', input: z.strictObject({ id: Id, parentId: Id.nullable() }), output: Ok });
export const driveFoldersArchive = defineOp({ name: 'drive_folders.archive', input: z.strictObject({ id: Id, archived: z.boolean() }), output: Ok });
/** Replaces the folder's rules; [] = inherit the parent's again. The owner role is never listed (invalid_event). */
export const driveFoldersSetAccess = defineOp({
  name: 'drive_folders.set_access',
  input: z.strictObject({ folderId: Id, rules: z.array(DriveAccessRule).max(100) }),
  output: Ok,
});
export const DriveAccessRole = z.strictObject({ id: Id, name: z.string() });
/** Active non-owner company roles available for folder access rules (drive.manage; no permission codes). */
export const driveFoldersRoles = defineOp({
  name: 'drive_folders.roles',
  input: z.strictObject({}),
  output: z.array(DriveAccessRole),
});

// ---- documents ----------------------------------------------------------------------------------

/**
 * 0107: the state of the record a document is linked to (null = no link). 'cancelled' = the record
 * was cancelled / rejected / refused: the screen shows "Annulé". 'missing' = the record is gone.
 */
export const DRIVE_LINKED_STATES = ['draft', 'active', 'cancelled', 'missing'] as const;
export const DriveLinkedState = z.enum(DRIVE_LINKED_STATES);
/**
 * 0107: the record types whose documents MAY be deleted for good, and only when the record was cancelled
 * from its draft, never posted / confirmed / numbered (the server's `deletable` on each document says so;
 * Moroccan keeping of accounting papers). Sales orders are born confirmed: never. Payments, tenders,
 * guarantees, contracts, décomptes: never.
 */
export const DRIVE_DELETABLE_WHEN_CANCELLED = ['purchase_order', 'invoice', 'delivery_note', 'receipt', 'supplier_invoice', 'expense'] as const;

export const DriveDocument = z.strictObject({
  id: Id,
  folderId: Id,
  folderName: z.string().nullable(),
  name: z.string(),
  currentVersion: z.number().int(),
  /** The current version's file: GET /v1/files/:fileId. */
  fileId: Id,
  mime: DriveMime,
  bytes: z.number().int(),
  ownerId: Id,
  ownerName: z.string().nullable(),
  linkedType: RecordType.nullable(),
  linkedId: Id.nullable(),
  /** 0107: state of the linked record (null without a link). */
  linkedRecordState: DriveLinkedState.nullable(),
  /**
   * 0107: the linked record was cancelled without ever being posted / confirmed (from its draft): a
   * drive.manage holder may delete the document for good. False for a record posted then cancelled
   * (kept: "Annulé", no delete).
   */
  deletable: z.boolean(),
  source: DriveSource,
  docType: z.string().nullable(),
  issuedOn: IsoDate.nullable(),
  expiresOn: IsoDate.nullable(),
  expiryState: DriveExpiry.nullable(),
  locked: z.boolean(),
  trashedAt: Timestamp.nullable(),
  createdAt: Timestamp,
  updatedAt: Timestamp,
  tagIds: z.array(Id),
});

/**
 * Filters (AND): mine (I own it), locked, linked / unlinked (OR between the two), expiring (expires
 * within 30 days, not past) / expired (OR between the two), trashed (the bin INSTEAD of the live
 * documents). folderId: exactly that folder (not its children). tagIds: every tag listed. linked:
 * documents of one record. Search: name (substring, case-insensitive).
 * docType: only the documents of that exact type (null = all types), e.g. 'attestation_fiscale'.
 * anyVaultType: only documents whose type is one of the company vault papers (VAULT_DOC_TYPES);
 * with docType both must hold. Both only narrow the rows: folder access, drive_level and the bin
 * rules still apply first.
 */
export const DriveDocumentsQuery = listQuery({
  filters: ['mine', 'locked', 'linked', 'unlinked', 'expiring', 'expired', 'trashed'],
  groupBys: ['folder', 'owner', 'doc_type', 'expiry'],
  searchFields: ['name'],
  sortFields: ['name', 'created', 'updated', 'expires'],
  defaultSort: { field: 'updated', dir: 'desc' },
}).extend({
  folderId: Id.nullable().default(null),
  tagIds: z.array(Id).max(20).default([]),
  linked: DriveLink.nullable().default(null),
  docType: DocType.nullable().default(null),
  anyVaultType: z.boolean().default(false),
  ...GroupKey,
});
export const driveDocumentsList = defineOp({ name: 'drive_documents.list', input: DriveDocumentsQuery, output: listPage(DriveDocument) });

/** Visible documents per folder (the workspace panel counters): live ones, or the bin. */
export const driveDocumentsAggregate = defineOp({
  name: 'drive_documents.aggregate',
  input: z.strictObject({ trashed: z.boolean().default(false) }),
  output: z.array(z.strictObject({ folderId: Id, count: z.number().int() })),
});

/** null = not visible. canWrite: drive.upload, folder write, not in the bin, not locked. canManage: drive.manage. */
export const driveDocumentsGet = defineOp({
  name: 'drive_documents.get',
  input: z.strictObject({ id: Id }),
  output: DriveDocument.extend({ canWrite: z.boolean(), canManage: z.boolean() }).nullable(),
});

export const driveDocumentsCreate = defineOp({
  name: 'drive_documents.create',
  input: z.strictObject({
    ...ClientEvent,
    folderId: Id,
    name: DocName,
    fileId: Id,
    linked: DriveLink.nullable().default(null),
    docType: DocType.nullable().default(null),
    issuedOn: IsoDate.nullable().default(null),
    expiresOn: IsoDate.nullable().default(null),
  }),
  output: IdAnswer,
});
export const driveDocumentsNewVersion = defineOp({
  name: 'drive_documents.new_version',
  input: z.strictObject({ ...ClientEvent, documentId: Id, fileId: Id, note: z.string().trim().max(500).default('') }),
  output: z.strictObject({ versionNo: z.number().int() }),
});
export const driveDocumentsRename = defineOp({ name: 'drive_documents.rename', input: z.strictObject({ id: Id, name: DocName }), output: Ok });
/** Type and dates (M-DO-31); null clears. */
export const driveDocumentsSetDetails = defineOp({
  name: 'drive_documents.set_details',
  input: z.strictObject({ id: Id, docType: DocType.nullable(), issuedOn: IsoDate.nullable(), expiresOn: IsoDate.nullable() }),
  output: Ok,
});
export const driveDocumentsMove = defineOp({ name: 'drive_documents.move', input: z.strictObject({ id: Id, folderId: Id }), output: Ok });
/** Replaces the tags. */
export const driveDocumentsSetTags = defineOp({ name: 'drive_documents.set_tags', input: z.strictObject({ id: Id, tagIds: z.array(Id).max(50) }), output: Ok });
/** One record per document; the caller must see the record. */
export const driveDocumentsLink = defineOp({ name: 'drive_documents.link', input: z.strictObject({ id: Id, recordType: RecordType, recordId: Id }), output: Ok });
export const driveDocumentsUnlink = defineOp({ name: 'drive_documents.unlink', input: z.strictObject({ id: Id }), output: Ok });
export const driveDocumentsLock = defineOp({ name: 'drive_documents.lock', input: z.strictObject({ id: Id, locked: z.boolean() }), output: Ok });
export const driveDocumentsTrash = defineOp({ name: 'drive_documents.trash', input: z.strictObject({ id: Id }), output: Ok });
export const driveDocumentsRestore = defineOp({ name: 'drive_documents.restore', input: z.strictObject({ id: Id }), output: Ok });
/**
 * 0107, Ali: documents of a cancelled record are kept (never purged); only the company decides to
 * delete one. drive.manage, fresh PIN, confirmPermanent must be true. Only a document whose
 * `deletable` is true (record cancelled from its draft, never posted); else 409 document_linked.
 * clientEventId (optional, money rule): the same id again answers ok, nothing done twice. Gone for good: versions, file, bytes (removed by the nightly purge). The Drive
 * log keeps one line "supprimé définitivement" with who and when, nothing of the content.
 */
export const driveDocumentsDeletePermanently = defineOp({
  name: 'drive_documents.delete_permanently',
  input: z.strictObject({ id: Id, confirmPermanent: z.literal(true), clientEventId: Id.optional() }),
  output: Ok,
  stepUp: true,
});

// ---- versions -----------------------------------------------------------------------------------

export const DriveVersion = z.strictObject({
  versionNo: z.number().int(),
  fileId: Id,
  mime: DriveMime,
  bytes: z.number().int(),
  sha256: z.string(),
  note: z.string(),
  /** A restore: the version it copies. */
  restoredFrom: z.number().int().nullable(),
  createdBy: Id,
  createdByName: z.string().nullable(),
  createdAt: Timestamp,
});
/** Newest first; [] when the document is not visible. */
export const driveVersionsList = defineOp({ name: 'drive_versions.list', input: z.strictObject({ documentId: Id }), output: z.array(DriveVersion) });
/** Restore = a new version (n + 1) with the old file. Restoring the current version -> invalid_transition. */
export const driveVersionsRestore = defineOp({
  name: 'drive_versions.restore',
  input: z.strictObject({ ...ClientEvent, documentId: Id, versionNo: z.number().int().min(1) }),
  output: z.strictObject({ versionNo: z.number().int() }),
});

// ---- tags ---------------------------------------------------------------------------------------

export const DriveTag = z.strictObject({ id: Id, name: z.string(), color: z.number().int(), position: z.number().int() });
export const DriveTagCategory = z.strictObject({
  id: Id,
  name: z.string(),
  /** null = offered in every folder. */
  folderId: Id.nullable(),
  position: z.number().int(),
  tags: z.array(DriveTag),
});
export const driveTagsList = defineOp({ name: 'drive_tags.list', input: z.strictObject({}), output: z.array(DriveTagCategory) });
export const driveTagsSave = defineOp({
  name: 'drive_tags.save',
  input: z.strictObject({
    id: Id.nullable().default(null),
    categoryId: Id,
    name: TagName,
    color: z.number().int().min(0).max(11).nullable().default(null),
    position: Position.nullable().default(null),
  }),
  output: IdAnswer,
});
export const driveTagsSaveCategory = defineOp({
  name: 'drive_tags.save_category',
  input: z.strictObject({
    id: Id.nullable().default(null),
    name: TagName,
    folderId: Id.nullable().default(null),
    position: Position.nullable().default(null),
  }),
  output: IdAnswer,
});

// ---- log, usage, record smart button ------------------------------------------------------------

export const DRIVE_ACTIONS = [
  'view', 'download', 'upload', 'new_version', 'version_restore', 'rename', 'details', 'move', 'tag', 'link', 'unlink',
  'lock', 'unlock', 'trash', 'restore', 'purge', 'folder_create', 'folder_update', 'folder_move', 'folder_archive',
  'folder_unarchive', 'rights',
] as const;
export const DriveEvent = z.strictObject({
  /** Paging key: pass the last one back as `beforeSeq`. */
  seq: z.string(),
  at: Timestamp,
  userId: Id,
  userName: z.string().nullable(),
  action: z.enum(DRIVE_ACTIONS),
  documentId: Id.nullable(),
  folderId: Id.nullable(),
  versionNo: z.number().int().nullable(),
  detail: z.record(z.string(), z.unknown()).nullable(),
});
/** The log (owners and audit.view), newest first. Filter by one document or one folder. */
export const driveEventsList = defineOp({
  name: 'drive_events.list',
  input: z.strictObject({
    documentId: Id.nullable().default(null),
    folderId: Id.nullable().default(null),
    beforeSeq: z.string().regex(/^[0-9]{1,19}$/).nullable().default(null),
    limit: z.number().int().min(1).max(100).default(50),
  }),
  output: z.strictObject({ rows: z.array(DriveEvent), hasMore: z.boolean() }),
});

/** M-DO-30 storage meter. */
export const driveUsage = defineOp({
  name: 'drive.usage',
  input: z.strictObject({}),
  output: z.strictObject({ bytesUsed: z.number().int(), quotaBytes: z.number().int() }),
});

/**
 * 0101: the company's keeping periods (DO-90 "Délai de suppression"), read by every Drive user. The
 * nightly purge (api/src/cli/purge-drive.ts) removes for good: a document in the bin after binDays,
 * a refused worker's ID and face photos refusedPhotoDays after the refusal, the ID photo of a worker
 * who left leftWorkerMonths after leaving, an upload never attached after unattachedHours.
 */
export const DriveRetention = z.strictObject({
  binDays: z.number().int(),
  refusedPhotoDays: z.number().int(),
  leftWorkerMonths: z.number().int(),
  unattachedHours: z.number().int(),
});
export const driveRetention = defineOp({ name: 'drive.retention', input: z.strictObject({}), output: DriveRetention });

/**
 * OWNER ONLY (the database refuses anyone else: forbidden_role), fresh PIN. Changes any of the four
 * periods; the ones left out keep their value. Bounds: bin 7-3650 days, refused photos 1-3650 days,
 * worker who left 1-120 months, unattached 24-720 hours (else invalid_event).
 */
export const driveSetRetention = defineOp({
  name: 'drive.set_retention',
  input: z.strictObject({
    binDays: z.number().int().min(7).max(3650).optional(),
    refusedPhotoDays: z.number().int().min(1).max(3650).optional(),
    leftWorkerMonths: z.number().int().min(1).max(120).optional(),
    unattachedHours: z.number().int().min(24).max(720).optional(),
  }),
  output: Ok,
  stepUp: true,
});

/** Smart button "Documents N" + chatter paperclip (W12b): live documents of one record the caller may see (at most 80, newest first). */
export const driveRecordDocuments = defineOp({
  name: 'drive.record_documents',
  input: z.strictObject({ recordType: RecordType, recordId: Id }),
  output: z.strictObject({ count: z.number().int(), rows: z.array(DriveDocument) }),
});

export const DRIVE_OPS = [
  driveFoldersList,
  driveActionsList,
  driveActionsSave,
  driveActionsRun,
  driveFoldersGet,
  driveFoldersSave,
  driveFoldersMove,
  driveFoldersArchive,
  driveFoldersSetAccess,
  driveFoldersRoles,
  driveDocumentsList,
  driveDocumentsAggregate,
  driveDocumentsGet,
  driveDocumentsCreate,
  driveDocumentsNewVersion,
  driveDocumentsRename,
  driveDocumentsSetDetails,
  driveDocumentsMove,
  driveDocumentsSetTags,
  driveDocumentsLink,
  driveDocumentsUnlink,
  driveDocumentsLock,
  driveDocumentsTrash,
  driveDocumentsRestore,
  driveDocumentsDeletePermanently,
  driveVersionsList,
  driveVersionsRestore,
  driveTagsList,
  driveTagsSave,
  driveTagsSaveCategory,
  driveEventsList,
  driveUsage,
  driveRecordDocuments,
  driveRetention,
  driveSetRetention,
] as const;
