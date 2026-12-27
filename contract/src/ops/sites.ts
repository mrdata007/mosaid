// Chantiers (building sites), slice C1 of docs/superpowers/plans/2026-11-18-plan-construction.md;
// database 0078 / 0079. A chantier IS a project (same id): projectId everywhere.
//
// Rights:
//   sites.view           open Chantiers, see the sites you are a member of
//   sites.view_all       see every site
//   sites.manage         create / edit sites, lots, members; refuse a material request
//   site_requests.draft  ask for materials from a site (shop-safe: a site phone may hold it)
// THE ROW RULE (database, app.can_see_site): a site is visible to owners, to sites.view_all, and to its
// members (chantiers.set_members). Anything of a site the caller may not see answers like an unknown
// id: null on a get, absent from a list, 404 not_found on a write. A site chief never gets a price, a
// cost or a day rate: plannedAmountCentimes is null without costs.view (and the site row rule).
// Template role "Chef de chantier" (template key chef_chantier): sites.view, site_requests.draft,
// purchases.draft, expenses.draft, stock.view_movements.
//
// Site store: one stock location of kind 'site' per chantier (locations.list / stock.on_hand show it
// with kind 'site'). siteMode 'direct' (default): a receipt into the store is used at once by the
// site, at the receipt price, in the same transaction (bulk materials); 'suivi': materials stay in the
// store until site_stock.use. A receipt goes to the store by choosing it as the receipt's location
// (receipts.update locationId). Cancelling a receipt received in 'direct' mode: first stock.reverse
// the 'site_direct' movement, else 409 insufficient_stock.
// Errors: not visible / other company -> 404 not_found; right missing -> 403 forbidden_role; project
// closed / cancelled or site archived -> 409 project_closed; already decided / already a chantier ->
// 409 invalid_transition; lot name taken -> 409 code_taken.
import { z } from 'zod';
import { defineOp } from '../op.js';
import { Decimal, GroupKey, Id, IdAnswer, listPage, listQuery, Ok, PhotoPath, PositiveQty, QTY_MAX } from './common.js';
import { PoLine } from './purchasing.js';
import { IsoDate } from './sales.js';

/** Lots offered at creation (editable before sending). */
export const DEFAULT_SITE_LOTS = [
  'Terrassement',
  'Gros œuvre',
  'Étanchéité',
  'Menuiserie',
  'Électricité',
  'Plomberie',
  'Revêtements',
  'Peinture',
  'VRD',
] as const;

export const SiteMode = z.enum(['suivi', 'direct']);
export const ProgressMode = z.enum(['bordereau', 'lots']);
export const SiteMemberRole = z.enum(['chef', 'conducteur', 'magasinier', 'lecture']);
export const ProjectStatus = z.enum(['draft', 'accepted', 'closed', 'cancelled']);
const LotName = z.string().trim().min(1).max(120);
const Bp = z.number().int().min(0).max(10_000);
const Text = (max: number) => z.string().trim().max(max);

/** Every key optional: only the keys sent change (null / '' clears a text). */
export const ChantierDetails = z.strictObject({
  address: Text(300).nullable().optional(),
  city: Text(80).nullable().optional(),
  region: Text(80).nullable().optional(),
  /** Both or neither. */
  latitude: z.number().min(-90).max(90).nullable().optional(),
  longitude: z.number().min(-180).max(180).nullable().optional(),
  clientContact: Text(300).nullable().optional(),
  architect: Text(200).nullable().optional(),
  /** Bureau d'études. */
  designOffice: Text(200).nullable().optional(),
  /** Bureau de contrôle. */
  controlOffice: Text(200).nullable().optional(),
  safetyOfficer: Text(200).nullable().optional(),
  siteChiefEmployeeId: Id.nullable().optional(),
  plannedStart: IsoDate.nullable().optional(),
  plannedEnd: IsoDate.nullable().optional(),
  progressMode: ProgressMode.optional(),
});

