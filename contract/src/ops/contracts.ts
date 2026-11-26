// Marchés, the "run" half (spec docs/superpowers/specs/2026-11-19-mp3-contracts-decomptes.md, slice MP3;
// database 0130-0134): contracts (marchés notifiés), their frozen price lines, service orders, avenants,
// receptions, attachements, décomptes (ours against the buyer's), holdbacks and the public payment clock.
//
// Rights (all checked in the database): contracts.view reads; contracts.manage writes;
// contracts.post (with sales.manage, a fresh PIN) turns an approved décompte into a draft invoice.
// The Marchés tile still needs tenders.view. None is a shop op.
//
// Money: integer centimes (Money); every amount is computed by the server, the web only shows it.
// Dates: 'YYYY-MM-DD' (IsoDate). Quantities: numbers (3 decimals kept by the database). Rates: basis
// points (bp, 100 = 1 %); the penalty rate is in millionths of the amount per day (1000 = 1/1000).
//
// Errors: 409 invalid_transition (status moves, an edit of a décompte that is no longer a brouillon),
// 409 terms_incomplete (propose without complete terms), 409 cumulative_decrease (a quantity below the
// previous décompte's), 400 totals_mismatch (the typed buyer net differs from the computed one),
// 409 check_required (no approved check at the current revision), 409 negative_instalment,
// 409 duplicate_document (number taken, second reception of a kind), 409 already_decided,
// 400 invalid_event (same clientEventId, other content), 400 invalid_amount / invalid_date,
// 404 not_found (another company's record).
import { z } from 'zod';
import { defineOp } from '../op.js';
import { GroupKey, Id, IdAnswer, listPage, listQuery, Ok, Timestamp } from './common.js';
import { IsoDate } from './sales.js';
import { CheckState, GuaranteeForm, GuaranteeKind, GuaranteeStatus, TenderLineKind, TenderNature } from './tenders.js';

export const ContractNature = TenderNature;
export const ContractClientKind = z.enum(['public', 'private']);
export const ContractStatus = z.enum(['notifie', 'en_cours', 'ajourne', 'recu_provisoire', 'recu_definitif', 'solde', 'resilie']);
/**
 * The statuses a user may set by hand: recu_definitif -> solde, an open contract -> resilie. ajourne /
 * en_cours follow the service orders (arret / reprise), the receptions the rest.
 */
export const ContractManualStatus = z.enum(['solde', 'resilie']);
export const ContractTermSetKey = z.enum(['travaux_ccag_t_2016', 'fournitures', 'services', 'prive']);
export const RetenueBasis = z.enum(['ttc', 'ht']);
export const ServiceOrderKind = z.enum([
  'approbation',
  'commencement',
  'arret',
  'reprise',
  'prolongation',
  'travaux_supplementaires',
  'augmentation_masse',
  'autre',
]);
export const AmendmentStatus = z.enum(['projet', 'signe', 'approuve']);
export const ReceptionKind = z.enum(['provisoire', 'definitive']);
export const AttachementStatus = z.enum(['brouillon', 'remis', 'accepte']);
export const DecompteKind = z.enum(['provisoire', 'dernier_provisoire', 'definitif']);
export const DecompteStatus = z.enum(['brouillon', 'propose', 'approuve', 'facture']);
export const AdjustmentCode = z.enum(['retenue_garantie', 'penalite', 'avance_remboursement', 'revision_prix', 'retenue_source', 'autre']);
export const AdjustmentBasis = z.enum(['rule', 'manual']);
export const HoldbackKind = z.enum(['retenue_garantie', 'penalite', 'avance_remboursement', 'retenue_source', 'autre']);
/** The guarantee kinds a contract carries (provisoire belongs to the tender). */
export const ContractGuaranteeKind = z.enum(['definitive', 'retenue', 'avance', 'autre']);

const Money = z.number().int().min(0).max(100_000_000_000_000);
/** A figure that may be negative (a gap, a signed adjustment, a net). */
const Centimes = z.number().int();
const Qty = z.number().finite().min(0).max(99_999_999_999);
const Bp = z.number().int().min(0).max(100_000);
const Days = z.number().int().min(0).max(36_500);
const ShortText = (max: number) => z.string().trim().min(1).max(max);
const Note = z.string().trim().min(1).max(2000);
const ClientEvent = { clientEventId: Id };
const PageFields = { offset: z.number().int().min(0).max(1_000_000).default(0), limit: z.number().int().min(1).max(80).default(80) };

/** The terms of a contract: all nullable until filled (term set, CPS, ticked by the Checker). */
export const ContractTerms = z.strictObject({
  termSet: ContractTermSetKey.nullable(),
  cautionDefinitiveBp: z.number().int().nullable(),
  cautionDefinitiveDays: z.number().int().nullable(),
  retenueBp: z.number().int().nullable(),
  retenueCapBp: z.number().int().nullable(),
  retenueBasis: RetenueBasis.nullable(),
  retenueReplacedByCaution: z.boolean().nullable(),
  penaltyPerDayMillionths: z.number().int().nullable(),
  penaltyCapBp: z.number().int().nullable(),
  paymentDays: z.number().int().nullable(),
  guaranteeMonths: z.number().int().nullable(),
  revisable: z.boolean().nullable(),
  revisionFormula: z.string().nullable(),
  advanceTerms: z.string().nullable(),
  revisionVatRateBp: z.number().int().nullable(),
  /** Forced false by the database on a private contract. */
  paymentDecree: z.boolean().nullable(),
});

