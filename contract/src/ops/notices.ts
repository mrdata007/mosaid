// Public tender notices imported from the official portal (plan 2026-11-18-plan-new-apps.md §6.10,
// slices MI1 + MI2; database 0135). The notices are ONE shared list for every company (no company
// column): the importer (`npm run import-notices`, its own database login, not the API) writes them;
// nobody writes them through the API. A company "follows" a notice: tenders.create_from_notice copies
// its fields into the company's own tender (stage repere), which the company may then correct; the
// notice row itself is never edited by a company.
//
// Rights (checked in the database): tenders.view reads the notices, tenders.manage follows one. None is
// a shop op. A read-only company (trial ended) reads, cannot follow (the API's read-only transaction).
//
// Times: *Local fields are Casablanca wall-clock 'YYYY-MM-DDTHH:MM', printed by the server; daysLeft and
// the chip colour are computed by the server (Casablanca days, same rule as tenders).
//
// Imported text is plain text: the web shows it as text, never as HTML. A field the importer could not
// read strictly is null and listed in missingFields ("à vérifier sur le portail").
//
// Errors of tenders.create_from_notice: 404 not_found (unknown notice), 409 notice_unreadable (the
// notice has no reference / object / buyer: use "Nouvel appel d'offres" with the link), 409
// deadline_passed (the notice is closed), 400 invalid_event (no nature on the notice and none given).
import { z } from 'zod';
import { defineOp } from '../op.js';
import { Id, listPage, listQuery, Timestamp } from './common.js';
import { DeadlineChip, PortalUrl, TenderNature, TenderProcedure } from './tenders.js';

export const NoticeParseStatus = z.enum(['ok', 'partiel', 'illisible']);
/** The fields of a notice the importer tries to read (missingFields lists the ones it could not). */
export const NoticeField = z.enum([
  'procedure',
  'nature',
  'reference',
  'object',
  'buyer',
  'place',
  'deadline',
  'estimate',
  'caution',
  'qualification',
  'site_visit',
  'opening',
]);
/** Why the last run stopped early (null = it ran to the end). */
export const NoticeStopReason = z.enum([
  'robots_unreadable',
  'robots_disallowed',
  'blocked',
  'off_host_redirect',
  'portal_changed',
  'budget_reached',
  'window_ended',
  'halted',
  'error',
]);

export const NoticeRow = z.strictObject({
  id: Id,
  procedure: TenderProcedure.nullable(),
  nature: TenderNature.nullable(),
  reference: z.string().nullable(),
  object: z.string().nullable(),
  /** The buyer as the portal writes it ("MENESFC / DPK - DIRECTION PROVINCIALE …"). */
  buyerName: z.string().nullable(),
  /** 0506: the readable buyer, the part after the portal's code block ("DIRECTION PROVINCIALE …"); = buyerName otherwise. */
  buyerDisplayName: z.string().nullable(),
  place: z.string().nullable(),
  estimateCentimes: z.number().int().nullable(),
  cautionCentimes: z.number().int().nullable(),
  qualificationText: z.string().nullable(),
  submissionDeadline: Timestamp.nullable(),
  submissionDeadlineLocal: z.string().nullable(),
  daysLeft: z.number().int().nullable(),
  deadlineChip: DeadlineChip.nullable(),
  siteVisitLocal: z.string().nullable(),
  openingLocal: z.string().nullable(),
  /** The official page (www.marchespublics.gov.ma). "Ouvrir sur le portail". */
  portalUrl: z.string(),
  /** When the importer read the page ("lu le …"). */
  readAt: Timestamp,
  readAtLocal: z.string(),
  /** Ali 2026-11-27: a followed notice is read again on the portal at J-7 and J-2 ("relu le …"); null = never. */
  rereadAtLocal: z.string().nullable(),
  parseStatus: NoticeParseStatus,
  missingFields: z.array(NoticeField),
  /** The caller's company's tender following this notice, if any. */
  followedTenderId: Id.nullable(),
});

const NoticeListQuery = listQuery({
  filters: [
    // procedure: OR-ed together
    'aoo',
    'aor',
    'concours',
    'consultation',
    'bon_de_commande',
    'autre',
    // nature: OR-ed together
    'travaux',
    'fournitures',
    'services',
    // AND-ed
    'due_week',
    'due_month',
    'with_caution',
    'followed',
    'not_followed',
    // closed notices (deadline passed) are hidden unless this is set
    'show_closed',
  ],
  groupBys: ['procedure', 'nature', 'buyer', 'place'],
  searchFields: ['words', 'reference', 'buyer', 'place', 'qualification'],
  sortFields: ['deadline', 'read', 'estimate', 'caution'],
  defaultSort: { field: 'deadline', dir: 'asc' },
});

