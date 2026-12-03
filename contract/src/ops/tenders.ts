// Marchés publics, the "win" half (plan 2026-11-18-plan-new-apps.md §6, slice MP1; database 0068):
// tenders (appels d'offres) found -> studied -> prepared -> filed -> won / lost, their lots, the papers
// checklist per envelope (state computed on the submission day against the Drive papers), the price
// schedule (bordereau des prix) priced with the quote engine's maths, the caution provisoire, the
// Checker gate on the bid, the company's qualification certificates (construction plan C-11).
//
// Rights (all checked in the database): tenders.view reads everything here except costs; tenders.manage
// writes; tenders.submit decides go / no-go and marks the bid filed (with a fresh PIN); costs.view reads
// and writes the cost column of the lines (owner-only figure: the Checker never holds it); the price
// from the cost history needs the owner's estimate too. partners.edit marks a customer as a public buyer.
// None is a shop op.
//
// Times: every deadline is TYPED and SHOWN in Casablanca wall-clock time ('YYYY-MM-DDTHH:MM', *Local
// fields); the matching *At / submissionDeadline fields are ISO instants. daysLeft and the chip colour
// are computed by the server (Casablanca days).
//
// Errors: 409 already_decided (the bid content after filing, a decided guarantee, an approved check
// asked again), 409 invalid_transition (stage / guarantee moves), 409 tender_not_ready ("Marquer
// déposé" while anything is red, or a check asked without priced lines / deadline), 409
// deadline_passed, 409 check_required (no approved check of the current bid revision), 409
// duplicate_document (same portal notice twice; a second live provisoire), 409 code_taken (lot no.,
// template label), 409 document_linked (a lot in use), 400 invalid_amount (a guarantee that differs from
// the caution without a reason), 400 invalid_rate, 400 invalid_date (a deadline typed in the past, a
// date in the future), 404 not_found (another company's record, a Drive document the caller cannot read).
import { z } from 'zod';
import { defineOp } from '../op.js';
import { GroupKey, Id, IdAnswer, listPage, listQuery, Ok, Timestamp } from './common.js';
import { DocType } from './drive.js';
import { ActivityState, IsoDate } from './sales.js';

export const TenderStage = z.enum(['repere', 'etude', 'preparation', 'depose', 'gagne', 'perdu', 'annule']);
/** The stages the board's drag may set (the others have their own ops). */
export const TenderOpenStage = z.enum(['repere', 'etude', 'preparation']);
export const TenderNature = z.enum(['travaux', 'fournitures', 'services']);
export const TenderProcedure = z.enum(['aoo', 'aor', 'concours', 'consultation', 'bon_de_commande', 'autre']);
export const Envelope = z.enum(['administratif', 'technique', 'additif', 'offre_technique', 'offre_financiere']);
export const AskedFrom = z.enum(['tous', 'attributaire']);
/** pret = valid on the submission day; expire = the paper expires before it (orange, renewable); manquant = red. */
export const RequirementState = z.enum(['pret', 'expire', 'manquant', 'sans_objet']);
/** J-n chip (§6.10 idea 1): green > 14 days, neutral 8-14, orange 3-7, red <= 2, grey = passed or not open. */
export const DeadlineChip = z.enum(['green', 'neutral', 'orange', 'red', 'grey']);
export const PapersRing = z.enum(['green', 'orange', 'red']);
/**
 * The Checker's answer on the CURRENT revision (an older approval counts as none). The *.get answers
 * add checkRedo (MP1b, 0103): true = 'none' because an edit came after an approval ("vérification à
 * refaire"), false = never asked (or waiting / approved / rejected).
 */
export const CheckState = z.enum(['none', 'waiting', 'approved', 'rejected']);
export const TenderLineKind = z.enum(['section', 'prix']);
export const GuaranteeKind = z.enum(['provisoire', 'definitive', 'retenue', 'avance', 'autre']);
export const GuaranteeForm = z.enum(['caution_bancaire', 'depot', 'retenue_sur_acomptes']);
export const GuaranteeStatus = z.enum(['a_constituer', 'active', 'a_liberer', 'mainlevee_demandee', 'liberee', 'saisie']);
export const BuyerType = z.enum(['etat', 'collectivite', 'etablissement_public', 'autre']);
/**
 * Suggested Drive doc types of the company's papers (the vault). Any DocType is accepted; these are the
 * ones the travaux template uses. Values only: labels are the web's.
 */
export const VAULT_DOC_TYPES = [
  'attestation_fiscale',
  'attestation_cnss',
  'registre_commerce',
  'statuts',
  'pouvoirs',
  'references',
  'certificat_qualification',
  'assurance',
] as const;

/** Casablanca wall-clock time, 'YYYY-MM-DDTHH:MM'. */
export const LocalDateTime = z.string().regex(/^\d{4}-(0[1-9]|1[0-2])-(0[1-9]|[12]\d|3[01])T([01]\d|2[0-3]):[0-5]\d$/);
/** The official portal only (stored, never fetched by the server). */
export const PortalUrl = z
  .string()
  .trim()
  .max(500)
  .regex(/^https:\/\/(www\.)?marchespublics\.gov\.ma\/\S*$/);
const Money = z.number().int().min(0).max(100_000_000_000_000);
const Reference = z.string().trim().min(1).max(100);
const Label = z.string().trim().min(1).max(300);
const Reason = z.string().trim().min(1).max(500);
const ShortText = (max: number) => z.string().trim().min(1).max(max);

// ---- tenders -------------------------------------------------------------------------------------