/** The writable terms: a key absent = unchanged; null = cleared. Any edit bumps termsRev (new check). */
export const ContractTermsInput = z.strictObject({
  termSet: ContractTermSetKey.nullable().optional(),
  cautionDefinitiveBp: Bp.nullable().optional(),
  cautionDefinitiveDays: Days.nullable().optional(),
  retenueBp: Bp.nullable().optional(),
  retenueCapBp: Bp.nullable().optional(),
  retenueBasis: RetenueBasis.nullable().optional(),
  retenueReplacedByCaution: z.boolean().nullable().optional(),
  penaltyPerDayMillionths: z.number().int().min(0).max(1_000_000).nullable().optional(),
  penaltyCapBp: Bp.nullable().optional(),
  paymentDays: Days.nullable().optional(),
  guaranteeMonths: z.number().int().min(0).max(600).nullable().optional(),
  revisable: z.boolean().nullable().optional(),
  revisionFormula: ShortText(2000).nullable().optional(),
  advanceTerms: ShortText(2000).nullable().optional(),
  revisionVatRateBp: Bp.nullable().optional(),
  paymentDecree: z.boolean().nullable().optional(),
});

// ---- contracts -----------------------------------------------------------------------------------

export const ContractRow = z.strictObject({
  id: Id,
  number: z.string(),
  object: z.string(),
  nature: ContractNature,
  clientKind: ContractClientKind,
  customerId: Id,
  customerName: z.string(),
  tenderId: Id.nullable(),
  projectId: Id,
  status: ContractStatus,
  approvalNotifiedOn: IsoDate,
  executionDays: z.number().int(),
  initialTtcCentimes: z.number().int(),
  /** Initial TTC + approved avenants. */
  currentTtcCentimes: z.number().int(),
  invoicedTtcCentimes: z.number().int(),
  /** The latest planned end (null until the commencement order). */
  plannedEndOn: IsoDate.nullable(),
  daysLate: z.number().int(),
  decompteCount: z.number().int(),
  termsCheckState: CheckState,
  createdAt: Timestamp,
});

/**
 * contracts.view. Filters: the seven statuses OR-ed together; 'public' / 'private' (client kind) OR-ed;
 * 'late' (days late > 0) AND-ed. Search: number, object or customer. Groups: status, client kind,
 * customer, nature (the kanban groups by status).
 */
export const ContractsQuery = listQuery({
  filters: ['notifie', 'en_cours', 'ajourne', 'recu_provisoire', 'recu_definitif', 'solde', 'resilie', 'public', 'private', 'late'],
  groupBys: ['status', 'client_kind', 'customer', 'nature'],
  searchFields: ['number', 'object', 'customer'],
  sortFields: ['number', 'created', 'notified', 'amount'],
  defaultSort: { field: 'created', dir: 'desc' },
}).extend({ ...GroupKey });
export const contractsList = defineOp({ name: 'contracts.list', input: ContractsQuery, output: listPage(ContractRow) });

export const ContractDeadline = z.strictObject({
  /** First working day (the commencement order's effective date); null before it. */
  startOn: IsoDate.nullable(),
  /** start + executionDays - 1 + stopped days + extension days. */
  plannedEndOn: IsoDate.nullable(),
  stoppedDays: z.number().int(),
  extensionDays: z.number().int(),
  /** Today (Casablanca) past the planned end, or the reception date past it; 0 otherwise. */
  daysLate: z.number().int(),
});

/**
 * contracts.view. One contract; null for an unknown id or another company's. termsCheckState = the
 * Checker on the current termsRev (termsCheckRedo as tenders.get checkRedo). Counts feed the smart buttons.
 */
export const contractsGet = defineOp({
  name: 'contracts.get',
  input: z.strictObject({ contractId: Id }),
  output: z
    .strictObject({
      id: Id,
      number: z.string(),
      object: z.string(),
      nature: ContractNature,
      clientKind: ContractClientKind,
      direction: z.literal('sale'),
      customerId: Id,
      customerName: z.string(),
      tenderId: Id.nullable(),
      lotIds: z.array(Id),
      projectId: Id,
      driveFolderId: Id.nullable(),
      status: ContractStatus,
      resiliationNote: z.string().nullable(),
      approvalNotifiedOn: IsoDate,
      executionDays: z.number().int(),
      terms: ContractTerms,
      termsRev: z.number().int(),
      termsCheckState: CheckState,
      termsCheckRedo: z.boolean(),
      amounts: z.strictObject({
        initialHtCentimes: z.number().int(),
        initialVatCentimes: z.number().int(),
        initialTtcCentimes: z.number().int(),
        /** Initial TTC + approved avenants. */
        currentTtcCentimes: z.number().int(),
        /** Invoiced from décomptes (TTC of the instalments). */
        invoicedTtcCentimes: z.number().int(),
      }),
      deadline: ContractDeadline,
      decompteCount: z.number().int(),
      invoiceCount: z.number().int(),
      guaranteeCount: z.number().int(),
      documentCount: z.number().int(),
      rev: z.number().int(),
      canManage: z.boolean(),
      canPost: z.boolean(),
      createdAt: Timestamp,
    })
    .nullable(),
});

/**
 * contracts.manage. "Créer le marché" on a won tender: freezes the won lots' lines as the contract's
 * price lines, creates the project, the Drive folder and the prepared definitive guarantee. The term
 * set is pre-filled from the nature (null = the nature's default). Same clientEventId + same content ->
 * the same id. Tender not won -> 409 invalid_transition; contract already made -> 409 duplicate_document.
 */
export const contractsCreateFromTender = defineOp({
  name: 'contracts.create_from_tender',
  input: z.strictObject({
    ...ClientEvent,
    tenderId: Id,
    number: ShortText(60),
    approvalNotifiedOn: IsoDate,
    executionDays: z.number().int().min(1).max(36_500),
    termSet: ContractTermSetKey.nullable().default(null),
  }),
  output: IdAnswer,
});

