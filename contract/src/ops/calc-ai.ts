// Calculateur de devis, phase 4a: Mosaid IA (migrations 1440-1442). Three helps, each a PROPOSAL a person accepts line by line:
//   suggest   : from a short description, a template + the answers (quantities) + a title           (ai_drafts kind calc_lines)
//   bordereau : from a tender's bordereau lines, groups + lines (label, unit, quantity)             (ai_drafts kind calc_lines)
//   prices    : from a supplier price list (PDF / photo), the PRINTED price per row                 (ai_drafts kind calc_prices)
// Rule D14: the model never sets a price, a cost, a rate or a margin and none of those is ever sent to it: a calc_lines
// proposal has no money field at all (the schema below is closed, and so is the SQL check of 1441). The one exception is the
// supplier's printed price on a price list; it stays in the proposal until a person with calc.templates accepts the row into
// the company's price list (calc_ai.accept_prices). At most 200 lines (rows) per proposal; a longer bordereau comes as several
// proposals (`from`). The switches calc_lines / calc_prices (ai_doc_switches) are OFF for every company until we turn them on.
// The model is called by POST /v1/ai/calc-run only (api/src/ai/calc-routes.ts); these ops read and decide what it proposed.
import { z } from 'zod';
import { defineOp } from '../op.js';
import { Id, Ok } from './common.js';

export const CALC_AI_MAX_LINES = 200;

const Text = (max: number) => z.string().trim().min(1).max(max);
/** A quantity as printed text ("12.5"): the same shape calc.save accepts. */
const Qty = z.string().regex(/^[0-9]{1,11}(\.[0-9]{1,3})?$/);

export const CalcAiSuggestLine = z.strictObject({ key: z.string().regex(/^[a-z][a-z0-9_]{0,39}$/), label: Text(160), unit: Text(20).nullable(), qty: Qty });
export const CalcAiSuggestPayload = z.strictObject({
  task: z.literal('suggest'),
  templateKey: z.string().regex(/^[a-z][a-z0-9_]{0,39}$/),
  title: Text(160).nullable(),
  /** May be empty: a template that has no variable (or none the description answers) is still a proposal; the person opens it empty. */
  lines: z.array(CalcAiSuggestLine).min(0).max(CALC_AI_MAX_LINES),
  flags: z.array(z.string()).max(10),
});
/**
 * « Lire un bordereau » works on the calculation already linked to the tender (tender_lines.to_calc, no model): a line is one of its
 * SECTIONS, by id. The model never makes a line, a quantity that is printed, or a price: it proposes a short label and a group.
 */
export const CalcAiBordereauLine = z.strictObject({
  /** The section of the linked calculation this line is about. */
  section: Id,
  /** Index in `groups` (only when the calculation has no lots), or null. */
  group: z.number().int().min(0).max(59).nullable(),
  /** A short clear label, or null = keep the section's title. */
  label: Text(160).nullable(),
  /** Only where the tender line printed no quantity: the model's guess, always qtyGuessed (shown « à vérifier »). */
  qty: Qty.nullable(),
  qtyGuessed: z.boolean(),
  /** The section's title when the proposal was made: a title the person changed since is never overwritten (Fable review B5). */
  was: Text(160),
});
export const CalcAiBordereauPayload = z.strictObject({
  task: z.literal('bordereau'),
  tenderId: Id,
  /** The linked calculation the lines belong to. */
  estimateId: Id,
  /** The first section of this proposal (0-based): the next proposal of a long bordereau starts at from + 200. */
  from: z.number().int().min(0),
  groups: z.array(z.strictObject({ title: Text(160) })).max(60),
  lines: z.array(CalcAiBordereauLine).min(1).max(CALC_AI_MAX_LINES),
  flags: z.array(z.string()).max(10),
});
export const CalcAiPricesRow = z.strictObject({
  ref: Text(60).nullable(),
  designation: Text(300),
  unit: Text(20).nullable(),
  /** The price AS PRINTED on the supplier's list (HT, per one unit), in centimes. Never an opinion of the model. */
  unitCostCentimes: z.number().int().min(0).max(1_000_000_000_000),
  vatRateBp: z.number().int().min(0).max(10000).nullable(),
  /** Where it was read: page number (1-based) and the box of the row on that page, 0..1000 (x0, y0, x1, y1). */
  page: z.number().int().min(1).max(500),
  box: z.tuple([z.number().int().min(0).max(1000), z.number().int().min(0).max(1000), z.number().int().min(0).max(1000), z.number().int().min(0).max(1000)]).nullable(),
});
export const CalcAiPricesPayload = z.strictObject({
  task: z.literal('prices'),
  documentId: Id,
  supplier: Text(120).nullable(),
  listDate: z.iso.date().nullable(),
  rows: z.array(CalcAiPricesRow).min(1).max(CALC_AI_MAX_LINES),
  flags: z.array(z.string()).max(10),
});