export const TenderRow = z.strictObject({
  id: Id,
  reference: z.string(),
  object: z.string(),
  buyerName: z.string(),
  buyerCustomerId: Id.nullable(),
  nature: TenderNature,
  procedure: TenderProcedure.nullable(),
  stage: TenderStage,
  estimateCentimes: z.number().int().nullable(),
  cautionCentimes: z.number().int().nullable(),
  submissionDeadline: Timestamp.nullable(),
  submissionDeadlineLocal: z.string().nullable(),
  daysLeft: z.number().int().nullable(),
  deadlineChip: DeadlineChip.nullable(),
  openingLocal: z.string().nullable(),
  place: z.string().nullable(),
  qualificationText: z.string().nullable(),
  /** "tous" papers of the bid lots: ready / counted (sans objet left out); ring null when none. */
  papersReady: z.number().int(),
  papersTotal: z.number().int(),
  papersRing: PapersRing.nullable(),
  /** The bid's TTC: the lots we bid on (and lines without a lot), each lot's HT + VAT per rate, summed (same rule as tender_lines.list). */
  bidTtcCentimes: z.number().int(),
  goDecision: z.enum(['go', 'no_go']).nullable(),
  responsibleUserId: Id.nullable(),
  responsibleName: z.string().nullable(),
  portalUrl: z.string().nullable(),
  createdAt: Timestamp,
});

/**
 * tenders.view. Filters: 'open' (repere..depose) and the seven stages OR-ed together; 'mine'
 * (responsible = me) and 'due_week' (deadline within 7 Casablanca days, not passed) AND-ed. Search:
 * reference, object or buyer (contains, any case). Groups: stage, nature, buyer, responsible.
 * Sort 'deadline' puts tenders without a deadline last.
 */
export const TendersQuery = listQuery({
  filters: ['open', 'repere', 'etude', 'preparation', 'depose', 'gagne', 'perdu', 'annule', 'mine', 'due_week'],
  groupBys: ['stage', 'nature', 'buyer', 'responsible'],
  searchFields: ['reference', 'object', 'buyer'],
  sortFields: ['deadline', 'created', 'estimate', 'reference'],
  defaultSort: { field: 'deadline', dir: 'asc' },
}).extend({ ...GroupKey });
/**
 * A list row (MP1b, 0103): activityState = the worst planned activity on the tender (one
 * app.record_activity_states call per page); submittedLateEntry = the late-typed filing mark (F5);
 * siteVisitLocal = the site visit, Casablanca wall-clock.
 */
export const TenderListRow = TenderRow.extend({
  activityState: ActivityState,
  submittedLateEntry: z.boolean(),
  siteVisitLocal: z.string().nullable(),
  /**
   * 0506: true = the tender has no caution of its own and cautionCentimes is the sum of the cautions of the lots
   * we bid on ("somme des lots"); the header stays empty (tenders.get prints the stored value).
   */
  cautionFromLots: z.boolean(),
});
export const tendersList = defineOp({ name: 'tenders.list', input: TendersQuery, output: listPage(TenderListRow) });

/**
 * tenders.view. The board's column heads (count, estimate sum per stage) and "argent bloqué en banque":
 * guarantees active + to release + release asked (and the amount still to set up).
 */
export const tendersAggregate = defineOp({
  name: 'tenders.aggregate',
  input: z.strictObject({}),
  output: z.strictObject({
    byStage: z.array(z.strictObject({ stage: TenderStage, count: z.number().int(), estimateCentimes: z.number().int() })),
    blockedCentimes: z.number().int(),
    toSetUpCentimes: z.number().int(),
    blockedCount: z.number().int(),
  }),
});

export const TenderCalendarKind = z.enum(['submission_deadline', 'opening', 'site_visit', 'questions_deadline', 'guarantee_release']);

/**
 * tenders.view. Échéances (M-MP-03) between two Casablanca days, both included: the records' own dates
 * (deadline, opening, site visit, questions; a guarantee's expected release while not released). Tender dates
 * only while the tender is open (repere / etude / preparation), plus the opening of a filed one: no-go, cancelled,
 * won and lost tenders drop out (their cautions' releases stay).
 * day = the Casablanca day; at / local = the instant and its Casablanca wall-clock (null for a date-only event).
 * daysLeft / chip (G9): app.deadline_chip on the event (a date-only event counts until the end of its Casablanca
 * day): whole Casablanca days from today and the J-n colour, grey once passed. The web only draws them.
 */
export const tendersCalendar = defineOp({
  name: 'tenders.calendar',
  input: z.strictObject({ from: IsoDate, to: IsoDate }),
  output: z.array(
    z.strictObject({
      kind: TenderCalendarKind,
      tenderId: Id,
      guaranteeId: Id.nullable(),
      reference: z.string(),
      buyerName: z.string(),
      stage: TenderStage,
      day: IsoDate,
      at: Timestamp.nullable(),
      local: z.string().nullable(),
      daysLeft: z.number().int(),
      chip: DeadlineChip,
    }),
  ),
});

export const TenderLot = z.strictObject({
  id: Id,
  lotNo: z.number().int(),
  object: z.string(),
  estimateCentimes: z.number().int().nullable(),
  cautionCentimes: z.number().int().nullable(),
  weBid: z.boolean(),
  result: z.enum(['gagne', 'perdu']).nullable(),
  /** 0506: the lot's qualification and agréments as the notice stated them (copied on "Suivre"; null otherwise). */
  qualificationText: z.string().nullable(),
  agrements: z.string().nullable(),
});

/**
 * tenders.view. One tender; null for an unknown id or another company's. checkState = the Checker on
 * the current bid revision. can*: what the caller's role allows (the web hides buttons).
 */