const ContractPriceLineInput = z.strictObject({
  kind: TenderLineKind,
  priceNo: ShortText(40).nullable().default(null),
  designation: ShortText(500),
  unit: ShortText(20).nullable().default(null),
  quantity: Qty.nullable().default(null),
  unitPriceCentimes: Money.nullable().default(null),
  vatRateBp: Bp.nullable().default(null),
});

/**
 * contracts.manage. A contract without a tender (private market, or one signed outside the module):
 * header plus its price lines. Same clientEventId + same content -> the same id.
 */
export const contractsCreate = defineOp({
  name: 'contracts.create',
  input: z.strictObject({
    ...ClientEvent,
    number: ShortText(60),
    object: ShortText(2000),
    nature: ContractNature,
    clientKind: ContractClientKind,
    customerId: Id,
    approvalNotifiedOn: IsoDate,
    executionDays: z.number().int().min(1).max(36_500),
    termSet: ContractTermSetKey.nullable().default(null),
    lines: z.array(ContractPriceLineInput).min(1).max(2000),
  }),
  output: IdAnswer,
});

/**
 * contracts.manage. A key absent = unchanged (a change is a new terms revision). The customer, the price
 * lines and the initial amounts are frozen; the résiliation note is written by contracts.set_status.
 */
export const contractsUpdate = defineOp({
  name: 'contracts.update',
  input: z.strictObject({
    contractId: Id,
    fields: z.strictObject({
      number: ShortText(60).optional(),
      object: ShortText(2000).optional(),
      approvalNotifiedOn: IsoDate.optional(),
      executionDays: z.number().int().min(1).max(36_500).optional(),
    }),
  }),
  output: Ok,
});

/** contracts.manage. Edits the terms (a new termsRev: the Checker's approval is superseded). */
export const contractsUpdateTerms = defineOp({
  name: 'contracts.update_terms',
  input: z.strictObject({ contractId: Id, terms: ContractTermsInput }),
  output: Ok,
});

/** contracts.manage. The Checker compares the terms with the CPS. 409 terms_incomplete while a term is empty. */
export const contractsRequestTermsCheck = defineOp({
  name: 'contracts.request_terms_check',
  input: z.strictObject({ contractId: Id }),
  output: z.strictObject({ checkId: Id }),
});

/**
 * contracts.manage. recu_definitif -> solde; an open contract (notifie, en_cours, ajourne,
 * recu_provisoire) -> resilie with a note (400 invalid_event without). Anything else -> 409
 * invalid_transition. The other statuses follow service orders and receptions.
 */
export const contractsSetStatus = defineOp({
  name: 'contracts.set_status',
  input: z.strictObject({ contractId: Id, status: ContractManualStatus, note: Note.nullable().default(null) }),
  output: Ok,
});

// ---- term sets ---------------------------------------------------------------------------------

export const ContractTermSet = z.strictObject({
  id: Id,
  key: ContractTermSetKey,
  label: z.string(),
  terms: ContractTerms,
  /** True until a Checker approves the figures against the regulation. */
  toCheck: z.boolean(),
});

/** contracts.view. The company's four term sets (the three non-CCAG ones start empty). */
export const contractTermSetsList = defineOp({
  name: 'contract_term_sets.list',
  input: z.strictObject({}),
  output: z.array(ContractTermSet),
});

/** contracts.manage. Edits the figures of a set (applied to NEW contracts only). */
export const contractTermSetsSave = defineOp({
  name: 'contract_term_sets.save',
  input: z.strictObject({ termSetId: Id, label: ShortText(120).optional(), terms: ContractTermsInput }),
  output: Ok,
});

// ---- price lines (bordereau of the contract) ---------------------------------------------------

export const ContractLineRow = z.strictObject({
  id: Id,
  kind: TenderLineKind,
  position: z.number().int(),
  lotId: Id.nullable(),
  priceNo: z.string().nullable(),
  designation: z.string(),
  unit: z.string().nullable(),
  /** Planned quantity (amendments excluded). */
  quantity: z.number().nullable(),
  unitPriceCentimes: z.number().int().nullable(),
  vatRateBp: z.number().int().nullable(),
  htCentimes: z.number().int().nullable(),
  /** Cumulative quantity of the latest décompte (ours), 0 when none. */
  qtyDoneCum: z.number(),
  /** qtyDoneCum / quantity in percent; null for a section or no quantity. */
  donePercent: z.number().nullable(),
});

/** contracts.view. The frozen bordereau: planned, done to date (latest décompte), percent. */
export const contractLinesList = defineOp({
  name: 'contract_lines.list',
  input: z.strictObject({ contractId: Id }),
  output: z.array(ContractLineRow),
});

// ---- service orders ----------------------------------------------------------------------------

export const ServiceOrderRow = z.strictObject({
  id: Id,
  contractId: Id,
  number: z.number().int(),
  kind: ServiceOrderKind,
  notifiedOn: IsoDate,
  effectiveOn: IsoDate.nullable(),
  /** Prolongation only. */
  days: z.number().int().nullable(),
  note: z.string().nullable(),
  documentId: Id.nullable(),
});

/** contracts.view. Ordres de service of a contract, by number. */
export const serviceOrdersList = defineOp({
  name: 'service_orders.list',
  input: z.strictObject({ contractId: Id }),
  output: z.array(ServiceOrderRow),
});