export const ChantierRow = z.strictObject({
  projectId: Id,
  number: z.number().int(),
  year: z.number().int(),
  name: z.string(),
  projectStatus: ProjectStatus,
  city: z.string(),
  address: z.string(),
  archived: z.boolean(),
  siteMode: SiteMode.nullable(),
  siteLocationId: Id.nullable(),
  /** Name only with employees.view (else null; the id stays). */
  siteChiefEmployeeId: Id.nullable(),
  siteChiefName: z.string().nullable(),
  /** The caller's role on this site; null = sees it as owner / sites.view_all. */
  myRole: SiteMemberRole.nullable(),
  memberCount: z.number().int(),
  plannedStart: IsoDate.nullable(),
  plannedEnd: IsoDate.nullable(),
  /** Physical progress (bp) of chantiers.progress. */
  progressBp: z.number().int().nullable(),
  /** Material requests still 'demande'. */
  openRequests: z.number().int(),
});

const CHANTIER_FILTERS = ['active', 'ongoing', 'draft', 'closed', 'archived', 'mine'] as const;

/**
 * sites.view. The sites the caller may see (row rule). Filters: active (not archived), ongoing (not archived,
 * project accepted: a draft site is not in progress yet), draft, closed (not archived) and archived, OR-ed; mine (a
 * member). Search: name (project name contains), city. Not for the shared site phone (least
 * privilege): it lists its sites with attendance.my_sites (0105).
 */
export const chantiersList = defineOp({
  name: 'chantiers.list',
  input: listQuery({
    filters: [...CHANTIER_FILTERS],
    groupBys: ['city', 'status'],
    searchFields: ['name', 'city'],
    sortFields: ['number', 'name', 'city', 'planned_start'],
    defaultSort: { field: 'number', dir: 'desc' },
  }).extend(GroupKey),
  output: listPage(ChantierRow),
});

/** sites.view. Counts of the visible sites by one dimension (same filters / search as the list). */
export const chantiersAggregate = defineOp({
  name: 'chantiers.aggregate',
  input: z.strictObject({
    rows: z.enum(['city', 'status', 'site_mode']),
    filters: z.array(z.enum(CHANTIER_FILTERS)).max(CHANTIER_FILTERS.length).default([]),
    search: z.strictObject({ field: z.enum(['name', 'city']), text: z.string().trim().min(1).max(100) }).nullable().default(null),
  }),
  output: z.strictObject({
    total: z.number().int(),
    groups: z.array(z.strictObject({ key: z.string().nullable(), label: z.string().nullable(), count: z.number().int() })),
  }),
});

export const LotRow = z.strictObject({
  id: Id,
  no: z.number().int(),
  name: z.string(),
  position: z.number().int(),
  /** costs.view only, else null (never 0). */
  plannedAmountCentimes: z.number().int().nullable(),
  progressBp: z.number().int().nullable(),
  progressAt: z.string().nullable(),
});

export const ChantierProgress = z.strictObject({
  /** Lots' typed progress weighted by planned amount (equal weights if a lot has none); null without lots. */
  physicalBp: z.number().int().nullable(),
  /** Last approved situation / contract amount: null until the contracts slice (0070 / 0071). */
  financialBp: z.number().int().nullable(),
  physicalSource: z.enum(['lots', 'bordereau']).nullable(),
});

/** sites.view. One site with its members, lots and progress; null when not visible. */
export const chantiersGet = defineOp({
  name: 'chantiers.get',
  input: z.strictObject({ projectId: Id }),
  output: ChantierRow.extend({
    region: z.string(),
    latitude: z.number().nullable(),
    longitude: z.number().nullable(),
    clientContact: z.string(),
    architect: z.string(),
    designOffice: z.string(),
    controlOffice: z.string(),
    safetyOfficer: z.string(),
    progressMode: ProgressMode,
    /** Drive folder Chantiers / <year> / <label> (its six sub-folders under it). */
    driveFolderId: Id.nullable(),
    createdAt: z.string(),
    members: z.array(z.strictObject({ userId: Id, displayName: z.string().nullable(), role: SiteMemberRole })),
    lots: z.array(LotRow),
    progress: ChantierProgress,
  }).nullable(),
});