export const tendersGet = defineOp({
  name: 'tenders.get',
  input: z.strictObject({ tenderId: Id }),
  output: TenderRow.extend({
    portalRef: z.string().nullable(),
    portalOrg: z.string().nullable(),
    openingAt: Timestamp.nullable(),
    siteVisitAt: Timestamp.nullable(),
    siteVisitLocal: z.string().nullable(),
    questionsDeadline: Timestamp.nullable(),
    questionsDeadlineLocal: z.string().nullable(),
    offerValidityDays: z.number().int().nullable(),
    projectId: Id.nullable(),
    pricesIncludeVat: z.boolean(),
    bidRev: z.number().int(),
    checkState: CheckState,
    /** "Vérification à refaire": state none after an edit that followed an approval (0103). */
    checkRedo: z.boolean(),
    goDecidedBy: Id.nullable(),
    goDecidedAt: Timestamp.nullable(),
    goNote: z.string().nullable(),
    submittedAt: Timestamp.nullable(),
    /** The filing time as Casablanca wall-clock text, printed by the server (the web never converts). */
    submittedAtLocal: z.string().nullable(),
    submittedBy: Id.nullable(),
    submittedRev: z.number().int().nullable(),
    /** Recorded after the deadline with a stated time, a note and the portal receipt (Verdict MP1 F5). */
    submittedLateEntry: z.boolean(),
    submittedNote: z.string().nullable(),
    portalReceiptDocumentId: Id.nullable(),
    winnerName: z.string().nullable(),
    winningAmountCentimes: z.number().int().nullable(),
    ourRank: z.number().int().nullable(),
    lostReason: z.string().nullable(),
    resultAt: Timestamp.nullable(),
    cancelReason: z.string().nullable(),
    driveFolderId: Id.nullable(),
    lots: z.array(TenderLot),
    papersExpired: z.number().int(),
    papersMissing: z.number().int(),
    bidHtCentimes: z.number().int(),
    bidVatCentimes: z.number().int(),
    unpricedLines: z.number().int(),
    guaranteeCount: z.number().int(),
    documentCount: z.number().int(),
    canManage: z.boolean(),
    canSubmit: z.boolean(),
    canSeeCosts: z.boolean(),
    /** 0214: the buyer customer's name (null when no customer is linked). */
    buyerCustomerName: z.string().nullable(),
    /** 0214: the contract made from this tender (null until "Créer le marché"); once there, the buyer link is fixed. */
    contractId: Id.nullable(),
    /** 0215: lieu d'ouverture des plis (apart from the execution place), agréments, variante (from the notice or typed). */
    openingPlace: z.string().nullable(),
    agrements: z.string().nullable(),
    variant: z.boolean().nullable(),
    /** 0506: copied from the notice on "Suivre" (null otherwise): date de mise en ligne (Casablanca wall-clock), type
     * d'annonce, domaines d'activité (" ; "-joined), prix d'acquisition des plans. Read-only. */
    publishedLocal: z.string().nullable(),
    noticeType: z.string().nullable(),
    activityDomains: z.string().nullable(),
    plansPriceCentimes: z.number().int().nullable(),
  }).nullable(),
});

const TenderFields = {
  buyerCustomerId: Id.nullable().optional(),
  procedure: TenderProcedure.nullable().optional(),
  portalUrl: PortalUrl.nullable().optional(),
  estimateCentimes: Money.nullable().optional(),
  cautionCentimes: Money.nullable().optional(),
  /** Must be in the future when typed (400 invalid_date). */
  submissionDeadline: LocalDateTime.nullable().optional(),
  openingAt: LocalDateTime.nullable().optional(),
  siteVisitAt: LocalDateTime.nullable().optional(),
  questionsDeadline: LocalDateTime.nullable().optional(),
  offerValidityDays: z.number().int().min(1).max(3650).nullable().optional(),
  place: ShortText(200).nullable().optional(),
  qualificationText: ShortText(2000).nullable().optional(),
  responsibleUserId: Id.nullable().optional(),
  projectId: Id.nullable().optional(),
  /** 0215. After filing, openingAt and openingPlace may still change (a postponed opening). */
  openingPlace: ShortText(500).nullable().optional(),
  agrements: ShortText(1000).nullable().optional(),
  variant: z.boolean().nullable().optional(),
};

/**
 * tenders.manage. "Nouvel appel d'offres": a tender at stage repere (the pasted link of v1 is kept,
 * never fetched). The nature's paper template is applied, the caution provisoire prepared (a_constituer)
 * when a caution is given, the Drive folder Marchés publics / year / reference made. Bids are HT only
 * (unit prices HT; VAT per lot and rate on the total). Same clientEventId + same content -> the same
 * id; the same portal notice twice -> 409 duplicate_document.
 */
export const tendersCreate = defineOp({
  name: 'tenders.create',
  input: z.strictObject({
    clientEventId: Id,
    reference: Reference,
    buyerName: ShortText(200),
    object: ShortText(2000),
    nature: TenderNature,
    ...TenderFields,
  }),
  output: IdAnswer,
});

/**
 * tenders.manage. A key absent = unchanged. A change of reference, buyer, object, deadline, estimate or
 * caution is a new bid revision (the waiting check is superseded). After filing only
 * responsibleUserId / projectId (else 409 already_decided).
 */
export const tendersUpdate = defineOp({
  name: 'tenders.update',
  input: z.strictObject({
    tenderId: Id,
    fields: z.strictObject({
      reference: Reference.optional(),
      buyerName: ShortText(200).optional(),
      object: ShortText(2000).optional(),
      nature: TenderNature.optional(),
      ...TenderFields,
    }),
  }),
  output: Ok,
});

/** tenders.manage. The board's drag between repere, etude and preparation (else 409 invalid_transition). */
export const tendersSetStage = defineOp({
  name: 'tenders.set_stage',
  input: z.strictObject({ tenderId: Id, stage: TenderOpenStage }),
  output: Ok,
});

/**
 * tenders.submit. Go (repere / etude move to preparation) or no-go (the tender is cancelled, its
 * provisoires released). Open tenders only.
 */
export const tendersDecideGo = defineOp({
  name: 'tenders.decide_go',
  input: z.strictObject({ tenderId: Id, go: z.boolean(), note: z.string().trim().max(500).nullable().default(null) }),
  output: Ok,
});