/**
 * contracts.manage. Create (contractId + clientEventId) or edit (serviceOrderId). The first commencement
 * moves notifie -> en_cours, arret -> ajourne, reprise -> en_cours. days is required (> 0) for a
 * prolongation, refused otherwise (400 invalid_event). effectiveOn defaults to notifiedOn.
 */
export const serviceOrdersSave = defineOp({
  name: 'service_orders.save',
  input: z.strictObject({
    ...ClientEvent,
    serviceOrderId: Id.optional(),
    contractId: Id,
    fields: z.strictObject({
      kind: ServiceOrderKind.optional(),
      notifiedOn: IsoDate.optional(),
      effectiveOn: IsoDate.nullable().optional(),
      days: z.number().int().min(1).max(36_500).nullable().optional(),
      note: Note.nullable().optional(),
      documentId: Id.nullable().optional(),
    }),
  }),
  output: IdAnswer,
});

/** contracts.manage. Only the latest order of a contract may be deleted (409 already_decided otherwise). */
export const serviceOrdersDelete = defineOp({ name: 'service_orders.delete', input: z.strictObject({ serviceOrderId: Id }), output: Ok });

// ---- avenants ----------------------------------------------------------------------------------

export const AmendmentRow = z.strictObject({
  id: Id,
  contractId: Id,
  number: z.number().int(),
  reason: z.string(),
  amountChangeHtCentimes: z.number().int(),
  amountChangeVatCentimes: z.number().int(),
  amountChangeTtcCentimes: z.number().int(),
  daysChange: z.number().int(),
  status: AmendmentStatus,
  approvedOn: IsoDate.nullable(),
  documentId: Id.nullable(),
});

/** contracts.view. Avenants of a contract, by number (only 'approuve' counts in the current amount). */
export const amendmentsList = defineOp({
  name: 'amendments.list',
  input: z.strictObject({ contractId: Id }),
  output: z.array(AmendmentRow),
});

/**
 * contracts.manage. Create (contractId + clientEventId) or edit (amendmentId) while projet / signe.
 * The VAT is computed (change HT x revisionVatRateBp) unless vatRateBp is typed. Amount and days
 * changes may be negative. An approved avenant is frozen (409 already_decided).
 */
export const amendmentsSave = defineOp({
  name: 'amendments.save',
  input: z.strictObject({
    ...ClientEvent,
    amendmentId: Id.optional(),
    contractId: Id,
    fields: z.strictObject({
      reason: ShortText(500).optional(),
      amountChangeHtCentimes: Centimes.optional(),
      vatRateBp: Bp.nullable().optional(),
      daysChange: z.number().int().min(-36_500).max(36_500).optional(),
      status: z.enum(['projet', 'signe']).optional(),
      documentId: Id.nullable().optional(),
    }),
  }),
  output: IdAnswer,
});

/** contracts.manage. signe -> approuve on approvedOn (null = today; never in the future). */
export const amendmentsApprove = defineOp({
  name: 'amendments.approve',
  input: z.strictObject({ amendmentId: Id, approvedOn: IsoDate.nullable().default(null) }),
  output: Ok,
  stepUp: true,
});

// ---- receptions --------------------------------------------------------------------------------

export const ReceptionRow = z.strictObject({
  id: Id,
  contractId: Id,
  kind: ReceptionKind,
  receivedOn: IsoDate,
  reservations: z.string().nullable(),
  reservationsDeadline: IsoDate.nullable(),
  liftedOn: IsoDate.nullable(),
  documentId: Id.nullable(),
});

/** contracts.view. The provisional and the definitive reception (at most one each). */
export const receptionsList = defineOp({
  name: 'receptions.list',
  input: z.strictObject({ contractId: Id }),
  output: z.array(ReceptionRow),
});

/**
 * contracts.manage. Create (contractId + kind + clientEventId) or edit (receptionId). One per kind
 * (409 duplicate_document); definitive needs a provisional one (409 invalid_transition); dates in
 * order (400 invalid_date). Provisoire -> status recu_provisoire; definitive -> recu_definitif, the
 * definitive / retenue guarantees go a_liberer and the retenue holdbacks get their release date.
 */
export const receptionsSave = defineOp({
  name: 'receptions.save',
  input: z.strictObject({
    ...ClientEvent,
    receptionId: Id.optional(),
    contractId: Id,
    kind: ReceptionKind,
    fields: z.strictObject({
      receivedOn: IsoDate.optional(),
      reservations: Note.nullable().optional(),
      reservationsDeadline: IsoDate.nullable().optional(),
      liftedOn: IsoDate.nullable().optional(),
      documentId: Id.nullable().optional(),
    }),
  }),
  output: IdAnswer,
});

// ---- contract guarantees -----------------------------------------------------------------------

/**
 * contracts.manage. Create (contractId + kind) or edit (guaranteeId) a guarantee that belongs to the
 * contract (definitive / retenue / avance / autre). Status moves use the existing guarantees.* ops.
 * Same clientEventId + same content -> the first id.
 */
export const contractGuaranteesSave = defineOp({
  name: 'contract_guarantees.save',
  input: z.strictObject({
    ...ClientEvent,
    guaranteeId: Id.optional(),
    contractId: Id,
    kind: ContractGuaranteeKind,
    fields: z.strictObject({
      form: GuaranteeForm.optional(),
      bank: ShortText(120).nullable().optional(),
      reference: ShortText(120).nullable().optional(),
      amountCentimes: z.number().int().min(1).max(100_000_000_000_000).optional(),
      /** Why the amount differs from the rule (required when there is no rule: avance / autre). */
      amountReason: ShortText(500).nullable().optional(),
      issuedOn: IsoDate.nullable().optional(),
      expectedReleaseOn: IsoDate.nullable().optional(),
      documentId: Id.nullable().optional(),
      status: z.enum(['a_constituer', 'active']).optional(),
    }),
  }),
  output: IdAnswer,
});