/**
 * sites.manage. A chantier on an existing open project (projectId), or on a new project (projectId
 * null: name, photoPath optional; needs projects.manage too). Makes the site store, the Drive folders
 * and the lots (in this order, numbered 1..n). Returns the project id.
 */
export const chantiersCreate = defineOp({
  name: 'chantiers.create',
  input: z.strictObject({
    clientEventId: Id,
    projectId: Id.nullable().default(null),
    name: z.string().trim().min(1).max(120).nullable().default(null),
    photoPath: PhotoPath.nullable().default(null),
    details: ChantierDetails.default({}),
    siteMode: SiteMode.default('direct'),
    lots: z.array(LotName).max(50).default([...DEFAULT_SITE_LOTS]),
  }),
  output: IdAnswer,
});

/** sites.manage. Changed keys only; siteMode changes the store's mode, archived hides it from 'active'. */
export const chantiersUpdate = defineOp({
  name: 'chantiers.update',
  input: z.strictObject({
    projectId: Id,
    fields: ChantierDetails.extend({ archived: z.boolean().optional(), siteMode: SiteMode.optional() }),
  }),
  output: Ok,
});

/** sites.manage. Replaces the member list (who sees the site, row rule). Users of the company only. */
export const chantiersSetMembers = defineOp({
  name: 'chantiers.set_members',
  input: z.strictObject({ projectId: Id, members: z.array(z.strictObject({ userId: Id, role: SiteMemberRole })).max(200) }),
  output: Ok,
});

/** sites.view (and the row rule). */
export const chantiersProgress = defineOp({
  name: 'chantiers.progress',
  input: z.strictObject({ projectId: Id }),
  output: ChantierProgress,
});

/** A cost row of the project tagged with one lot. */
export const CostSource = z.enum(['stock_movement', 'supplier_invoice_line', 'expense', 'timesheet_line']);

/** Actual project costs grouped by explicit site lot assignment. Human costs.view and site visibility. */
export const chantiersCostsByLot = defineOp({
  name: 'chantiers.costs_by_lot',
  input: z.strictObject({ projectId: Id, includeAssignable: z.boolean().optional() }),
  output: z.strictObject({
    lots: z.array(z.strictObject({
      lotId: Id, name: LotName, plannedAmountCentimes: z.number().int().nullable(), actualCentimes: z.number().int(),
    })),
    unassignedCentimes: z.number().int(),
    totalCentimes: z.number().int(),
    assignableCosts: z.array(z.strictObject({
      source: CostSource,
      sourceId: Id,
      label: z.string().nullable(),
      occurredOn: IsoDate.nullable(),
      actualCentimes: z.number().int().nullable(),
      lotId: Id.nullable(),
    })).optional(),
  }),
});

/** sites.manage. lotId null = back to "non affecté". The cost row itself never changes; no amount is read or returned. */
export const chantiersAssignLot = defineOp({
  name: 'chantiers.assign_lot',
  input: z.strictObject({ projectId: Id, source: CostSource, sourceId: Id, lotId: Id.nullable() }),
  output: Ok,
});

// ---- lots ---------------------------------------------------------------------------------------

/** sites.view (row rule). Lots of one site by position. */
export const projectLotsList = defineOp({
  name: 'project_lots.list',
  input: z.strictObject({ projectId: Id }),
  output: z.array(LotRow),
});

/**
 * sites.manage. Create (id null: next number) or change one lot. plannedAmountCentimes sent (even
 * null) needs costs.view, else 403 and nothing is saved.
 */
export const projectLotsSave = defineOp({
  name: 'project_lots.save',
  input: z.strictObject({
    projectId: Id,
    id: Id.nullable().default(null),
    name: LotName.optional(),
    position: z.number().int().min(0).max(100_000).optional(),
    plannedAmountCentimes: z.number().int().min(0).max(100_000_000_000_000).nullable().optional(),
  }),
  output: IdAnswer,
});

