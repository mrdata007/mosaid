// CRM (plan 2026-11-18-plan-new-apps.md §5; database 0145). A pipeline of opportunities by stage (one
// team, no leads step), won / lost with a reason, tags, the link to a draft quote. The prospect is plain
// text (contact name, company name, phone, e-mail, city): a prospect is not a customer. "Nouveau devis"
// needs a real customer (customers.create, with its Checker check, then opportunities.update).
//
// Rights (all checked in the database): crm.view opens the app and shows one's OWN cards (salesperson
// or author); crm.view_all shows every card of the company; crm.manage writes cards, stages, tags and
// tags (on the cards the caller sees); crm.configure writes the company-wide stages and lost reasons;
// opportunities.create_quote needs sales.manage too;
// linking a customer needs partners.view. A card the caller may not see answers 404 not_found.
// Errors: a lost card dragged -> 409 invalid_transition (reopen first); won / lost twice -> 409
// already_decided; reopen an open card -> 409 invalid_transition; "Nouveau devis" without a customer ->
// 409 customer_required, on a lost card -> 409 invalid_transition; same tag / reason name -> 409
// code_taken. None is shop, none is step-up (no money moves, no stock).
import { z } from 'zod';
import { defineOp } from '../op.js';
import { GroupKey, Id, IdAnswer, listPage, listQuery, Ok, Timestamp } from './common.js';
import { IsoDate } from './sales.js';

export const OpportunityState = z.enum(['open', 'won', 'lost']);
/** Où le prospect a été trouvé (Mosaid's short list: walk-in, phone, WhatsApp, referral, tender, other). */
export const OpportunitySource = z.enum(['walk_in', 'phone', 'whatsapp', 'referral', 'tender', 'other']);
/** The worst planned activity on the card (any person); none = no planned activity. */
export const CrmActivityState = z.enum(['overdue', 'today', 'planned', 'none']);

const Money = z.number().int().min(0).max(100_000_000_000_000);
const Color = z.number().int().min(0).max(11);
const OppName = z.string().trim().min(1).max(200);
const Email = z.union([z.literal(''), z.string().trim().max(160).regex(/^[^@\s]+@[^@\s]+$/)]);

// ---- cards ----------------------------------------------------------------------------------------

export const NextActivity = z.strictObject({ summary: z.string().nullable(), dueDate: IsoDate, typeName: z.string() });

export const OpportunityRow = z.strictObject({
  id: Id,
  name: z.string(),
  customerId: Id.nullable(),
  /** Null without partners.view (the id stays). */
  customerName: z.string().nullable(),
  contactName: z.string(),
  partnerName: z.string(),
  phone: z.string(),
  email: z.string(),
  city: z.string(),
  expectedRevenueCentimes: z.number().int(),
  /** Basis points: 10000 = 100 %. */
  probabilityBp: z.number().int(),
  stageId: Id,
  stageName: z.string(),
  salespersonUserId: Id.nullable(),
  salespersonName: z.string().nullable(),
  /** Stars 0..3. */
  priority: z.number().int(),
  expectedClose: IsoDate.nullable(),
  source: OpportunitySource.nullable(),
  state: OpportunityState,
  lostReasonId: Id.nullable(),
  lostReasonName: z.string().nullable(),
  archived: z.boolean(),
  position: z.number().int(),
  tagIds: z.array(Id),
  activityState: CrmActivityState,
  nextActivity: NextActivity.nullable(),
  /** The caller has a planned activity on the card ("Mes activités"). */
  myActivity: z.boolean(),
  createdAt: Timestamp,
});

const FILTERS = ['open', 'won', 'lost', 'archived', 'mine', 'unassigned', 'my_activities', 'overdue'] as const;
const SEARCH_FIELDS = ['name', 'contact', 'customer'] as const;

/**
 * crm.view (own cards; every card with crm.view_all). Filters: 'open' / 'won' / 'lost' OR-ed (none of
 * them = open and won: lost cards hidden, as the reference); 'archived' = archived cards only (else
 * hidden); 'mine' (I am the salesperson), 'unassigned', 'my_activities' (I have a planned activity),
 * 'overdue' (a planned activity is late) AND-ed. Search: name | contact (contact name, company name,
 * e-mail, phone) | customer name. Groups: stage (board order), salesperson, state, close_month
 * ("YYYY-MM", Prévision), source, customer, lost_reason, priority. tagId / stageId narrow the list.
 * Group and totals sums: htCentimes = expected revenue (ttcCentimes null).
 */