/**
 * tenders.manage. Asks the Checker to approve the current bid revision (header, lots, papers list, lines;
 * never a cost). Needs a future deadline and every price line of the bid lots priced (409
 * tender_not_ready / deadline_passed). Asked again unchanged -> the same check id.
 */
export const tendersRequestCheck = defineOp({
  name: 'tenders.request_check',
  input: z.strictObject({ tenderId: Id }),
  output: z.strictObject({ checkId: Id }),
});

/**
 * tenders.submit + fresh PIN. "Marquer déposé" (the bid was filed on the portal with the company's
 * certificate). Refused while anything is red: stage preparation with go decided, every "tous" paper of
 * the bid lots ready on the submission day, the lines (with lots: each bid lot has a priced line and no
 * line is without a lot), every caution asked held by an ACTIVE provisoire (409 tender_not_ready); no
 * approved check of this bid revision, or a required caution not approved by the Checker at its current
 * revision (409 check_required). submittedAtLocal = the filing time in Casablanca wall-clock (null =
 * now; later than now -> 400 invalid_date; later than the deadline -> 409 deadline_passed). Recorded
 * AFTER the deadline: submittedAtLocal, a note of 10..500 characters and receiptDocumentId are all
 * required (else 409 deadline_passed); the tender is then flagged submittedLateEntry. Same clientEventId + same
 * content -> ok again (nothing re-run); other content -> 400 invalid_event (0114).
 */
export const tendersMarkSubmitted = defineOp({
  name: 'tenders.mark_submitted',
  input: z.strictObject({
    clientEventId: Id,
    tenderId: Id,
    submittedAtLocal: LocalDateTime.nullable().default(null),
    note: z.string().trim().max(500).nullable().default(null),
    receiptDocumentId: Id.nullable().default(null),
  }),
  output: Ok,
  stepUp: true,
});

/**
 * tenders.manage. Filed -> won. lotIds null = every bid lot (the other bid lots are lost); winning
 * amount null = our TTC on the won lots. "Créer le marché" comes with the contracts (MP3a). 0215: refused
 * (400 invalid_date) while the opening date is in the future; tenders.mark_lost too.
 */
export const tendersMarkWon = defineOp({
  name: 'tenders.mark_won',
  input: z.strictObject({
    tenderId: Id,
    lotIds: z.array(Id).min(1).max(200).nullable().default(null),
    winningAmountCentimes: Money.nullable().default(null),
  }),
  output: Ok,
});

/** tenders.manage. Filed -> lost (M-MP-11): the provisoires go to release, with an activity on the tender. */
export const tendersMarkLost = defineOp({
  name: 'tenders.mark_lost',
  input: z.strictObject({
    tenderId: Id,
    winnerName: ShortText(200).nullable().default(null),
    winningAmountCentimes: Money.nullable().default(null),
    ourRank: z.number().int().min(1).max(1000).nullable().default(null),
    reason: z.string().trim().max(500).nullable().default(null),
  }),
  output: Ok,
});

/** tenders.manage. An open or filed tender -> annule (reason required); provisoires released. */
export const tendersCancel = defineOp({
  name: 'tenders.cancel',
  input: z.strictObject({ tenderId: Id, reason: Reason }),
  output: Ok,
});

/** partners.edit. A customer as public buyer (type) or not (type must be null). */
export const publicBuyersSet = defineOp({
  name: 'public_buyers.set',
  input: z.strictObject({ customerId: Id, isPublicBuyer: z.boolean(), buyerType: BuyerType.nullable().default(null) }),
  output: Ok,
});

/**
 * tenders.manage (0214). The buyer customer of a tender (the maître d'ouvrage the contract is made with), at any
 * stage until a contract exists for the tender (then 409 already_decided). The customer is marked a public buyer.
 * Not a bid change (no new revision). null unlinks. Unknown or inactive customer -> 404 not_found.
 */
export const tendersSetBuyer = defineOp({
  name: 'tenders.set_buyer',
  input: z.strictObject({ tenderId: Id, customerId: Id.nullable() }),
  output: Ok,
});

/** partners.view. The customers marked as public buyers (for the buyer picker). */
export const publicBuyersList = defineOp({
  name: 'public_buyers.list',
  input: z.strictObject({}),
  output: z.array(z.strictObject({ id: Id, name: z.string(), buyerType: BuyerType.nullable(), ice: z.string().nullable() })),
});

// ---- lots ----------------------------------------------------------------------------------------

/** tenders.manage. New lot (lotId absent) or change; a new bid revision. Same lot no. -> 409 code_taken. */
export const tenderLotsSave = defineOp({
  name: 'tender_lots.save',
  input: z.strictObject({
    tenderId: Id,
    lotId: Id.optional(),
    lotNo: z.number().int().min(1).max(999).optional(),
    object: ShortText(1000).optional(),
    estimateCentimes: Money.nullable().optional(),
    cautionCentimes: Money.nullable().optional(),
    weBid: z.boolean().optional(),
  }),
  output: IdAnswer,
});

/** tenders.manage. A lot with lines, papers or a guarantee set up -> 409 document_linked. */
export const tenderLotsDelete = defineOp({ name: 'tender_lots.delete', input: z.strictObject({ lotId: Id }), output: Ok });

// ---- papers --------------------------------------------------------------------------------------

export const TenderRequirementRow = z.strictObject({
  id: Id,
  lotId: Id.nullable(),
  lotNo: z.number().int().nullable(),
  envelope: Envelope,
  label: z.string(),
  askedFrom: AskedFrom,
  docType: z.string().nullable(),
  markedReady: z.boolean(),
  notApplicable: z.boolean(),
  position: z.number().int(),
  state: RequirementState,
  documentId: Id.nullable(),
  /** Null when the caller cannot read the attached document (Drive rules). */
  documentName: z.string().nullable(),
  documentExpiresOn: IsoDate.nullable(),
});