// ---- attachements ------------------------------------------------------------------------------

export const AttachementRow = z.strictObject({
  id: Id,
  contractId: Id,
  number: z.number().int(),
  periodFrom: IsoDate,
  periodTo: IsoDate,
  status: AttachementStatus,
  filedOn: IsoDate.nullable(),
  signedOn: IsoDate.nullable(),
  documentId: Id.nullable(),
  /** Lines with a quantity above zero. */
  lineCount: z.number().int(),
});

/** contracts.view. Attachements of a contract, by number. */
export const attachementsList = defineOp({
  name: 'attachements.list',
  input: z.strictObject({ contractId: Id }),
  output: z.array(AttachementRow),
});

export const AttachementLine = z.strictObject({
  priceLineId: Id,
  priceNo: z.string().nullable(),
  designation: z.string(),
  unit: z.string().nullable(),
  plannedQty: z.number().nullable(),
  /** Quantity of this period. */
  qtyPeriod: z.number(),
  /** Cumulative of the earlier attachements (information). */
  qtyPreviousCum: z.number(),
});

/** contracts.view. One attachement with a line per 'prix' price line of the contract; null when unknown. */
export const attachementsGet = defineOp({
  name: 'attachements.get',
  input: z.strictObject({ attachementId: Id }),
  output: AttachementRow.extend({ lines: z.array(AttachementLine), canEdit: z.boolean() }).nullable(),
});

/**
 * contracts.manage. Create (contractId + clientEventId) or edit (attachementId), only while brouillon
 * (409 already_decided). lines replaces the quantities (qtyPeriod 0 = none); a line must be a 'prix'
 * line of the contract (400 invalid_event).
 */
export const attachementsSave = defineOp({
  name: 'attachements.save',
  input: z.strictObject({
    ...ClientEvent,
    attachementId: Id.optional(),
    contractId: Id,
    fields: z.strictObject({
      periodFrom: IsoDate.optional(),
      periodTo: IsoDate.optional(),
      documentId: Id.nullable().optional(),
    }),
    lines: z.array(z.strictObject({ priceLineId: Id, qtyPeriod: Qty })).max(2000).optional(),
  }),
  output: IdAnswer,
});

/** contracts.manage. brouillon -> remis to the buyer on filedOn (null = today). */
export const attachementsFile = defineOp({
  name: 'attachements.file',
  input: z.strictObject({ attachementId: Id, filedOn: IsoDate.nullable().default(null) }),
  output: Ok,
});

/** contracts.manage. remis -> accepte (signed by the buyer) on signedOn (null = today). */
export const attachementsAccept = defineOp({
  name: 'attachements.accept',
  input: z.strictObject({ attachementId: Id, signedOn: IsoDate.nullable().default(null) }),
  output: Ok,
});

// ---- décomptes ---------------------------------------------------------------------------------

export const DecompteRow = z.strictObject({
  id: Id,
  contractId: Id,
  contractNumber: z.string(),
  clientKind: ContractClientKind,
  number: z.number().int(),
  kind: DecompteKind,
  status: DecompteStatus,
  periodTo: IsoDate,
  /** Cumulative net (ours) and this instalment's net (ours). */
  netCumCentimes: z.number().int(),
  netPeriodCentimes: z.number().int(),
  buyerNetCumCentimes: z.number().int().nullable(),
  invoiceId: Id.nullable(),
  checkState: CheckState,
});

/**
 * contracts.view. Filters: the four statuses OR-ed together; 'public' / 'private' OR-ed. Search:
 * contract number. Groups: status, contract. contractId (null = all) narrows to one contract.
 */
export const DecomptesQuery = listQuery({
  filters: ['brouillon', 'propose', 'approuve', 'facture', 'public', 'private'],
  groupBys: ['status', 'contract'],
  searchFields: ['contract'],
  sortFields: ['period', 'number', 'created'],
  defaultSort: { field: 'period', dir: 'desc' },
}).extend({ ...GroupKey, contractId: Id.nullable().default(null) });
export const decomptesList = defineOp({ name: 'decomptes.list', input: DecomptesQuery, output: listPage(DecompteRow) });

/** One side's totals, cumulative or for the period (cum - previous décompte). withholding = retenue à la source. */
export const DecompteTotals = z.strictObject({
  worksHt: Centimes,
  revisionHt: Centimes,
  ht: Centimes,
  vat: Centimes,
  ttc: Centimes,
  retenue: Centimes,
  penalty: Centimes,
  advance: Centimes,
  withholding: Centimes,
  /** Signed: the 'autre' adjustments (+ adds to the amount due). */
  other: Centimes,
  net: Centimes,
});
export const DecompteSide = z.strictObject({ cumulative: DecompteTotals, period: DecompteTotals });

export const DecompteCompareLine = z.strictObject({
  priceLineId: Id,
  priceNo: z.string().nullable(),
  designation: z.string(),
  unit: z.string().nullable(),
  unitPriceCentimes: z.number().int(),
  vatRateBp: z.number().int(),
  qtyCumOurs: z.number(),
  qtyCumBuyer: z.number().nullable(),
  htOurs: z.number().int(),
  htBuyer: z.number().int().nullable(),
  /** True when the buyer's figure differs from ours (the web marks the row). */
  gap: z.boolean(),
});