export const OpportunitiesQuery = listQuery({
  filters: FILTERS,
  groupBys: ['stage', 'salesperson', 'state', 'close_month', 'source', 'customer', 'lost_reason', 'priority'],
  searchFields: SEARCH_FIELDS,
  sortFields: ['position', 'created', 'expected_revenue', 'expected_close', 'next_activity', 'priority', 'name'],
  defaultSort: { field: 'position', dir: 'asc' },
}).extend({ tagId: Id.nullable().default(null), stageId: Id.nullable().default(null), ...GroupKey });
export const opportunitiesList = defineOp({ name: 'opportunities.list', input: OpportunitiesQuery, output: listPage(OpportunityRow) });

/**
 * crm.view. Column headers of the board (CR-01) under the same filters / search / tag as the list
 * (sums equal the list's): per stage the count, the expected revenue and the activity bar (cards per
 * worst activity state). Every stage of the company is listed (zeros included), in board order.
 */
export const opportunitiesAggregate = defineOp({
  name: 'opportunities.aggregate',
  input: z.strictObject({
    filters: z.array(z.enum(FILTERS)).max(FILTERS.length).default([]),
    search: z.strictObject({ field: z.enum(SEARCH_FIELDS), text: z.string().trim().min(1).max(100) }).nullable().default(null),
    tagId: Id.nullable().default(null),
  }),
  output: z.strictObject({
    byStage: z.array(
      z.strictObject({
        stageId: Id,
        count: z.number().int(),
        expectedRevenueCentimes: z.number().int(),
        overdue: z.number().int(),
        today: z.number().int(),
        planned: z.number().int(),
        none: z.number().int(),
      }),
    ),
    total: z.strictObject({ count: z.number().int(), expectedRevenueCentimes: z.number().int() }),
  }),
});

export const OpportunityQuote = z.strictObject({
  id: Id,
  displayNumber: z.string().nullable(),
  status: z.string(),
  ttcCentimes: z.number().int(),
  /** The quote became a sales order (the form shows the "Gagné ?" hint; nothing flips by itself). */
  ordered: z.boolean(),
  createdAt: Timestamp,
});

/**
 * crm.view + the row rule. One card; null for an unknown id, another company's or a card the caller
 * may not see. quotes: the linked quotes, newest first (null without sales.view). can*: what the
 * caller's role allows (the web hides buttons; the database decides).
 */
export const opportunitiesGet = defineOp({
  name: 'opportunities.get',
  input: z.strictObject({ opportunityId: Id }),
  output: OpportunityRow.extend({
    description: z.string(),
    lostNote: z.string(),
    wonAt: Timestamp.nullable(),
    lostAt: Timestamp.nullable(),
    createdByName: z.string().nullable(),
    quotes: z.array(OpportunityQuote).nullable(),
    canManage: z.boolean(),
    canCreateQuote: z.boolean(),
    canLinkCustomer: z.boolean(),
  }).nullable(),
});

/** One personal reminder, always assigned to the authenticated user. */
export const opportunitiesRemind = defineOp({
  name: 'opportunities.remind',
  input: z.strictObject({ clientEventId: Id, opportunityId: Id, activityTypeId: Id, dueDate: IsoDate }),
  output: IdAnswer,
});

const OpportunityFields = {
  customerId: Id.nullable().optional(),
  contactName: z.string().trim().max(120).optional(),
  partnerName: z.string().trim().max(160).optional(),
  phone: z.string().trim().max(40).optional(),
  email: Email.optional(),
  city: z.string().trim().max(80).optional(),
  expectedRevenueCentimes: Money.optional(),
  probabilityBp: z.number().int().min(0).max(10_000).optional(),
  salespersonUserId: Id.nullable().optional(),
  priority: z.number().int().min(0).max(3).optional(),
  expectedClose: IsoDate.nullable().optional(),
  source: OpportunitySource.nullable().optional(),
  description: z.string().max(20_000).optional(),
  tagIds: z.array(Id).max(50).optional(),
};

/**
 * crm.manage. A new open card at the end of its stage (the first stage when stageId is absent; a won
 * stage -> born won). The salesperson is the caller unless given. Same clientEventId + same content ->
 * the same id.
 */
export const opportunitiesCreate = defineOp({
  name: 'opportunities.create',
  input: z.strictObject({ clientEventId: Id, name: OppName, stageId: Id.nullable().default(null), ...OpportunityFields }),
  output: IdAnswer,
});

/** crm.manage + row rule. A key absent = unchanged; tagIds replaces the set. Any state. */
export const opportunitiesUpdate = defineOp({
  name: 'opportunities.update',
  input: z.strictObject({ opportunityId: Id, fields: z.strictObject({ name: OppName.optional(), ...OpportunityFields }) }),
  output: Ok,
});

/**
 * crm.manage + row rule. The drag: to stageId right after afterId (null = first). Positions are the
 * server's. Into a won stage -> won; a won card out of it -> open. A lost card -> 409 invalid_transition.
 */
export const opportunitiesSetStage = defineOp({
  name: 'opportunities.set_stage',
  input: z.strictObject({ opportunityId: Id, stageId: Id, afterId: Id.nullable().default(null) }),
  output: Ok,
});