/** tenders.view. The checklist, in order, with each paper's state on the submission day, and the ring. */
export const tenderRequirementsList = defineOp({
  name: 'tender_requirements.list',
  input: z.strictObject({ tenderId: Id }),
  output: z.strictObject({
    rows: z.array(TenderRequirementRow),
    ready: z.number().int(),
    total: z.number().int(),
    expired: z.number().int(),
    missing: z.number().int(),
    ring: PapersRing.nullable(),
  }),
});

/**
 * tenders.manage. New paper (requirementId absent) or change. Changing the list (lot, envelope, label,
 * asked from, doc type) is a new bid revision; ticking markedReady (papers without docType only) or
 * notApplicable is not. Open tender only.
 */
export const tenderRequirementsSave = defineOp({
  name: 'tender_requirements.save',
  input: z.strictObject({
    tenderId: Id,
    requirementId: Id.optional(),
    fields: z.strictObject({
      lotId: Id.nullable().optional(),
      envelope: Envelope.optional(),
      label: Label.optional(),
      askedFrom: AskedFrom.optional(),
      docType: DocType.nullable().optional(),
      markedReady: z.boolean().optional(),
      notApplicable: z.boolean().optional(),
    }),
  }),
  output: IdAnswer,
});

/** tenders.manage. Open tender only; a new bid revision. */
export const tenderRequirementsDelete = defineOp({
  name: 'tender_requirements.delete',
  input: z.strictObject({ requirementId: Id }),
  output: Ok,
});

/** tenders.manage. Attaches a Drive document the caller can read (404 otherwise), or detaches (null). */
export const tenderRequirementsAttach = defineOp({
  name: 'tender_requirements.attach',
  input: z.strictObject({ requirementId: Id, documentId: Id.nullable() }),
  output: Ok,
});

/** tenders.manage. The nature's template again: only the papers not on the list yet. */
export const tenderRequirementsApplyTemplate = defineOp({
  name: 'tender_requirements.apply_template',
  input: z.strictObject({ tenderId: Id }),
  output: z.strictObject({ added: z.number().int() }),
});

export const TenderTemplateRow = z.strictObject({
  id: Id,
  nature: TenderNature,
  envelope: Envelope,
  label: z.string(),
  askedFrom: AskedFrom,
  docType: z.string().nullable(),
  position: z.number().int(),
  /** Shipped by Mosaid, "to check against the decree"; false once the company edits it. */
  toCheck: z.boolean(),
  active: z.boolean(),
});

/** tenders.view. Paper templates (M-MP-90), per nature (null = all). */
export const tenderTemplatesList = defineOp({
  name: 'tender_templates.list',
  input: z.strictObject({ nature: TenderNature.nullable().default(null) }),
  output: z.array(TenderTemplateRow),
});

/** tenders.manage. New template paper (templateId absent) or change. Same label in the nature -> 409 code_taken. */
export const tenderTemplatesSave = defineOp({
  name: 'tender_templates.save',
  input: z.strictObject({
    templateId: Id.optional(),
    fields: z.strictObject({
      nature: TenderNature.optional(),
      envelope: Envelope.optional(),
      label: Label.optional(),
      askedFrom: AskedFrom.optional(),
      docType: DocType.nullable().optional(),
      position: z.number().int().min(0).max(100_000).optional(),
      active: z.boolean().optional(),
    }),
  }),
  output: IdAnswer,
});

// ---- price lines ---------------------------------------------------------------------------------

export const TenderLineRow = z.strictObject({
  id: Id,
  lotId: Id.nullable(),
  lotNo: z.number().int().nullable(),
  position: z.number().int(),
  kind: TenderLineKind,
  priceNo: z.string().nullable(),
  designation: z.string(),
  unit: z.string().nullable(),
  /** Decimal as the database prints it, e.g. "12.500". */
  quantity: z.string().nullable(),
  unitPriceCentimes: z.number().int().nullable(),
  vatRateBp: z.number().int().nullable(),
  htCentimes: z.number().int().nullable(),
  vatCentimes: z.number().int().nullable(),
  ttcCentimes: z.number().int().nullable(),
  itemId: Id.nullable(),
  productId: Id.nullable(),
  /** costs.view only (null otherwise; the Checker never sees it): the LINE's cost (quantity x unit cost). */
  estimatedCostCentimes: z.number().int().nullable(),
  /**
   * costs.view only (BTP-009, 0660): the cost per unit as typed, else (an older line, a price from the estimate)
   * the line's cost / quantity, rounded. Null without a cost or a quantity.
   */
  estimatedUnitCostCentimes: z.number().int().nullable(),
});

export const TenderTotals = z.strictObject({
  /** null on the whole-tender row and for lines without a lot. */
  lotId: Id.nullable(),
  isTotal: z.boolean(),
  htCentimes: z.number().int(),
  vatCentimes: z.number().int(),
  ttcCentimes: z.number().int(),
  priceLines: z.number().int(),
  unpricedLines: z.number().int(),
  /** costs.view only: sum of the line costs and the margin on the lines that carry one. */
  costCentimes: z.number().int().nullable(),
  marginBp: z.number().int().nullable(),
  /** VAT per rate on the HT of that rate (on the total row: the lots' figures added per rate). */
  vatByRate: z.array(z.strictObject({ rateBp: z.number().int(), htCentimes: z.number().int(), vatCentimes: z.number().int() })),
});

/**
 * tenders.view. The bordereau in order (lot, then position), with the amounts per lot and for the tender
 * (Verdict MP1 F1): HT = sum of the line HT; VAT = per lot and per rate on that HT (the lines' own VAT is
 * never summed); TTC = HT + VAT; tender = sum of the lots.
 */
export const tenderLinesList = defineOp({
  name: 'tender_lines.list',
  input: z.strictObject({ tenderId: Id }),
  output: z.strictObject({ lines: z.array(TenderLineRow), totals: z.array(TenderTotals), canSeeCosts: z.boolean() }),
});