export const DecompteCompareAdjustment = z.strictObject({
  id: Id.nullable(),
  code: AdjustmentCode,
  label: z.string(),
  sign: z.union([z.literal(1), z.literal(-1)]),
  basis: AdjustmentBasis,
  amountCumOurs: z.number().int(),
  amountCumBuyer: z.number().int().nullable(),
  gap: z.boolean(),
});

/**
 * contracts.view. One décompte with the full server-computed comparison (app.decompte_compute): lines,
 * adjustments, totals ours / buyer (cumulative and period; buyer null until figures are recorded),
 * caps reached, buyerNetMatches (typed buyer net = computed buyer net; null before it is typed).
 * checkState = the Checker 'decompte_approved' at the current rev. Null for an unknown id.
 */
export const decomptesGet = defineOp({
  name: 'decomptes.get',
  input: z.strictObject({ decompteId: Id }),
  output: z
    .strictObject({
      id: Id,
      contractId: Id,
      contractNumber: z.string(),
      clientKind: ContractClientKind,
      number: z.number().int(),
      kind: DecompteKind,
      status: DecompteStatus,
      attachementId: Id.nullable(),
      periodTo: IsoDate,
      penaltyDaysOurs: z.number().int(),
      buyerApprovedOn: IsoDate.nullable(),
      buyerNetCumCentimes: z.number().int().nullable(),
      buyerDocumentId: Id.nullable(),
      invoiceId: Id.nullable(),
      rev: z.number().int(),
      checkState: CheckState,
      checkRedo: z.boolean(),
      lines: z.array(DecompteCompareLine),
      adjustments: z.array(DecompteCompareAdjustment),
      ours: DecompteSide,
      buyer: DecompteSide.nullable(),
      retenueCapReached: z.boolean(),
      penaltyCapReached: z.boolean(),
      buyerNetMatches: z.boolean().nullable(),
      termsComplete: z.boolean(),
      /** Our side (quantities, adjustments) editable: brouillon AND contracts.manage. */
      canEdit: z.boolean(),
      /**
       * contracts.manage whatever the status (BTP-001): the buyer's figures after "Proposer", the Checker
       * request once approved, the payment clock once invoiced. The buttons add the status rule.
       */
      canManage: z.boolean(),
      canPost: z.boolean(),
    })
    .nullable(),
});

/**
 * contracts.manage. A new brouillon décompte n+1 (needs n 'facture': 409 invalid_transition; a
 * 'definitif' needs a provisional reception). Quantities start at the previous cumulative (or from the
 * attachement when given); penaltyDaysOurs defaults to the contract's days late. Same clientEventId +
 * same content -> the same id.
 */
export const decomptesCreate = defineOp({
  name: 'decomptes.create',
  input: z.strictObject({
    ...ClientEvent,
    contractId: Id,
    kind: DecompteKind.default('provisoire'),
    attachementId: Id.nullable().default(null),
    periodTo: IsoDate,
  }),
  output: IdAnswer,
});

/** Our manual adjustments (retenue_garantie / penalite are computed and refused here). */
export const AdjustmentInput = z.strictObject({
  code: AdjustmentCode,
  label: ShortText(200),
  sign: z.union([z.literal(1), z.literal(-1)]),
  /** Cumulative to date, magnitude (the sign is applied by the server). */
  amountCumOursCentimes: Money,
});

/**
 * contracts.manage. Edits OUR side of a brouillon décompte (409 already_decided otherwise). lines sets
 * our cumulative quantities; a quantity below the previous décompte's -> 409 cumulative_decrease.
 * adjustments replaces the manual adjustments (retenue_garantie and penalite are computed and refused,
 * 400 invalid_event). kind / attachementId are fixed at creation (400 invalid_event). The buyer's
 * figures are typed with decomptes.record_approved. A saved change bumps rev (a new check).
 */
export const decomptesSave = defineOp({
  name: 'decomptes.save',
  input: z.strictObject({
    decompteId: Id,
    fields: z.strictObject({
      kind: DecompteKind.optional(),
      attachementId: Id.nullable().optional(),
      periodTo: IsoDate.optional(),
      penaltyDaysOurs: z.number().int().min(0).max(3650).optional(),
    }).optional(),
    lines: z.array(z.strictObject({ priceLineId: Id, qtyCumOurs: Qty })).max(2000).optional(),
    adjustments: z.array(AdjustmentInput).max(50).optional(),
  }),
  output: Ok,
});

/** contracts.manage. brouillon -> propose (sent to the buyer). 409 terms_incomplete while a term is empty. */
export const decomptesPropose = defineOp({ name: 'decomptes.propose', input: z.strictObject({ decompteId: Id }), output: Ok });

/**
 * contracts.manage. propose (or approuve, before the invoice) -> approuve: the buyer's figures and the
 * net printed on the buyer's paper. lines: the buyer's cumulative quantity per prix line (null = same
 * as ours); adjustments: the buyer's cumulative amount per code already on the décompte (null = ours /
 * the rule; an unknown code -> 400 invalid_event). The server computes the buyer side from them;
 * buyerNetCumCentimes different from that computed net -> 400 totals_mismatch, nothing kept.
 */
export const decomptesRecordApproved = defineOp({
  name: 'decomptes.record_approved',
  input: z.strictObject({
    decompteId: Id,
    approvedOn: IsoDate,
    buyerNetCumCentimes: Centimes,
    buyerDocumentId: Id.nullable().default(null),
    lines: z.array(z.strictObject({ priceLineId: Id, qtyCumBuyer: Qty.nullable() })).max(2000).optional(),
    adjustments: z.array(z.strictObject({ code: AdjustmentCode, amountCumBuyerCentimes: Money.nullable() })).max(50).optional(),
  }),
  output: Ok,
  stepUp: true,
});