/** crm.manage + row rule. "Gagné": open -> won, moved to the first won stage; probability 100 %. */
export const opportunitiesMarkWon = defineOp({ name: 'opportunities.mark_won', input: z.strictObject({ opportunityId: Id }), output: Ok });

/** crm.manage + row rule. "Perdu": open -> lost with an active reason of the company and a note; probability 0. */
export const opportunitiesMarkLost = defineOp({
  name: 'opportunities.mark_lost',
  input: z.strictObject({ opportunityId: Id, lostReasonId: Id, note: z.string().trim().max(2000).default('') }),
  output: Ok,
});

/** crm.manage + row rule. "Restaurer": won / lost -> open (reason and note cleared; out of a won stage). */
export const opportunitiesReopen = defineOp({ name: 'opportunities.reopen', input: z.strictObject({ opportunityId: Id }), output: Ok });

/** crm.manage + row rule. Archive / restore. */
export const opportunitiesArchive = defineOp({
  name: 'opportunities.archive',
  input: z.strictObject({ opportunityId: Id, archived: z.boolean() }),
  output: Ok,
});

/**
 * crm.manage AND sales.manage + row rule. "Nouveau devis": a draft quote (no lines yet) for the card's
 * customer, linked to the card for good. Answers the quote id (the web opens the quote form in Ventes).
 * Same clientEventId + same card -> the same quote.
 */
export const opportunitiesCreateQuote = defineOp({
  name: 'opportunities.create_quote',
  input: z.strictObject({ clientEventId: Id, opportunityId: Id }),
  output: IdAnswer,
});

// ---- stages, lost reasons, tags -------------------------------------------------------------------

export const CrmStage = z.strictObject({
  id: Id,
  name: z.string(),
  position: z.number().int(),
  folded: z.boolean(),
  /** A card dropped here is won; a won card dragged out is open again. */
  isWon: z.boolean(),
});
/** crm.view. The company's stages in board order. */
export const crmStagesList = defineOp({ name: 'crm_stages.list', input: z.strictObject({}), output: z.array(CrmStage) });
/** crm.configure. New stage at the end (id null; at most 30) or rename / fold / won flag. */
export const crmStagesSave = defineOp({
  name: 'crm_stages.save',
  input: z.strictObject({
    id: Id.nullable().default(null),
    name: z.string().trim().min(1).max(60),
    folded: z.boolean().default(false),
    isWon: z.boolean().default(false),
  }),
  output: IdAnswer,
});
/** crm.configure. Every stage exactly once, in the new order (else 400 invalid_event). */
export const crmStagesReorder = defineOp({
  name: 'crm_stages.reorder',
  input: z.strictObject({ stageIds: z.array(Id).min(1).max(30) }),
  output: Ok,
});

export const CrmLostReason = z.strictObject({ id: Id, name: z.string(), active: z.boolean(), useCount: z.number().int() });
/** crm.view. The company's lost reasons by name (inactive ones too; the Perdu dialog offers the active ones). */
export const crmLostReasonsList = defineOp({ name: 'crm_lost_reasons.list', input: z.strictObject({}), output: z.array(CrmLostReason) });
/** crm.configure. New (id null) or rename / (de)activate; same name (any case) -> 409 code_taken. */
export const crmLostReasonsSave = defineOp({
  name: 'crm_lost_reasons.save',
  input: z.strictObject({ id: Id.nullable().default(null), name: z.string().trim().min(1).max(120), active: z.boolean().default(true) }),
  output: IdAnswer,
});

export const CrmTag = z.strictObject({ id: Id, name: z.string(), color: z.number().int() });
/** crm.view. The company's CRM tags by name. */
export const crmTagsList = defineOp({ name: 'crm_tags.list', input: z.strictObject({}), output: z.array(CrmTag) });
/** crm.manage. New (id null) or rename / recolour; same name (any case) -> 409 code_taken. */
export const crmTagsSave = defineOp({
  name: 'crm_tags.save',
  input: z.strictObject({ id: Id.nullable().default(null), name: z.string().trim().min(1).max(60), color: Color.default(0) }),
  output: IdAnswer,
});

export const CRM_OPS = [
  opportunitiesList,
  opportunitiesAggregate,
  opportunitiesGet,
  opportunitiesRemind,
  opportunitiesCreate,
  opportunitiesUpdate,
  opportunitiesSetStage,
  opportunitiesMarkWon,
  opportunitiesMarkLost,
  opportunitiesReopen,
  opportunitiesArchive,
  opportunitiesCreateQuote,
  crmStagesList,
  crmStagesSave,
  crmStagesReorder,
  crmLostReasonsList,
  crmLostReasonsSave,
  crmTagsList,
  crmTagsSave,
] as const;
