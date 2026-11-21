// Marchés AI (0140 / 0141, plan 2026-11-18-plan-new-apps.md §6 slice MP5, plan-sector-ai.md phase 1b).
// The AI only proposes: a reading of the tender file or a go / no-go advice is stored as a proposal;
// a person ticks / corrects and applies it (ai_proposals.accept_reading), or rejects it. The calls to
// the model are made by two API routes (POST /v1/ai/tender-read, /v1/ai/tender-go), never by an op.
// The payload shapes below are the ONLY shapes the API stores after validating the model's answer
// (a field that does not fit is dropped, never guessed).
import { z } from 'zod';
import { defineOp } from '../op.js';
import { Id, IdAnswer, Ok } from './common.js';

/** Casablanca wall-clock 'YYYY-MM-DDTHH:MM' (the database converts, never the web). */
export const AiLocalDateTime = z.string().regex(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/);
const Centimes = z.number().int().min(0).max(100_000_000_000_000);
const Text = (max: number) => z.string().trim().min(1).max(max);

/** Tender header fields an AI reading may propose (names = app.tender_update fields). */
export const AiTenderHeader = z.strictObject({
  reference: Text(100).optional(),
  buyer_name: Text(200).optional(),
  object: Text(2000).optional(),
  estimate_centimes: Centimes.optional(),
  caution_centimes: Centimes.optional(),
  submission_deadline: AiLocalDateTime.optional(),
  opening_at: AiLocalDateTime.optional(),
  site_visit_at: AiLocalDateTime.optional(),
  offer_validity_days: z.number().int().min(1).max(3650).optional(),
  place: Text(200).optional(),
  qualification_text: Text(1000).optional(),
});
export type AiTenderHeader = z.infer<typeof AiTenderHeader>;
export const AI_HEADER_FIELDS = Object.keys(AiTenderHeader.shape) as (keyof AiTenderHeader)[];

export const AiTenderLot = z.strictObject({
  lot_no: z.number().int().min(1).max(999),
  object: Text(1000),
  estimate_centimes: Centimes.optional(),
  caution_centimes: Centimes.optional(),
});
export const AiTenderPaper = z.strictObject({
  envelope: z.enum(['administratif', 'technique', 'additif', 'offre_technique', 'offre_financiere']),
  label: Text(300),
  asked_from: z.enum(['tous', 'attributaire']),
});
/** A price line: what the BPU says (number, designation, unit, quantity). Never a price or a cost. */
export const AiTenderLine = z.strictObject({
  lot_no: z.number().int().min(1).max(999).nullable(),
  kind: z.enum(['section', 'prix']),
  price_no: Text(30).optional(),
  designation: Text(2000),
  unit: Text(30).optional(),
  quantity: z.number().positive().max(99_999_999_999).optional(),
});

/** Contract terms read from the CPS, as printed (text only: the contract form types them, the Checker ticks). */
export const AI_TERM_KEYS = [
  'execution_days',
  'caution_definitive_pct',
  'retenue_pct',
  'retenue_cap_pct',
  'penalty_per_mille',
  'penalty_cap_pct',
  'guarantee_months',
  'payment_days',
  'price_revision',
  'advance',
] as const;
export const AiTenderTerms = z.partialRecord(z.enum(AI_TERM_KEYS), Text(300));

/** The stored reading (task tender_read). `printed` = the header values as printed on the file, for the side-by-side check. */
export const AiTenderReading = z.strictObject({
  header: AiTenderHeader,
  printed: z.partialRecord(z.enum(AI_HEADER_FIELDS as [string, ...string[]]), Text(2000)),
  lots: z.array(AiTenderLot).max(50),
  papers: z.array(AiTenderPaper).max(100),
  lines: z.array(AiTenderLine).max(500),
  terms: AiTenderTerms,
  risks: z.array(z.strictObject({ text: Text(300) })).max(10),
  /** Arithmetic checks computed in code (never by the model): e.g. ttc = HT + TVA of the BPU totals. */
  checks: z.array(z.strictObject({ id: z.string(), result: z.enum(['pass', 'fail', 'missing']) })).max(10),
  /** Fields the model gave but that could not be read strictly (dropped). */
  dropped: z.array(z.string().max(60)).max(100),
});
export type AiTenderReading = z.infer<typeof AiTenderReading>;

/** The stored advice (task tender_go). A person decides with tenders.decide_go. */
export const AiGoAdvice = z.strictObject({
  recommendation: z.enum(['go', 'no_go', 'a_voir']),
  summary: Text(600),
  reasons: z
    .array(z.strictObject({ side: z.enum(['pour', 'contre', 'a_verifier']), text: Text(300) }))
    .max(12),
});
export type AiGoAdvice = z.infer<typeof AiGoAdvice>;

export const AiTask = z.enum(['tender_read', 'tender_go']);
export const AiProposalStatus = z.enum(['en_cours', 'propose', 'echec', 'accepte', 'rejete']);
/** Flags the API may set: consigne_suspecte = the file seems to talk to the AI (read with care); tronque = the answer was cut. */
export const AiFlag = z.enum(['consigne_suspecte', 'tronque', 'champs_ecartes']);