export type CalcAiSuggestPayload = z.infer<typeof CalcAiSuggestPayload>;
export type CalcAiBordereauPayload = z.infer<typeof CalcAiBordereauPayload>;
export type CalcAiPricesPayload = z.infer<typeof CalcAiPricesPayload>;

export const CalcAiDraft = z.strictObject({
  id: Id,
  kind: z.enum(['calc_lines', 'calc_prices']),
  status: z.enum(['proposed', 'accepted', 'rejected']),
  payload: z.discriminatedUnion('task', [CalcAiSuggestPayload, CalcAiBordereauPayload, CalcAiPricesPayload]),
  createdAtLocal: z.string(),
  createdByName: z.string().nullable(),
  decidedAtLocal: z.string().nullable(),
  resultId: Id.nullable(),
  rejectReason: z.string().nullable(),
  documentName: z.string().nullable(),
});
export type CalcAiDraft = z.infer<typeof CalcAiDraft>;

/** POST /v1/ai/calc-run body: which help, with its own input. */
export const CalcAiRunBody = z.discriminatedUnion('task', [
  z.strictObject({ clientEventId: Id, task: z.literal('suggest'), description: z.string().trim().min(3).max(500) }),
  z.strictObject({ clientEventId: Id, task: z.literal('bordereau'), tenderId: Id, from: z.number().int().min(0).max(100000).default(0) }),
  z.strictObject({ clientEventId: Id, task: z.literal('prices'), documentId: Id }),
]);
export type CalcAiRunBody = z.infer<typeof CalcAiRunBody>;
/** Where the run ended: propose (draftId set) or echec (errorCode set). */
export const CalcAiRunAnswer = z.strictObject({
  runId: Id,
  status: z.enum(['en_cours', 'propose', 'echec']),
  draftId: Id.nullable(),
  errorCode: z.string().nullable(),
  replay: z.boolean(),
});

/** calc.use (calc_lines) and calc.templates (calc_prices too). Newest first, at most 50. */
export const calcAiDrafts = defineOp({
  name: 'calc_ai.drafts',
  input: z.strictObject({ status: z.enum(['proposed', 'accepted', 'rejected']).nullable().default('proposed') }),
  output: z.array(CalcAiDraft),
});
/** calc.use. Which helps this caller may use now (switch ON, rights, plan, pack): the screen shows only those. */
export const calcAiState = defineOp({
  name: 'calc_ai.state',
  input: z.strictObject({}),
  output: z.strictObject({ suggest: z.boolean(), bordereau: z.boolean(), prices: z.boolean() }),
});
/** calc.use. Closes a calc_lines proposal as accepted once the person has applied the lines they kept (calc.create / calc.save). */
export const calcAiDecide = defineOp({
  name: 'calc_ai.decide',
  input: z.strictObject({ id: Id, resultId: Id.nullable(), accepted: z.number().int().min(0).max(CALC_AI_MAX_LINES) }),
  output: Ok,
});
export const calcAiReject = defineOp({
  name: 'calc_ai.reject',
  input: z.strictObject({ id: Id, reason: z.string().trim().max(500).nullable().default(null) }),
  output: Ok,
});
/** calc.templates. For each row (same order), the newest price of that supplier already in the company's lists, or null. */
export const calcAiOldPrices = defineOp({
  name: 'calc_ai.old_prices',
  input: z.strictObject({ supplier: Text(120), rows: z.array(z.strictObject({ ref: Text(60).nullable(), designation: Text(300) })).min(1).max(CALC_AI_MAX_LINES) }),
  output: z.array(z.strictObject({ costCentimes: z.number().int(), listDate: z.iso.date() }).nullable()),
});
/** calc.templates. The rows the person kept (values as they left them) go into the supplier's list of that day. */
export const calcAiAcceptPrices = defineOp({
  name: 'calc_ai.accept_prices',
  input: z.strictObject({
    id: Id,
    supplier: Text(120),
    listDate: z.iso.date(),
    /** How the list prints its prices: HT, or TTC (each row is brought to HT with the VAT rate read on it; a row without one is refused). */
    basis: z.enum(['ht', 'ttc']).default('ht'),
    rows: z
      .array(
        z.strictObject({
          idx: z.number().int().min(0).max(CALC_AI_MAX_LINES - 1),
          ref: Text(60).nullable(),
          designation: Text(300),
          unit: Text(20).nullable(),
          unitCostCentimes: z.number().int().min(0).max(1_000_000_000_000),
          vatRateBp: z.number().int().min(0).max(10000).nullable(),
        }),
      )
      .min(1)
      .max(CALC_AI_MAX_LINES),
  }),
  output: z.strictObject({ listId: Id, created: z.number().int(), updated: z.number().int(), same: z.number().int() }),
});

export const CALC_AI_OPS = [calcAiState, calcAiDrafts, calcAiDecide, calcAiReject, calcAiOldPrices, calcAiAcceptPrices] as const;