const TenderLineFields = z.strictObject({
  lotId: Id.nullable().optional(),
  kind: TenderLineKind.optional(),
  priceNo: ShortText(30).nullable().optional(),
  designation: ShortText(2000).optional(),
  unit: ShortText(30).nullable().optional(),
  quantity: z.number().finite().positive().max(99_999_999_999).nullable().optional(),
  unitPriceCentimes: Money.nullable().optional(),
  /** Active in the company's VAT list (400 invalid_rate). */
  vatRateBp: z.number().int().min(0).max(10_000).nullable().optional(),
  itemId: Id.nullable().optional(),
  productId: Id.nullable().optional(),
  /** costs.view (403 otherwise, nothing saved). */
  estimatedCostCentimes: Money.nullable().optional(),
});

/**
 * tenders.manage. One line: new at the end (lineId absent; kind defaults to 'prix') or change. Amounts
 * HT / VAT / TTC come from the quote engine (app._line_amounts) once quantity, price and rate are set.
 * Any change but the cost is a new bid revision. Open tender only.
 */
export const tenderLinesSave = defineOp({
  name: 'tender_lines.save',
  input: z.strictObject({
    tenderId: Id,
    lineId: Id.optional(),
    fields: TenderLineFields.extend({
      /**
       * costs.view (403 otherwise). BTP-009 (0660): the cost PER UNIT; the server sets the line's cost to
       * round(quantity x unit cost) and keeps it in step with the quantity. Not with estimatedCostCentimes
       * in the same call (400 invalid_event). Not accepted by tender_lines.import.
       */
      estimatedUnitCostCentimes: Money.nullable().optional(),
    }),
  }),
  output: IdAnswer,
});

/** tenders.manage. Open tender only. */
export const tenderLinesDelete = defineOp({ name: 'tender_lines.delete', input: z.strictObject({ lineId: Id }), output: Ok });

/**
 * tenders.manage. Appends 1..500 lines (pasted / CSV read by the web), all or nothing; a line without
 * lotId takes the call's lotId. designation is required on each.
 */
export const tenderLinesImport = defineOp({
  name: 'tender_lines.import',
  input: z.strictObject({
    tenderId: Id,
    lotId: Id.nullable().default(null),
    lines: z.array(TenderLineFields.extend({ designation: ShortText(2000) })).min(1).max(500),
  }),
  output: z.strictObject({ added: z.number().int() }),
});

/**
 * Owner only (tenders.manage + costs.view, and the owner). Prices a line of a product from the company's cost
 * history and a margin (0..9999 bp) with the formula of quotes from the estimate (HT unit price); the
 * line keeps the estimate as its cost. Needs product, quantity and rate on the line (400 invalid_event); no history ->
 * 400 no_estimate. Answers the unit price.
 */
export const tenderLinesPriceFromEstimate = defineOp({
  name: 'tender_lines.price_from_estimate',
  input: z.strictObject({ lineId: Id, marginBp: z.number().int().min(0).max(9999) }),
  output: z.strictObject({ unitPriceCentimes: z.number().int() }),
});

// ---- guarantees ----------------------------------------------------------------------------------

export const GuaranteeRow = z.strictObject({
  id: Id,
  tenderId: Id.nullable(),
  /** The tender's reference; a contract's guarantee (BTP-014): the contract's tender. */
  tenderReference: z.string().nullable(),
  /** The tender's buyer; a contract's guarantee: the contract's tender buyer, else its customer. */
  buyerName: z.string().nullable(),
  /** A contract's guarantee (0130: définitive, retenue, ...); null for a tender's provisoire. */
  contractId: Id.nullable(),
  /** Null without contracts.view. */
  contractNumber: z.string().nullable(),
  lotId: Id.nullable(),
  lotNo: z.number().int().nullable(),
  kind: GuaranteeKind,
  form: GuaranteeForm,
  bank: z.string().nullable(),
  reference: z.string().nullable(),
  amountCentimes: z.number().int(),
  /** What the rule asks (the lot's caution, else the tender's); null = none asked. */
  ruleCentimes: z.number().int().nullable(),
  amountReason: z.string().nullable(),
  issuedOn: IsoDate.nullable(),
  expectedReleaseOn: IsoDate.nullable(),
  releaseAskedOn: IsoDate.nullable(),
  releasedOn: IsoDate.nullable(),
  calledOn: IsoDate.nullable(),
  status: GuaranteeStatus,
  createdAt: Timestamp,
});

/**
 * tenders.view. Cautions (M-MP-40). Filters OR-ed: 'to_set_up' (a_constituer), 'active', 'to_release'
 * (a_liberer, mainlevee_demandee), 'released', 'called'. Groups: status, bank, kind. Search: tender
 * reference or bank. totals.ttcCentimes = the amount of the filtered set.
 */
export const GuaranteesQuery = listQuery({
  filters: ['to_set_up', 'active', 'to_release', 'released', 'called'],
  groupBys: ['status', 'bank', 'kind'],
  searchFields: ['tender', 'bank'],
  sortFields: ['created', 'amount', 'release'],
  defaultSort: { field: 'created', dir: 'desc' },
}).extend({ tenderId: Id.nullable().default(null), /** BTP-014: the guarantees of one contract. */ contractId: Id.nullable().default(null), ...GroupKey });
export const guaranteesList = defineOp({ name: 'guarantees.list', input: GuaranteesQuery, output: listPage(GuaranteeRow) });

/** tenders.view. One guarantee; null for an unknown id or another company's. */
export const guaranteesGet = defineOp({
  name: 'guarantees.get',
  input: z.strictObject({ guaranteeId: Id }),
  output: GuaranteeRow.extend({
    documentId: Id.nullable(),
    callNote: z.string().nullable(),
    rev: z.number().int(),
    checkState: CheckState,
    /** "Vérification à refaire" (0103), as tenders.get. */
    checkRedo: z.boolean(),
    canManage: z.boolean(),
  }).nullable(),
});