/** sites.manage, or a member of the site with role chef / conducteur (else 403). */
export const projectLotsSetProgress = defineOp({
  name: 'project_lots.set_progress',
  input: z.strictObject({ lotId: Id, progressBp: Bp }),
  output: Ok,
});

// ---- material requests --------------------------------------------------------------------------

export const SITE_REQUEST_STATUSES = ['demande', 'commande', 'transfere', 'refuse'] as const;
export const SiteRequestStatus = z.enum(SITE_REQUEST_STATUSES);

export const SiteRequestRow = z.strictObject({
  id: Id,
  number: z.number().int(),
  year: z.number().int(),
  /** DM-YYYY-NNNN. */
  displayNumber: z.string(),
  projectId: Id,
  projectName: z.string(),
  status: SiteRequestStatus,
  askedBy: Id,
  askedByName: z.string().nullable(),
  neededOn: IsoDate.nullable(),
  note: z.string(),
  lineCount: z.number().int(),
  purchaseOrderId: Id.nullable(),
  createdAt: z.string(),
  decidedAt: z.string().nullable(),
});

/**
 * Every member (shop phone included): the requests of the sites the caller may see (row rule; none
 * -> empty). Filters: statuses OR-ed; mine = asked by the caller. projectId: one site. Search:
 * project (name contains), text (a line's text or item name contains).
 */
export const siteRequestsList = defineOp({
  name: 'site_requests.list',
  input: listQuery({
    filters: [...SITE_REQUEST_STATUSES, 'mine'],
    groupBys: ['status', 'project'],
    searchFields: ['project', 'text'],
    sortFields: ['date', 'needed_on', 'number'],
    defaultSort: { field: 'date', dir: 'desc' },
  })
    .extend(GroupKey)
    .extend({ projectId: Id.nullable().default(null) }),
  output: listPage(SiteRequestRow),
  shop: true,
});

/** Every member: one request with its lines (no price anywhere); null when not visible. */
export const siteRequestsGet = defineOp({
  name: 'site_requests.get',
  input: z.strictObject({ requestId: Id }),
  output: SiteRequestRow.extend({
    decisionNote: z.string().nullable(),
    decidedByName: z.string().nullable(),
    transferIds: z.array(Id),
    lines: z.array(
      z.strictObject({
        position: z.number().int(),
        itemId: Id.nullable(),
        itemName: z.string().nullable(),
        text: z.string(),
        photoPath: z.string().nullable(),
        qty: Decimal,
        unitId: Id.nullable(),
        unitCode: z.string().nullable(),
      }),
    ),
  }).nullable(),
  shop: true,
});

export const SiteRequestLine = z.strictObject({
  itemId: Id.nullable().default(null),
  text: z.string().trim().max(300).default(''),
  photoPath: PhotoPath.nullable().default(null),
  qty: PositiveQty,
  unitId: Id.nullable().default(null),
});

/**
 * site_requests.draft + member of the site (or owner / sites.view_all). A line needs an item, a text
 * or a photo. Same clientEventId + same content -> the first id; other content -> invalid_event.
 */
export const siteRequestsDraft = defineOp({
  name: 'site_requests.draft',
  input: z.strictObject({
    clientEventId: Id,
    projectId: Id,
    neededOn: IsoDate.nullable().default(null),
    note: z.string().trim().max(1000).default(''),
    lines: z.array(SiteRequestLine).min(1).max(100),
  }),
  output: IdAnswer,
  shop: true,
});

/** sites.manage. demande -> refuse with a reason (ordering and transferring are their own ops). */
export const siteRequestsDecide = defineOp({
  name: 'site_requests.decide',
  input: z.strictObject({ requestId: Id, decision: z.literal('refuse'), note: z.string().trim().min(1).max(1000) }),
  output: Ok,
});

/**
 * purchases.manage (+ sees the site). demande -> commande: a draft purchase order (lines priced by the
 * office, as purchase_orders.create), expected on expectedDate or the request's neededOn. Returns the
 * purchase order id. Receive it into the site store by choosing the store as the receipt location.
 */