/** contracts.manage. The Checker compares the décompte with the buyer's paper (subject decompte_approved). */
export const decomptesRequestCheck = defineOp({
  name: 'decomptes.request_check',
  input: z.strictObject({ decompteId: Id }),
  output: z.strictObject({ checkId: Id }),
});

/**
 * contracts.post + sales.manage, with a fresh PIN. An approved décompte becomes a DRAFT invoice (one line
 * per VAT rate, HT prices, due = invoiceDate + payment days; null = today) and its holdbacks are
 * written; the décompte goes facture. Needs the approved Checker at the current rev and the approved
 * terms check (409 check_required), status approuve (409 invalid_transition), a non-negative
 * instalment per rate (409 negative_instalment). Same clientEventId + same content -> the same
 * invoiceId; other content -> 400 invalid_event. Posting the invoice is invoices.post.
 */
export const decomptesCreateInvoice = defineOp({
  name: 'decomptes.create_invoice',
  input: z.strictObject({ ...ClientEvent, decompteId: Id, invoiceDate: IsoDate.nullable().default(null) }),
  output: z.strictObject({ invoiceId: Id }),
  stepUp: true,
});

// ---- holdbacks ---------------------------------------------------------------------------------

export const HoldbackRow = z.strictObject({
  id: Id,
  contractId: Id,
  contractNumber: z.string(),
  decompteId: Id,
  decompteNumber: z.number().int(),
  invoiceId: Id,
  invoiceNumber: z.string().nullable(),
  kind: HoldbackKind,
  amountCentimes: z.number().int(),
  expectedReleaseOn: IsoDate.nullable(),
  releasedOn: IsoDate.nullable(),
});

/**
 * contracts.view. Holdbacks (retenues, penalties, advances withheld on invoices), newest first,
 * apart from the invoice aging. state 'open' = not released. openCentimes = sum of the open ones
 * over the whole filtered set.
 */
export const holdbacksList = defineOp({
  name: 'holdbacks.list',
  input: z.strictObject({
    contractId: Id.nullable().default(null),
    state: z.enum(['all', 'open', 'released']).default('all'),
    ...PageFields,
  }),
  output: z.strictObject({ rows: z.array(HoldbackRow), total: z.number().int(), openCentimes: z.number().int() }),
});

// ---- public payments (the payment clock) -------------------------------------------------------

export const PublicPaymentRow = z.strictObject({
  decompteId: Id,
  contractId: Id,
  contractNumber: z.string(),
  decompteNumber: z.number().int(),
  invoiceId: Id.nullable(),
  invoiceNumber: z.string().nullable(),
  /** Period TTC - period retenue (the base of the interest). */
  baseCentimes: z.number().int(),
  filedOn: IsoDate,
  /** Typed, else filed + 31 days. */
  serviceFaitOn: IsoDate,
  /** service fait + payment days + suspended days. */
  dueOn: IsoDate,
  paidOn: IsoDate.nullable(),
  daysLate: z.number().int(),
  /** Null when a quarter has no rate (see missingQuarters) or the contract has no payment decree. */
  interestCentimes: z.number().int().nullable(),
  /** 'YYYY-Qn' of the late days that have no moratory rate. */
  missingQuarters: z.array(z.string().regex(/^\d{4}-Q[1-4]$/)),
  clientKind: ContractClientKind,
});

/** contracts.view. Décomptes with a payment clock, most late first; paid ones last. */
export const publicPaymentsList = defineOp({
  name: 'public_payments.list',
  input: z.strictObject({
    contractId: Id.nullable().default(null),
    state: z.enum(['all', 'waiting', 'late', 'paid']).default('all'),
    ...PageFields,
  }),
  output: z.strictObject({ rows: z.array(PublicPaymentRow), total: z.number().int() }),
});

/**
 * contracts.manage. Sets the clock of a décompte: filedOn (the buyer received it), serviceFaitOn (typed,
 * null = deemed filed + 31 days) and the suspensions (replaced as a whole; toOn null = still open).
 * Only for a public contract with a payment decree (400 invalid_event otherwise).
 */
export const paymentClocksSave = defineOp({
  name: 'payment_clocks.save',
  input: z.strictObject({
    decompteId: Id,
    filedOn: IsoDate,
    serviceFaitOn: IsoDate.nullable().default(null),
    suspensions: z
      .array(z.strictObject({ fromOn: IsoDate, toOn: IsoDate.nullable().default(null), reason: ShortText(500) }))
      .max(20)
      .default([]),
  }),
  output: Ok,
});

/** One dated thing to watch on the dossier. refId: the décompte (payment_due, retenue_release), the guarantee (caution_*), null (works_end). */
/** The base of the margin today (0188): work done from the attachements, or billed when none is entered yet. */
export const DossierMarginBase = z.enum(['work_done', 'billed']);
export const DossierEventKind = z.enum(['works_end', 'payment_due', 'retenue_release', 'caution_setup', 'caution_release']);

/**
 * contracts.view (0185 app.contract_dossier). "Dossier du marché": every figure of one contract in one
 * read, all computed by the server. Another company's contract or an unknown id -> 404 not_found.
 * billing: billed = posted décompte invoices minus posted credit notes on them (drafts apart); paid = live
 * payment allocations; outstanding = per posted invoice max(0, TTC - holdbacks - credit notes - paid).
 * blocked: retenue de garantie held (posted, not released) + cautions at the bank (active / à libérer /
 * mainlevée demandée) of the contract or its tender. costs: null unless the caller holds costs.view;
 * labour + materials + subcontracting + supplierBills = total (the project's actual costs, company cost
 * basis); marginToday = work done HT (else billed HT) - total; expectedMargin = current HT - planned cost (null without budget
 * lines). events: at most 20, oldest first; late = before today (Casablanca).
 * 0188 (Ali 2026-11-20): work done (attachements) and the margin on it; marginBase says which base is used.
 */