/**
 * tenders.view. Filters: procedures OR-ed, natures OR-ed, the rest AND-ed; closed notices hidden
 * unless 'show_closed'. Search 'words' = the object; the others their field (contains, any case).
 * Estimate range and caution ceiling in centimes (a notice without the figure is left out when set).
 * Sort 'deadline' puts notices without a deadline last.
 */
export const tenderNoticesList = defineOp({
  name: 'tender_notices.list',
  input: NoticeListQuery.extend({
    estimateMinCentimes: z.number().int().min(0).max(100_000_000_000_000).nullable().default(null),
    estimateMaxCentimes: z.number().int().min(0).max(100_000_000_000_000).nullable().default(null),
    cautionMaxCentimes: z.number().int().min(0).max(100_000_000_000_000).nullable().default(null),
    groupKey: z.strictObject({ value: z.string().max(200).nullable() }).nullable().default(null),
  }),
  output: listPage(NoticeRow),
});

/**
 * One notice with the details of its page (0212): only on tender_notices.get (the sheet), not in the
 * list. Plain text as imported; null = not on the page / not read (no "à vérifier" mark: these are
 * extras). Never a contact person: the importer does not read one and the database refuses a text that
 * still holds an e-mail or a phone number.
 */
export const NoticeDetail = NoticeRow.extend({
  /** "Date de mise en ligne", Casablanca wall-clock. */
  publishedLocal: z.string().nullable(),
  noticeType: z.string().nullable(),
  /** "Domaines d'activité", one per line in the page, joined with " ; ". */
  activityDomains: z.string().nullable(),
  agrements: z.string().nullable(),
  /** "Réunion". */
  meeting: z.string().nullable(),
  /** "Variante": true = allowed, false = not, null = not said. */
  variant: z.boolean().nullable(),
  plansPriceCentimes: z.number().int().nullable(),
  withdrawalAddress: z.string().nullable(),
  submissionAddress: z.string().nullable(),
  openingPlace: z.string().nullable(),
  /** 0213: the estimate / caution is the sum of the lots (the notice gave none of its own). */
  estimateFromLots: z.boolean(),
  cautionFromLots: z.boolean(),
  /** 0213: the lots of a multi-lot notice, by number (empty: no lots, or the lot page not read). */
  lots: z.array(
    z.strictObject({
      lotNo: z.number().int(),
      object: z.string().nullable(),
      nature: TenderNature.nullable(),
      estimateCentimes: z.number().int().nullable(),
      cautionCentimes: z.number().int().nullable(),
      qualificationText: z.string().nullable(),
      agrements: z.string().nullable(),
    }),
  ),
});

/** tenders.view. One notice with its details (404 not_found when unknown). */
export const tenderNoticesGet = defineOp({
  name: 'tender_notices.get',
  input: z.strictObject({ noticeId: Id }),
  output: NoticeDetail,
});

/**
 * tenders.view. A pasted portal link that matches a notice already read ("Nouvel appel d'offres" fills
 * the form from it). Matched on the link's refConsultation + orgAcronyme; null when none.
 */
export const tenderNoticesMatchLink = defineOp({
  name: 'tender_notices.match_link',
  input: z.strictObject({ portalUrl: PortalUrl }),
  output: z.strictObject({ noticeId: Id.nullable() }),
});

/**
 * tenders.view. The "Mis à jour le …" line: the end of the last run that ran to the end, the last
 * run, and whether the import is stopped (the last run stopped early, or three nights in a row
 * refused = halted until a person looks).
 */
export const tenderNoticesStatus = defineOp({
  name: 'tender_notices.status',
  input: z.strictObject({}),
  output: z.strictObject({
    lastGoodRunLocal: z.string().nullable(),
    lastRunLocal: z.string().nullable(),
    stopped: z.boolean(),
    stoppedReason: NoticeStopReason.nullable(),
    halted: z.boolean(),
  }),
});

/**
 * tenders.manage. "Suivre cet appel d'offres": the company's own tender at stage repere, filled from the
 * notice (reference, buyer, object, procedure, official link, estimate, caution, qualification, place,
 * deadline, site visit, opening), with the nature's paper template and the caution provisoire
 * prepared. Safe to repeat: the company already follows the notice, or already has a tender with the
 * same portal reference (refConsultation + orgAcronyme, e.g. entered from the pasted link) -> that
 * tender's id with created = false (the existing tender is linked to the notice, nothing copied).
 * nature: required when the notice has none.
 */
export const tendersCreateFromNotice = defineOp({
  name: 'tenders.create_from_notice',
  input: z.strictObject({ clientEventId: Id, noticeId: Id, nature: TenderNature.nullable().default(null) }),
  output: z.strictObject({ id: Id, created: z.boolean() }),
});

export const NOTICES_OPS = [tenderNoticesList, tenderNoticesGet, tenderNoticesMatchLink, tenderNoticesStatus, tendersCreateFromNotice] as const;