export const siteRequestsToPurchaseOrder = defineOp({
  name: 'site_requests.to_purchase_order',
  input: z.strictObject({
    clientEventId: Id,
    requestId: Id,
    supplierId: Id,
    lines: z.array(PoLine).min(1).max(200),
    expectedDate: IsoDate.nullable().default(null),
  }),
  output: IdAnswer,
});

/** stock.post (+ sees the site; no PIN since the 2026-12-04 PIN reduction). demande -> transfere: one transfer per line, depot -> site store. Returns the request id. */
export const siteRequestsToTransfer = defineOp({
  name: 'site_requests.to_transfer',
  input: z.strictObject({
    clientEventId: Id,
    requestId: Id,
    fromLocationId: Id,
    lines: z.array(z.strictObject({ itemId: Id, batchId: Id.nullable().default(null), qtyBase: PositiveQty })).min(1).max(100),
  }),
  output: IdAnswer,
});

// ---- site store ---------------------------------------------------------------------------------

/** stock.post (+ sees the site; no PIN since the 2026-12-04 PIN reduction). Materials used: out of the site store at CMUP, cost of the project. Returns the movement id. */
export const siteStockUse = defineOp({
  name: 'site_stock.use',
  input: z.strictObject({ clientEventId: Id, projectId: Id, itemId: Id, batchId: Id.nullable().default(null), qtyBase: PositiveQty }),
  output: IdAnswer,
});

/** stock.post (+ sees the site; PIN when the adjustment is above 5 000 DH at cost or the day's PIN-free total, pinGate amount, 1320). A count in the site store: one adjustment of (counted - ledger) with the project; same -> movementId null. */
export const siteStockCount = defineOp({
  name: 'site_stock.count',
  input: z.strictObject({
    clientEventId: Id,
    projectId: Id,
    itemId: Id,
    batchId: Id.nullable().default(null),
    countedQtyBase: z.number().finite().min(0).max(QTY_MAX),
    /** 1618: the quantity the screen showed when the person counted. Another level at arrival -> 409 stale, nothing posted. Absent = no check. */
    seenQtyBase: z.number().finite().min(-QTY_MAX).max(QTY_MAX).optional(),
  }),
  output: z.strictObject({ movementId: Id.nullable() }),
  pinGate: 'amount',
});

/**
 * stock.correct AND purchases.post + PIN (+ sees the site). 0104: undo a receipt received into a
 * 'direct' site store in ONE step: its automatic use rows are reversed (the project's materials go
 * back down), then the receipt is cancelled as receipts.cancel does. Refused: not a direct site
 * store -> invalid_movement (use receipts.cancel); a draft -> invalid_transition; cancelled ->
 * already_decided; matched to a confirmed supplier invoice -> document_linked; closed project ->
 * project_closed; the store moved after the receipt on that item (a use, a count, a transfer, a hand
 * reversal) -> stock_moved_after. Same clientEventId + same content -> the receipt id; other content
 * -> invalid_event.
 */
export const siteStockCancelDirectReceipt = defineOp({
  name: 'site_stock.cancel_direct_receipt',
  input: z.strictObject({ clientEventId: Id, receiptId: Id, reason: z.string().trim().min(1).max(500) }),
  output: IdAnswer,
  stepUp: true,
});

export const SITES_OPS = [
  chantiersList,
  chantiersAggregate,
  chantiersGet,
  chantiersCreate,
  chantiersUpdate,
  chantiersSetMembers,
  chantiersProgress,
  chantiersCostsByLot,
  chantiersAssignLot,
  projectLotsList,
  projectLotsSave,
  projectLotsSetProgress,
  siteRequestsList,
  siteRequestsGet,
  siteRequestsDraft,
  siteRequestsDecide,
  siteRequestsToPurchaseOrder,
  siteRequestsToTransfer,
  siteStockUse,
  siteStockCount,
  siteStockCancelDirectReceipt,
] as const;