export const contractsDossier = defineOp({
  name: 'contracts.dossier',
  input: z.strictObject({ contractId: Id }),
  output: z.strictObject({
    contract: z.strictObject({
      id: Id,
      number: z.string(),
      object: z.string(),
      clientKind: ContractClientKind,
      status: ContractStatus,
      customerId: Id,
      customerName: z.string(),
      projectId: Id,
      tenderId: Id.nullable(),
      plannedEndOn: IsoDate.nullable(),
      daysLate: z.number().int(),
    }),
    amount: z.strictObject({
      initialHtCentimes: Centimes,
      initialVatCentimes: Centimes,
      initialTtcCentimes: Centimes,
      avenantsTtcCentimes: Centimes,
      currentHtCentimes: Centimes,
      currentVatCentimes: Centimes,
      currentTtcCentimes: Centimes,
    }),
    billing: z.strictObject({
      billedHtCentimes: Centimes,
      billedTtcCentimes: Centimes,
      /** billed TTC / current TTC, basis points; null when the current amount is 0. */
      billedBp: z.number().int().nullable(),
      draftTtcCentimes: Centimes,
      paidCentimes: Centimes,
      outstandingCentimes: Centimes,
      invoiceCount: z.number().int(),
      /** 0188: attachements of the contract (any status). */
      attachementCount: z.number().int(),
      /** Work done HT: cumulative attachement quantities x contract prices (rounded per line) + the price revision; null without an attachement. */
      workDoneHtCentimes: Centimes.nullable(),
      /** Of which the price revision HT (latest décompte's cumulative, as the décompte reads it); null without an attachement. */
      workDoneRevisionHtCentimes: Centimes.nullable(),
      /** max(work done - billed HT, 0), "Travaux réalisés non facturés"; null without an attachement. */
      workNotBilledHtCentimes: Centimes.nullable(),
      /** max(billed HT - work done, 0), "Facturé en avance"; null without an attachement. */
      billedAheadHtCentimes: Centimes.nullable(),
    }),
    blocked: z.strictObject({
      retenueHeldCentimes: Centimes,
      cautionsCentimes: Centimes,
      totalCentimes: Centimes,
      cautions: z.array(
        z.strictObject({
          id: Id,
          kind: GuaranteeKind,
          form: GuaranteeForm,
          bank: z.string().nullable(),
          reference: z.string().nullable(),
          status: GuaranteeStatus,
          amountCentimes: Centimes,
          expectedReleaseOn: IsoDate.nullable(),
        }),
      ),
    }),
    costs: z
      .strictObject({
        costBasis: z.enum(['ht', 'ttc']),
        labourCentimes: Centimes,
        materialsCentimes: Centimes,
        subcontractingCentimes: Centimes,
        supplierBillsCentimes: Centimes,
        totalCentimes: Centimes,
        /** 0188: 'work_done' (an attachement exists) or 'billed' (fallback: none entered yet). */
        marginBase: DossierMarginBase,
        /** Work done HT, else billed HT. */
        marginBaseHtCentimes: Centimes,
        /** marginBaseHt - total costs. */
        marginTodayCentimes: Centimes,
        marginTodayBp: z.number().int().nullable(),
        contractHtCentimes: Centimes,
        plannedCostCentimes: Centimes.nullable(),
        expectedMarginCentimes: Centimes.nullable(),
        expectedMarginBp: z.number().int().nullable(),
      })
      .nullable(),
    events: z.array(
      z.strictObject({
        kind: DossierEventKind,
        on: IsoDate,
        late: z.boolean(),
        refId: Id.nullable(),
        decompteNumber: z.number().int().nullable(),
        amountCentimes: Centimes.nullable(),
      }),
    ),
  }),
});

/**
 * contracts.post, PIN. Release a retenue de garantie (0233 release_holdback_once): the holdback gets its release date and
 * the ledger posts the release (3423 against the customer). Replay-safe on clientEventId. Not a retenue_garantie or not
 * on a posted invoice -> invalid_event / not_ready; unknown -> not_found; dated in a locked month -> 409 period_locked.
 */
export const contractsHoldbackRelease = defineOp({
  name: 'contracts.holdback_release',
  input: z.strictObject({ clientEventId: Id, holdbackId: Id, releasedOn: IsoDate }),
  output: IdAnswer,
  stepUp: true,
});

export const CONTRACTS_OPS = [
  contractsList,
  contractsGet,
  contractsCreateFromTender,
  contractsCreate,
  contractsUpdate,
  contractsUpdateTerms,
  contractsRequestTermsCheck,
  contractsSetStatus,
  contractTermSetsList,
  contractTermSetsSave,
  contractLinesList,
  serviceOrdersList,
  serviceOrdersSave,
  serviceOrdersDelete,
  amendmentsList,
  amendmentsSave,
  amendmentsApprove,
  receptionsList,
  receptionsSave,
  contractGuaranteesSave,
  attachementsList,
  attachementsGet,
  attachementsSave,
  attachementsFile,
  attachementsAccept,
  decomptesList,
  decomptesGet,
  decomptesCreate,
  decomptesSave,
  decomptesPropose,
  decomptesRecordApproved,
  decomptesRequestCheck,
  decomptesCreateInvoice,
  holdbacksList,
  contractsHoldbackRelease,
  publicPaymentsList,
  paymentClocksSave,
  contractsDossier,
] as const;