/**
 * tenders.manage. A provisoire: new (guaranteeId absent: tenderId required, lotId optional) or change
 * while a_constituer / active. status 'active' needs issuedOn, and bank + reference for a bank
 * guarantee (400 invalid_event). The amount must equal the caution asked (lot, else tender) or carry an
 * amountReason (400 invalid_amount). A second live provisoire on the same tender / lot -> 409
 * duplicate_document (the prepared one is to be filled in). Lost / cancelled tender -> 409 already_decided.
 * Same clientEventId + same content -> the first id (nothing re-run); other content -> 400 invalid_event (0114).
 */
export const guaranteesSave = defineOp({
  name: 'guarantees.save',
  input: z.strictObject({
    clientEventId: Id,
    guaranteeId: Id.optional(),
    tenderId: Id.optional(),
    lotId: Id.nullable().optional(),
    fields: z.strictObject({
      form: GuaranteeForm.optional(),
      bank: ShortText(120).nullable().optional(),
      reference: ShortText(120).nullable().optional(),
      amountCentimes: z.number().int().min(1).max(100_000_000_000_000).optional(),
      amountReason: Reason.nullable().optional(),
      issuedOn: IsoDate.nullable().optional(),
      expectedReleaseOn: IsoDate.nullable().optional(),
      documentId: Id.nullable().optional(),
      status: z.enum(['a_constituer', 'active']).optional(),
    }),
  }),
  output: IdAnswer,
});

const GuaranteeDate = { guaranteeId: Id, on: IsoDate.nullable().default(null) };
/** tenders.manage. active / a_liberer -> mainlevee_demandee (on: null = today; never in the future). */
export const guaranteesRequestRelease = defineOp({ name: 'guarantees.request_release', input: z.strictObject(GuaranteeDate), output: Ok });
/** tenders.manage. active / a_liberer / mainlevee_demandee -> liberee. */
export const guaranteesMarkReleased = defineOp({ name: 'guarantees.mark_released', input: z.strictObject(GuaranteeDate), output: Ok, stepUp: true });
/** tenders.manage. active / a_liberer / mainlevee_demandee -> saisie (called by the buyer). */
export const guaranteesMarkCalled = defineOp({
  name: 'guarantees.mark_called',
  input: z.strictObject({ ...GuaranteeDate, note: z.string().trim().max(500).nullable().default(null) }),
  output: Ok,
  stepUp: true,
});
/** tenders.manage. The Checker compares amount, bank and reference with the bank's paper (not while a_constituer). */
export const guaranteesRequestCheck = defineOp({
  name: 'guarantees.request_check',
  input: z.strictObject({ guaranteeId: Id }),
  output: z.strictObject({ checkId: Id }),
});

// ---- company qualifications (C-11) and the vault -------------------------------------------------

export const CompanyQualificationRow = z.strictObject({
  id: Id,
  sectorCode: z.string(),
  sectorLabel: z.string().nullable(),
  qualificationCode: z.string().nullable(),
  qualificationLabel: z.string().nullable(),
  class: z.string().nullable(),
  certificateNo: z.string().nullable(),
  issuedOn: IsoDate.nullable(),
  expiresOn: IsoDate.nullable(),
  /** Casablanca today past expiresOn. */
  expired: z.boolean(),
  driveDocumentId: Id.nullable(),
  /** The row's revision (0103): checks.decide expectedRev compares against it. */
  rev: z.number().int(),
  checkState: CheckState,
});

/** tenders.view. What the certificate prints, shown beside the notice's text (never "you qualify"). */
export const companyQualificationsList = defineOp({
  name: 'company_qualifications.list',
  input: z.strictObject({}),
  output: z.array(CompanyQualificationRow),
});

/** tenders.manage. New row (qualificationId absent) or change (a new revision for the Checker). */
export const companyQualificationsSave = defineOp({
  name: 'company_qualifications.save',
  input: z.strictObject({
    qualificationId: Id.optional(),
    fields: z.strictObject({
      sectorCode: ShortText(20).optional(),
      sectorLabel: ShortText(200).nullable().optional(),
      qualificationCode: ShortText(20).nullable().optional(),
      qualificationLabel: ShortText(300).nullable().optional(),
      class: ShortText(20).nullable().optional(),
      certificateNo: ShortText(60).nullable().optional(),
      issuedOn: IsoDate.nullable().optional(),
      expiresOn: IsoDate.nullable().optional(),
      driveDocumentId: Id.nullable().optional(),
    }),
  }),
  output: IdAnswer,
});

/** tenders.manage. */
export const companyQualificationsDelete = defineOp({
  name: 'company_qualifications.delete',
  input: z.strictObject({ qualificationId: Id }),
  output: Ok,
});

/** tenders.manage. The Checker compares the row with the certificate. */
export const companyQualificationsRequestCheck = defineOp({
  name: 'company_qualifications.request_check',
  input: z.strictObject({ qualificationId: Id }),
  output: z.strictObject({ checkId: Id }),
});

/**
 * drive.view. The company's papers with a type and an expiry the caller can read (Drive rules), expired
 * or expiring within withinDays (Casablanca days), soonest first.
 */
export const vaultExpiring = defineOp({
  name: 'vault.expiring',
  input: z.strictObject({ withinDays: z.number().int().min(0).max(366).default(60) }),
  output: z.array(
    z.strictObject({
      documentId: Id,
      name: z.string(),
      docType: z.string(),
      folderId: Id,
      expiresOn: IsoDate,
      daysLeft: z.number().int(),
      expired: z.boolean(),
    }),
  ),
});

// ---- W5-4: Tender bid price help (legal band + own comparables + manual public result) ----------