const ProposalHead = {
  id: Id,
  tenderId: Id,
  task: AiTask,
  status: AiProposalStatus,
  model: z.string(),
  flags: z.array(z.string()),
  errorCode: z.string().nullable(),
  createdAtLocal: z.string(),
  createdByName: z.string().nullable(),
  decidedAtLocal: z.string().nullable(),
  decidedByName: z.string().nullable(),
  applied: z
    .strictObject({ header: z.number().int(), lots: z.number().int(), papers: z.number().int(), lines: z.number().int(), corrections: z.number().int() })
    .nullable(),
};

/** tenders.view. The AI proposals of one tender, newest first (no payload). */
export const aiProposalsList = defineOp({
  name: 'ai_proposals.list',
  input: z.strictObject({ tenderId: Id }),
  output: z.strictObject({ rows: z.array(z.strictObject(ProposalHead)) }),
});

/** tenders.view. One proposal with its reading or advice (the reading never holds a price or a cost). */
export const aiProposalsGet = defineOp({
  name: 'ai_proposals.get',
  input: z.strictObject({ id: Id }),
  output: z.strictObject({
    ...ProposalHead,
    packVersion: z.string().nullable(),
    rejectReason: z.string().nullable(),
    documents: z.array(z.strictObject({ id: Id, name: z.string().nullable() })),
    reading: AiTenderReading.nullable(),
    advice: AiGoAdvice.nullable(),
  }),
});

/** What the person keeps (corrected or not). Each list may be empty. */
export const AiReadingSelection = z.strictObject({
  header: AiTenderHeader.default({}),
  lots: z.array(AiTenderLot).max(50).default([]),
  papers: z.array(AiTenderPaper).max(100).default([]),
  lines: z.array(AiTenderLine).max(500).default([]),
});
export type AiReadingSelection = z.infer<typeof AiReadingSelection>;

/**
 * tenders.manage. Applies the kept parts of a reading through the tender functions (header, new lot
 * numbers, new paper labels, price lines without price). Replay-safe on clientEventId. 409
 * already_decided when the proposal is no longer 'propose' or the tender is filed.
 */
export const aiProposalsAcceptReading = defineOp({
  name: 'ai_proposals.accept_reading',
  input: z.strictObject({ clientEventId: Id, proposalId: Id, selection: AiReadingSelection }),
  output: IdAnswer,
});

/** tenders.manage. propose -> rejete (again: nothing). */
export const aiProposalsReject = defineOp({
  name: 'ai_proposals.reject',
  input: z.strictObject({ proposalId: Id, reason: z.string().trim().max(500).nullable().default(null) }),
  output: Ok,
});

/**
 * Any member (not the shop phone). warn = 80 % of the month's AI budget used, blocked = 100 %.
 * canRead / canAdvise = the task is switched on AND the budget can take its worst case now (what the
 * server will accept): enable the buttons on these. Amounts for the owner only.
 */
export const aiBudget = defineOp({
  name: 'ai.budget',
  input: z.strictObject({}),
  output: z.strictObject({
    warn: z.boolean(),
    blocked: z.boolean(),
    canRead: z.boolean(),
    canAdvise: z.boolean(),
    limitMicroUsd: z.number().int().nullable(),
    spentMicroUsd: z.number().int().nullable(),
  }),
});

/** Owner only. AI cost per month / task / model (6 months, Casablanca months) and the last 50 calls. 1 USD = 1 000 000 micro-USD. */
export const aiUsageSummary = defineOp({
  name: 'ai.usage_summary',
  input: z.strictObject({}),
  output: z.strictObject({
    limitMicroUsd: z.number().int(),
    spentMicroUsd: z.number().int(),
    months: z.array(
      z.strictObject({
        month: z.string(),
        task: z.enum(['tender_read', 'tender_go', 'inbox_read', 'voice_chat', 'said_chat']),
        model: z.string(),
        calls: z.number().int(),
        inputTokens: z.number().int(),
        outputTokens: z.number().int(),
        costMicroUsd: z.number().int(),
      }),
    ),
    recent: z.array(
      z.strictObject({
        id: Id,
        task: z.enum(['tender_read', 'tender_go', 'inbox_read', 'voice_chat', 'said_chat']),
        model: z.string(),
        proposalId: Id.nullable(),
        inputTokens: z.number().int(),
        outputTokens: z.number().int(),
        costMicroUsd: z.number().int(),
        outcome: z.enum(['ok', 'echec']),
        userName: z.string().nullable(),
        atLocal: z.string(),
      }),
    ),
  }),
});

// ---- the two AI routes (not ops: they call the model) ------------------------------------------

/** POST /v1/ai/tender-read body. 1 to 5 PDFs of the tender's own Drive folder. */
export const AiTenderReadBody = z.strictObject({ clientEventId: Id, tenderId: Id, documentIds: z.array(Id).min(1).max(5) });
/** POST /v1/ai/tender-go body. */
export const AiTenderGoBody = z.strictObject({ clientEventId: Id, tenderId: Id });
/** Answer of both routes: the proposal id and where it ended (propose or echec; en_cours on a replay while it runs). */
export const AiRunAnswer = z.strictObject({ proposalId: Id, status: AiProposalStatus, replay: z.boolean() });

export const AI_OPS = [aiProposalsList, aiProposalsGet, aiProposalsAcceptReading, aiProposalsReject, aiBudget, aiUsageSummary] as const;