export const BidPriceBand = z.strictObject({
  status: z.enum(['ok', 'no_estimate', 'no_nature']),
  nature: TenderNature.nullable(),
  estimateCentimes: z.number().int().nullable(),
  lowPct: z.number().nullable(),
  highPct: z.number().nullable(),
  lowCentimes: z.number().int().nullable(),
  highCentimes: z.number().int().nullable(),
  validFrom: IsoDate.nullable(),
  sourceText: z.string().nullable(),
});

export const BidPriceComparable = z.strictObject({
  id: Id,
  source: z.enum(['pv', 'history', 'tender', 'public_manual']),
  lotLabel: z.string(),
  reference: z.string().nullable(),
  buyerName: z.string(),
  awardDate: IsoDate,
  estimateCentimes: z.number().int(),
  winningCentimes: z.number().int(),
  winningPctOfEstimate: z.number(),
  deltaPct: z.number(),
  winnerName: z.string().nullable(),
  score: z.number().int(),
});

export const BidPriceComparables = z.strictObject({
  n: z.number().int(),
  confidence: z.enum(['insufficient', 'faible', 'ok']),
  hasRange: z.boolean(),
  messageCode: z.enum(['insufficient_comparables', 'weak_sample', 'ok']),
  clipped: z.boolean(),
  p25Ratio: z.number().nullable(),
  medianRatio: z.number().nullable(),
  p75Ratio: z.number().nullable(),
  p25Pct: z.number().nullable(),
  medianPct: z.number().nullable(),
  p75Pct: z.number().nullable(),
  p25Centimes: z.number().int().nullable(),
  medianCentimes: z.number().int().nullable(),
  p75Centimes: z.number().int().nullable(),
  lots: z.array(BidPriceComparable),
});

/**
 * tenders.view (Marchés plan + company switch). Legal safe band + company's own past comparables
 * (never a shared archive) + own bid + optional cost floor (ONLY with costs.view). Always indicative.
 */
export const tendersBidPriceHelp = defineOp({
  name: 'tenders.bid_price_help',
  input: z.strictObject({
    tenderId: Id.nullable().default(null),
    lotId: Id.nullable().default(null),
    noticeId: Id.nullable().default(null),
    noticeLotNo: z.number().int().min(1).max(999).nullable().default(null),
  }),
  output: z.strictObject({
    enabled: z.boolean(),
    indicative: z.literal(true),
    band: BidPriceBand.nullable(),
    comparables: BidPriceComparables.nullable(),
    ourBidCentimes: z.number().int().nullable(),
    costFloorCentimes: z.number().int().nullable(),
    belowCost: z.boolean(),
    canSeeCosts: z.boolean(),
  }),
});

/** tenders.manage (Marchés plan, no PIN). Records a public award result read on the portal inside caller's company. */
export const tenderHistoryAddPublic = defineOp({
  name: 'tender_history.add_public',
  input: z.strictObject({
    clientEventId: Id,
    decidedOn: IsoDate,
    nature: TenderNature,
    buyerName: z.string().trim().min(1).max(200),
    object: z.string().trim().min(1).max(2000),
    estimateCentimes: z.number().int().min(1).max(100_000_000_000_000),
    winningAmountCentimes: z.number().int().min(1).max(100_000_000_000_000),
    reference: z.string().trim().min(1).max(120).nullable().default(null),
    place: z.string().trim().min(1).max(200).nullable().default(null),
    lotNo: z.number().int().min(1).max(999).nullable().default(null),
    noticeId: Id.nullable().default(null),
    amountsBasis: z.enum(['ht', 'ttc']).default('ttc'),
    note: z.string().trim().min(1).max(500).nullable().default(null),
  }),
  output: IdAnswer,
});

/** Any member. Current state of the company's tender bid price help switch and live effective flag. */
export const companyBidPriceHelpStatus = defineOp({
  name: 'company.bid_price_help_status',
  input: z.strictObject({}),
  output: z.strictObject({
    on: z.boolean(),
    enabled: z.boolean(),
    inPlan: z.boolean(),
    isOwner: z.boolean(),
  }),
});

/** Owner only (no PIN). Enables or disables tender bid price help for the company (Marchés plan required for ON). */
export const companySetBidPriceHelp = defineOp({
  name: 'company.set_bid_price_help',
  input: z.strictObject({ on: z.boolean() }),
  output: z.strictObject({ on: z.boolean() }),
});

export const TENDERS_OPS = [
  tendersList,
  tendersAggregate,
  tendersCalendar,
  tendersGet,
  tendersCreate,
  tendersUpdate,
  tendersSetStage,
  tendersDecideGo,
  tendersRequestCheck,
  tendersMarkSubmitted,
  tendersMarkWon,
  tendersMarkLost,
  tendersCancel,
  tendersSetBuyer,
  publicBuyersSet,
  publicBuyersList,
  tenderLotsSave,
  tenderLotsDelete,
  tenderRequirementsList,
  tenderRequirementsSave,
  tenderRequirementsDelete,
  tenderRequirementsAttach,
  tenderRequirementsApplyTemplate,
  tenderTemplatesList,
  tenderTemplatesSave,
  tenderLinesList,
  tenderLinesSave,
  tenderLinesDelete,
  tenderLinesImport,
  tenderLinesPriceFromEstimate,
  guaranteesList,
  guaranteesGet,
  guaranteesSave,
  guaranteesRequestRelease,
  guaranteesMarkReleased,
  guaranteesMarkCalled,
  guaranteesRequestCheck,
  companyQualificationsList,
  companyQualificationsSave,
  companyQualificationsDelete,
  companyQualificationsRequestCheck,
  vaultExpiring,
  tendersBidPriceHelp,
  tenderHistoryAddPublic,
  companyBidPriceHelpStatus,
  companySetBidPriceHelp,
] as const;
