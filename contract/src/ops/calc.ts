// Calculateur de devis / حاسبة التكلفة التقديرية (architecture 2026-12-05 v2; migrations 1400-1414).
// Three codes: calc.use (structure and quantities, NEVER a cost, margin or price), calc.price (costs, rates,
// margins, prices; the quote with sales.manage), calc.templates (formulas beyond the three shapes).
// Every calc op is core (every plan, Atelier+), none is shop-safe or connector-safe, and the database refuses every one
// on an AI channel (app._calc_wall). Money is integer centimes and is computed in SQL only.
// calc.save carries structure and quantities only, for every caller: its schema has no money field, so a métreur's
// save can never change a cost or a price. Money goes through calc.costs_set and calc.price_set. All three writes
// carry the revision they started from (stale -> 409 stale).
import { z } from 'zod';
import { defineOp } from '../op.js';
import {
  Bilingual,
  CalcCostCategory,
  CalcCustomerMode,
  CalcLineKind,
  CalcPercentBase,
  CalcRateKind,
  CalcSectionMode,
  CalcTemplateTag,
} from '../calc/template.js';
import { Decimal, Id, IdAnswer, Ok } from './common.js';

const Centimes = z.number().int().min(0).max(1_000_000_000_000);
const Title = z.string().trim().min(1).max(160);
const Label = z.string().trim().min(1).max(300);
const UnitText = z.string().trim().min(1).max(20);
const NameKey = z.string().regex(/^[a-z][a-z0-9_]{0,39}$/);
/** A quantity typed by a person, as text ("12.5"); Arabic-Indic digits are converted by the web before sending. */
const QtyText = z.string().regex(/^[0-9]{1,11}(\.[0-9]{1,3})?$/);
const StepText = z.string().regex(/^[0-9]{1,6}(\.[0-9]{1,3})?$/);
const Revision = z.number().int().min(1);
const CostBasis = z.union([z.literal(1), z.literal(100), z.literal(1000)]);
const Bp = z.number().int().min(0).max(10000);

export const CalcPricingMode = z.enum(['margin', 'markup']);
export const CalcEstimateState = z.enum(['draft', 'abandoned']);
/** Computed from the linked quote at read time (5): never stored twice. */
export const CalcStatus = z.enum(['draft', 'quoted', 'sent', 'won', 'lost', 'expired', 'cancelled', 'abandoned']);
export const CalcCostSource = z.enum(['typed', 'cmup', 'last_purchase', 'purchase_line', 'best_price', 'supplier_price', 'library', 'rate', 'market', 'factory']);
export const CalcLineError = z.string().max(40);
export const CalcOrigin = z.enum(['calculateur', 'ventes', 'quote_copy']);

// ---- reads ---------------------------------------------------------------------------------------------------------

export const CalcTemplateCard = z.strictObject({
  id: Id,
  key: z.string(),
  version: z.number().int(),
  name: Bilingual,
  description: Bilingual.nullable(),
  picture: z.string(),
  industries: z.array(CalcTemplateTag),
  shipped: z.boolean(),
  /** free (Calcul libre), own (company copy), primary, industry, commun, other ("Autres métiers"). */
  rank: z.enum(['free', 'own', 'primary', 'industry', 'commun', 'other']),
});

export const CalcCard = z.strictObject({
  id: Id,
  rootId: Id,
  version: z.number().int(),
  title: z.string(),
  customerId: Id.nullable(),
  customerName: z.string().nullable(),
  templateKey: z.string().nullable(),
  picture: z.string().nullable(),
  status: CalcStatus,
  frozen: z.boolean(),
  quoteId: Id.nullable(),
  /** The quote's HT (calc.price only, else null). */
  priceCentimes: z.number().int().nullable(),
  updatedAt: z.string(),
});

/** calc.use. The tiles in the 3.1 order and the recent calculations. */
export const calcHome = defineOp({
  name: 'calc.home',
  input: z.strictObject({}),
  output: z.strictObject({
    templates: z.array(CalcTemplateCard),
    recent: z.array(CalcCard),
    /** Where the order came from: industries (owner-chosen), sectors (staff fallback), none. */
    orderedBy: z.enum(['industries', 'sectors', 'none']),
  }),
});

/** calc.use. Every calculation of the company, newest first (latest version of each job unless allVersions). */
export const calcList = defineOp({
  name: 'calc.list',
  input: z.strictObject({ status: CalcStatus.optional(), allVersions: z.boolean().default(false), limit: z.number().int().min(1).max(200).default(100) }),
  output: z.array(CalcCard),
});

export const CalcVariable = z.strictObject({
  key: NameKey,
  labelFr: z.string(),
  labelAr: z.string(),
  unit: z.string().nullable(),
  value: Decimal.nullable(),
  position: z.number().int(),
});

export const CalcGroup = z.strictObject({ id: Id, position: z.number().int(), title: z.string() });

export const CalcLine = z.strictObject({
  id: Id,
  sectionId: Id,
  position: z.number().int(),
  kind: CalcLineKind,
  costCategory: CalcCostCategory,
  label: z.string(),
  unit: z.string().nullable(),
  itemId: Id.nullable(),
  itemName: z.string().nullable(),
  libraryRowId: Id.nullable(),
  libraryRowCode: z.string().nullable(),
  rateId: Id.nullable(),
  rateKey: z.string().nullable(),
  libraryKey: z.string().nullable(),
  inputs: z.record(z.string(), Decimal.nullable()),
  inputLabels: z.record(z.string(), z.strictObject({ fr: z.string(), ar: z.string(), unit: z.string().nullable() })),
  refValues: z.record(z.string(), Decimal),
  qtyTyped: Decimal.nullable(),
  qtyFormula: z.string().nullable(),
  /** Source badge of the quantity: saisi / formule / collé / IA / copié du devis / modèle. */
  qtyOrigin: z.enum(['typed', 'formula', 'paste', 'ai', 'quote_copy', 'template']),
  wasteBp: z.number().int(),
  step: Decimal.nullable(),
  publishes: z.string().nullable(),
  publishesBasis: z.enum(['net', 'gross']),
  percentBase: CalcPercentBase.nullable(),
  qtyNet: Decimal.nullable(),
  qty: Decimal.nullable(),
  /** active / inactive (quantity 0) / error ("à corriger") / none (percent line). */
  state: z.enum(['active', 'inactive', 'error', 'none']),
  errorCode: CalcLineError.nullable(),
  errorDetail: z.string().nullable(),
  /** An active line whose cost is not set ("prix manquant" / "coût manquant"): visible to everyone as a flag, no figure. */
  costMissing: z.boolean(),
  // ---- money: cost figures (costs, margins, rates, line and section prices) need calc.price AND costs.view; the sale figures (discount, wanted price, estimate price, quote HT) need calc.price; null otherwise ----
  unitCostCentimes: z.number().int().nullable(),
  costBasis: z.number().int().nullable(),
  costSource: CalcCostSource.nullable(),
  costSourceAt: z.string().nullable(),
  costSourceRef: z.string().nullable(),
  percentBp: z.number().int().nullable(),
  rateBp: z.number().int().nullable(),
  costCentimes: z.number().int().nullable(),
  priceCentimes: z.number().int().nullable(),
  /** 1449: the line is costed from a manufactured product (factory_product_id, 1429). A flag, not a figure: shown to everyone. */
  manufactured: z.boolean(),
});

export const CalcSection = z.strictObject({
  id: Id,
  groupId: Id.nullable(),
  position: z.number().int(),
  title: z.string(),
  mode: CalcSectionMode,
  priceNo: z.string().nullable(),
  unit: z.string().nullable(),
  qty: Decimal.nullable(),
  customerMode: CalcCustomerMode,
  customerUnit: z.string().nullable(),
  customerQtyFrom: z.string().nullable(),
  vatRateBp: z.number().int().nullable(),
  // ---- money: cost figures (costs, margins, rates, line and section prices) need calc.price AND costs.view; the sale figures (discount, wanted price, estimate price, quote HT) need calc.price; null otherwise ----
  rateBp: z.number().int().nullable(),
  unitCostCentimes: z.number().int().nullable(),
  costCentimes: z.number().int().nullable(),
  unitPriceCentimes: z.number().int().nullable(),
  priceCentimes: z.number().int().nullable(),
});

export const CalcEstimate = z.strictObject({
  id: Id,
  rootId: Id,
  version: z.number().int(),
  revision: z.number().int(),
  title: z.string(),
  customerId: Id.nullable(),
  customerName: z.string().nullable(),
  templateKey: z.string().nullable(),
  templateVersion: z.number().int().nullable(),
  picture: z.string().nullable(),
  origin: CalcOrigin,
  state: CalcEstimateState,
  status: CalcStatus,
  frozen: z.boolean(),
  frozenAt: z.string().nullable(),
  quoteId: Id.nullable(),
  quoteStatus: z.string().nullable(),
  quoteNumber: z.string().nullable(),
  /** Other open quotes of the same job (earlier versions still draft / sent): "2 devis ouverts". */
  openQuotes: z.number().int(),
  openQuoteIds: z.array(Id),
  /** The calculation changed after its quote's lines were last written (« Mettre à jour le devis »). */
  quoteOutOfDate: z.boolean(),
  pricingMode: CalcPricingMode,
  /** Commercial (sale figure): null without calc.price. */
  discountBp: z.number().int().nullable(),
  priceRounding: z.number().int(),
  vatRateBp: z.number().int().nullable(),
  customerMode: z.enum(['by_section', 'one_line']),
  customerLabel: z.string().nullable(),
  customerUnit: z.string().nullable(),
  customerQtyFrom: z.string().nullable(),
  keyUnit: z.strictObject({ unit: z.string(), from: z.string() }).nullable(),
  /** Rate keys the template asks (wizard step Tarifs). */
  rateKeys: z.array(z.string()),
  variables: z.array(CalcVariable),
  groups: z.array(CalcGroup),
  sections: z.array(CalcSection),
  lines: z.array(CalcLine),
  /** Published totals by name (net or gross as each line says). Quantities, not money. */
  published: z.record(z.string(), Decimal),
  linesToFix: z.number().int(),
  costsMissing: z.number().int(),
  /** The COST right (calc.price AND costs.view): costs, margins, rates. */
  canPrice: z.boolean(),
  /** 1458 (#456): the SALE right (calc.price): sale prices and the quote. A seller has canSell and not canPrice. */
  canSell: z.boolean(),
  /** 1449: « À chiffrer » was sent and the owner's activity is still planned. No figure. */
  priceAsked: z.boolean(),
  // ---- money: cost figures (costs, margins, rates, line and section prices) need calc.price AND costs.view; the sale figures (discount, wanted price, estimate price, quote HT) need calc.price; null otherwise ----
  rateBp: z.number().int().nullable(),
  targetHtCentimes: z.number().int().nullable(),
  costCentimes: z.number().int().nullable(),
  priceCentimes: z.number().int().nullable(),
  minMarginBp: z.number().int().nullable(),
  minJobPriceCentimes: z.number().int().nullable(),
  /** The real margin from the linked quote's HT (app.quote_margin rule), when a quote exists. */
  quoteHtCentimes: z.number().int().nullable(),
});
export type CalcEstimate = z.infer<typeof CalcEstimate>;

/** calc.use. One calculation; every cost field is null without calc.price AND costs.view, every sale field without calc.price; a seller has no estimate price while the calculation is not priced (0 % rate) (and on any AI channel the op is refused). */
export const calcGet = defineOp({ name: 'calc.get', input: z.strictObject({ id: Id }), output: CalcEstimate });

/** calc.use. The calculation linked to a Ventes quote (« Ouvrir le calcul »), or null. */
export const calcForQuote = defineOp({
  name: 'calc.for_quote',
  input: z.strictObject({ quoteId: Id }),
  output: z.strictObject({ estimateId: Id.nullable(), frozen: z.boolean(), outOfDate: z.boolean() }),
});

// ---- create / save -------------------------------------------------------------------------------------------------

/**
 * calc.use. A calculation from a template (copied into rows: later template edits never change it), with an optional
 * customer and title. fromQuoteId (« Calculer cette offre », a manual draft quote): the quote's customer and its lines as
 * free lines (labels, quantities, units; no price is copied as a cost). origin 'ventes' = opened from "Nouveau devis":
 * « Faire le devis » then lands on the new quote. Replay-safe on clientEventId.
 */
export const calcCreate = defineOp({
  name: 'calc.create',
  input: z.strictObject({
    clientEventId: Id,
    templateKey: NameKey.default('libre'),
    title: Title.optional(),
    customerId: Id.nullable().default(null),
    origin: CalcOrigin.default('calculateur'),
    fromQuoteId: Id.nullable().default(null),
    /** The language the template's labels are copied in (each template text has FR and AR). */
    lang: z.enum(['fr', 'ar']).default('fr'),
  }),
  output: IdAnswer,
});

export const CalcVariablePatch = z.strictObject({
  key: NameKey,
  value: QtyText.nullable(),
  labelFr: z.string().trim().min(1).max(160).optional(),
  labelAr: z.string().trim().min(1).max(160).optional(),
  unit: UnitText.nullable().optional(),
});
export const CalcGroupPatch = z.strictObject({ id: Id, position: z.number().int().min(1).max(60), title: Title });
export const CalcSectionPatch = z.strictObject({
  id: Id,
  groupId: Id.nullable(),
  position: z.number().int().min(1).max(500),
  title: Title,
  mode: CalcSectionMode,
  priceNo: z.string().trim().min(1).max(20).nullable(),
  unit: UnitText.nullable(),
  qty: QtyText.nullable(),
});
export const CalcLinePatch = z.strictObject({
  id: Id,
  sectionId: Id,
  position: z.number().int().min(1).max(2000),
  kind: CalcLineKind,
  costCategory: CalcCostCategory,
  label: Label,
  unit: UnitText.nullable(),
  itemId: Id.nullable(),
  libraryRowId: Id.nullable(),
  rateId: Id.nullable(),
  inputs: z.record(NameKey, QtyText.nullable()).refine((o) => Object.keys(o).length <= 8),
  qtyTyped: QtyText.nullable(),
  qtyFormula: z.string().trim().min(1).max(200).nullable(),
  wasteBp: Bp,
  step: StepText.nullable(),
  publishes: NameKey.nullable(),
  publishesBasis: z.enum(['net', 'gross']),
  percentBase: CalcPercentBase.nullable(),
});
export type CalcLinePatch = z.infer<typeof CalcLinePatch>;

export const CalcPatch = z.strictObject({
  title: Title.optional(),
  customerId: Id.nullable().optional(),
  variables: z.array(CalcVariablePatch).max(40).optional(),
  groups: z.strictObject({ upsert: z.array(CalcGroupPatch).max(60), remove: z.array(Id).max(60) }).optional(),
  sections: z.strictObject({ upsert: z.array(CalcSectionPatch).max(500), remove: z.array(Id).max(500) }).optional(),
  lines: z.strictObject({ upsert: z.array(CalcLinePatch).max(2000), remove: z.array(Id).max(2000) }).optional(),
});
export type CalcPatch = z.infer<typeof CalcPatch>;

/**
 * calc.use. Saves only what changed, matched by id; structure and quantities only (no money field exists here).
 * The API evaluates every formula of the stored document after the change (the official quantities). A line whose
 * item, reference row or rate changes gets its cost snapshot cleared (or the item's / rate's own cost taken again).
 * Stale revision -> 409 stale; frozen -> 409 calc_frozen; a published-total loop is a line error, not a refusal.
 */
export const calcSave = defineOp({
  name: 'calc.save',
  input: z.strictObject({ id: Id, revision: Revision, patch: CalcPatch }),
  output: z.strictObject({ revision: z.number().int() }),
});

/** calc.price. Unit costs (and their source), percent rates. One rounding per stored amount, in SQL. */
export const calcCostsSet = defineOp({
  name: 'calc.costs_set',
  input: z.strictObject({
    id: Id,
    revision: Revision,
    lines: z.array(z.strictObject({
      lineId: Id,
      unitCostCentimes: Centimes.nullable().optional(),
      costBasis: CostBasis.optional(),
      costSource: CalcCostSource.optional(),
      /** The purchase line, rate or library row the cost came from (dated snapshot, D13). */
      costSourceRef: z.string().max(80).nullable().optional(),
      percentBp: z.number().int().min(0).max(100000).nullable().optional(),
    })).min(1).max(2000),
  }),
  output: z.strictObject({ revision: z.number().int() }),
});

/** calc.price. Margins (line > section > whole), mode, discount, target, rounding, customer view, VAT. */
export const calcPriceSet = defineOp({
  name: 'calc.price_set',
  input: z.strictObject({
    id: Id,
    revision: Revision,
    pricingMode: CalcPricingMode.optional(),
    /** Converts every rate so the price stays the same (rounded to the nearest bp) when switching mode. */
    convertRates: z.boolean().default(true),
    rateBp: z.number().int().min(0).max(100000).optional(),
    /** At most 99 % (a 100 % remise has no list price to spread a target on). */
    discountBp: z.number().int().min(0).max(9900).optional(),
    targetHtCentimes: Centimes.nullable().optional(),
    priceRounding: z.union([z.literal(0), z.literal(100), z.literal(1000), z.literal(10000)]).optional(),
    vatRateBp: Bp.nullable().optional(),
    customerMode: z.enum(['by_section', 'one_line']).optional(),
    customerLabel: Label.nullable().optional(),
    customerUnit: UnitText.nullable().optional(),
    customerQtyFrom: NameKey.nullable().optional(),
    sections: z.array(z.strictObject({
      sectionId: Id,
      rateBp: z.number().int().min(0).max(100000).nullable().optional(),
      customerMode: CalcCustomerMode.optional(),
      customerUnit: UnitText.nullable().optional(),
      customerQtyFrom: NameKey.nullable().optional(),
      vatRateBp: Bp.nullable().optional(),
    })).max(500).default([]),
    lines: z.array(z.strictObject({ lineId: Id, rateBp: z.number().int().min(0).max(100000).nullable() })).max(2000).default([]),
  }),
  output: z.strictObject({ revision: z.number().int() }),
});

export const CalcCostDiff = z.strictObject({
  lineId: Id,
  label: z.string(),
  source: CalcCostSource,
  oldUnitCostCentimes: z.number().int().nullable(),
  newUnitCostCentimes: z.number().int(),
  costBasis: z.number().int(),
  sourceRef: z.string().nullable(),
  sourceAt: z.string().nullable(),
});

/** calc.price + purchase_prices.view. « Mettre à jour les prix »: lines whose source has a newer figure, old -> new. */
export const calcRefreshCosts = defineOp({
  name: 'calc.refresh_costs',
  input: z.strictObject({ id: Id }),
  output: z.array(CalcCostDiff),
});

// ---- quote bridge --------------------------------------------------------------------------------------------------

export const CalcCustomerLine = z.strictObject({
  position: z.number().int(),
  description: z.string(),
  qty: Decimal,
  unitCode: z.string().nullable(),
  unitId: Id.nullable(),
  listUnitPriceCentimes: z.number().int(),
  discountBp: z.number().int(),
  vatRateBp: z.number().int(),
  htCentimes: z.number().int(),
  /** null without costs.view (1458). */
  costCentimes: z.number().int().nullable(),
  sectionId: Id.nullable(),
  lineId: Id.nullable(),
});

/** calc.price. Dry run of the customer lines with the quote's own line maths: the price shown IS the price obtained. */
export const calcQuotePreview = defineOp({
  name: 'calc.quote_preview',
  input: z.strictObject({ id: Id }),
  output: z.strictObject({
    lines: z.array(CalcCustomerLine),
    count: z.number().int(),
    /** null without costs.view (1458): a seller sees the sale figures only. */
    costCentimes: z.number().int().nullable(),
    /** The price before target / rounding (sum of the section prices). */
    /** null for a seller (calc.price without costs.view): it is the cost build-up. */
    basePriceCentimes: z.number().int().nullable(),
    /** What the quote will say (HT, VAT, TTC): exact dry run when a customer is chosen, line sum otherwise. */
    htCentimes: z.number().int(),
    vatCentimes: z.number().int().nullable(),
    ttcCentimes: z.number().int().nullable(),
    exact: z.boolean(),
    targetHtCentimes: z.number().int().nullable(),
    marginBp: z.number().int().nullable(),
    markupBp: z.number().int().nullable(),
    belowMinimumMargin: z.boolean(),
    belowMinimumPrice: z.boolean(),
    /** Blocking reasons, in words on screen: to_price (a seller: « À chiffrer »), lines_to_fix, costs_missing, nothing_to_show, too_many_lines, no_customer, frozen. */
    blockers: z.array(z.string()),
    /** The quality checks (each with its line): unpriced, cost_missing, negative_qty, line_to_fix, unit_mismatch,
     * (the clients fill in every price: Mosaid ships no indicative price, Ali 2026-12-05). */
    checks: z.array(z.strictObject({ code: z.string(), lineId: Id.nullable(), sectionId: Id.nullable() })),
  }),
});

/**
 * calc.price + sales.manage. Builds the customer lines and creates a normal Ventes draft quote through the existing
 * quote writer, fills the quote's estimate cost and margin (real margin from the quote's HT, 0..9999), stores the link.
 * Under the minimum margin: the owner confirms (confirmLowMargin), anyone else -> 409 calc_margin_low.
 * replaceQuoteId: an earlier version's draft / sent quote cancelled in the same step (« Remplacer et annuler »).
 */
export const calcToQuote = defineOp({
  name: 'calc.to_quote',
  input: z.strictObject({
    clientEventId: Id,
    id: Id,
    revision: Revision,
    confirmLowMargin: z.boolean().default(false),
    replaceQuoteId: Id.nullable().default(null),
    validUntil: z.iso.date().nullable().default(null),
  }),
  output: z.strictObject({ quoteId: Id }),
});

/** calc.price + sales.manage. « Mettre à jour le devis »: rewrites the linked draft quote's lines. */
export const calcUpdateQuote = defineOp({
  name: 'calc.update_quote',
  input: z.strictObject({ id: Id, revision: Revision, confirmLowMargin: z.boolean().default(false) }),
  output: z.strictObject({ quoteId: Id }),
});

/** sales.manage. « Détacher du calcul » from Ventes: the quote becomes an ordinary quote; the calculation goes back to draft. */
export const calcDetachQuote = defineOp({ name: 'calc.detach_quote', input: z.strictObject({ quoteId: Id }), output: Ok });

/**
 * calc.use. « Nouvelle version »: a copy (same root, version + 1) with the reason it was made (optional, 300 characters;
 * shown in the version list and in the compare). The old quote is never touched.
 */
export const calcRevise = defineOp({
  name: 'calc.revise',
  input: z.strictObject({ clientEventId: Id, id: Id, reason: z.string().trim().min(1).max(300).optional() }),
  output: IdAnswer,
});

// ---- versions: list, compare, « Et si… » -------------------------------------------------------------------------------

export const CalcVersionRow = z.strictObject({
  id: Id,
  version: z.number().int(),
  /** Why this version was made (typed at « Nouvelle version »). */
  reason: z.string().nullable(),
  status: CalcStatus,
  frozen: z.boolean(),
  createdAt: z.string(),
  quoteNumber: z.string().nullable(),
  // ---- money: cost figures (costs, margins, rates, line and section prices) need calc.price AND costs.view; the sale figures (discount, wanted price, estimate price, quote HT) need calc.price; null otherwise ----
  costCentimes: z.number().int().nullable(),
  priceCentimes: z.number().int().nullable(),
  quoteHtCentimes: z.number().int().nullable(),
});

/** calc.use. The versions of the job of a calculation, newest first, with the reason of each. */
export const calcVersions = defineOp({ name: 'calc.versions', input: z.strictObject({ id: Id }), output: z.array(CalcVersionRow) });

const DiffAmounts = z.strictObject({ costCentimes: z.number().int(), priceCentimes: z.number().int(), marginCentimes: z.number().int() });
const DiffDelta = z.strictObject({ costCentimes: z.number().int(), priceCentimes: z.number().int(), marginCentimes: z.number().int() });
const DiffLineSide = z.strictObject({
  qty: Decimal.nullable(),
  unitCostCentimes: z.number().int().nullable(),
  percentBp: z.number().int().nullable(),
  costCentimes: z.number().int().nullable(),
});

/** One side of a compare: a version (or the throw-away copy of « Et si… », which has no id and no version). */
export const CalcDiffSide = z.strictObject({
  id: Id.nullable(),
  version: z.number().int().nullable(),
  title: z.string(),
  reason: z.string().nullable(),
  status: CalcStatus,
  frozen: z.boolean(),
  createdAt: z.string(),
  quoteNumber: z.string().nullable(),
  pricingMode: CalcPricingMode,
  rateBp: z.number().int(),
  costCentimes: z.number().int(),
  priceCentimes: z.number().int(),
  marginCentimes: z.number().int(),
  marginBp: z.number().int().nullable(),
  markupBp: z.number().int().nullable(),
  /** Active lines without a cost (gaps): the totals add the known amounts only. */
  costsMissing: z.number().int(),
  quoteHtCentimes: z.number().int().nullable(),
});

/**
 * A against B, every figure read from the amounts the engine stored (nothing recomputed); deltas are B minus A.
 * categories: cost, price and margin by cost category (a 'per_unit' section's amounts are split across its lines'
 * categories in proportion to their unit cost, so the categories add up to the totals to the centime).
 * sections: matched by lineage (a renamed or moved section is the same section), else by title; added / removed otherwise.
 * lines: only the lines that changed (at most 300, biggest cost change first); linesTotal counts them all.
 */
export const CalcDiff = z.strictObject({
  a: CalcDiffSide,
  b: CalcDiffSide,
  delta: z.strictObject({
    costCentimes: z.number().int(),
    priceCentimes: z.number().int(),
    marginCentimes: z.number().int(),
    /** The margin rate moved by this many basis points (null when a side has no price). */
    marginBp: z.number().int().nullable(),
  }),
  categories: z.array(z.strictObject({ category: CalcCostCategory, a: DiffAmounts, b: DiffAmounts, delta: DiffDelta })),
  sections: z.array(z.strictObject({
    title: z.string(),
    titleBefore: z.string().nullable(),
    status: z.enum(['same', 'changed', 'added', 'removed']),
    a: DiffAmounts.nullable(),
    b: DiffAmounts.nullable(),
    delta: DiffDelta,
  })),
  lines: z.array(z.strictObject({
    label: z.string(),
    sectionTitle: z.string(),
    kind: CalcLineKind,
    category: CalcCostCategory,
    /** The line is part of a per-unit section: its amounts are per unit. */
    perUnit: z.boolean(),
    status: z.enum(['changed', 'added', 'removed']),
    a: DiffLineSide.nullable(),
    b: DiffLineSide.nullable(),
    deltaCostCentimes: z.number().int(),
  })),
  linesTotal: z.number().int(),
});
export type CalcDiff = z.infer<typeof CalcDiff>;

/** calc.price. Two versions of the same job side by side (A against B, deltas B minus A). */
export const calcCompare = defineOp({ name: 'calc.compare', input: z.strictObject({ a: Id, b: Id }), output: CalcDiff });

/**
 * A temporary % change on every cost of a category, e.g. { category: 'material', pctBp: 1000 } = +10 %. It scales the
 * unit cost of the category's lines and the rate of its percent lines (rounded to a whole centime / basis point, like a
 * typed value); quantities, margins and the customer view never change. -10000 .. 100000 (-100 % .. +1000 %).
 */
export const CalcWhatIfChange = z.strictObject({ category: CalcCostCategory, pctBp: z.number().int().min(-10000).max(100000) });
const WhatIfChanges = z.array(CalcWhatIfChange).min(1).max(8).refine((a) => new Set(a.map((c) => c.category)).size === a.length);

/**
 * calc.price. « Et si… »: the calculation as it is (A) against the same calculation with the changes (B). Computed by the
 * engine on a throw-away copy that is rolled back: NOTHING is written (no row, no revision, no audit line), and it works
 * on a frozen calculation. b.id and b.version are null. On a company whose plan is read-only the op is refused like any write.
 */
export const calcWhatif = defineOp({ name: 'calc.whatif', input: z.strictObject({ id: Id, changes: WhatIfChanges }), output: CalcDiff });

/**
 * calc.price. « Créer une version avec ces changements »: the same copy and the same money write as calc.whatif, kept as
 * version + 1 (so the saved version equals what « Et si… » showed). The reason is typed or suggested. Replay-safe. A
 * change that touches no line (no cost in that category) is refused (invalid_event).
 */
export const calcWhatifVersion = defineOp({
  name: 'calc.whatif_version',
  input: z.strictObject({ clientEventId: Id, id: Id, changes: WhatIfChanges, reason: z.string().trim().min(1).max(300).optional() }),
  output: IdAnswer,
});

/** calc.price. The Tarifs step: lines asking a rate get the company's current rate and its amount (source rate). */
export const calcApplyRates = defineOp({
  name: 'calc.apply_rates',
  input: z.strictObject({ id: Id, revision: Revision }),
  output: z.strictObject({ revision: z.number().int() }),
});

/**
 * calc.use (the métreur). « À chiffrer »: one « À faire » activity for the company's owner on this calculation, in the
 * sender's language; replay-safe; while one is still planned the same one is answered (alreadyAsked). No figure (1449).
 */
export const calcAskPrice = defineOp({
  name: 'calc.ask_price',
  input: z.strictObject({ clientEventId: Id, id: Id, lang: z.enum(['fr', 'ar']) }),
  output: z.strictObject({ activityId: Id, alreadyAsked: z.boolean() }),
});

/** calc.use. Abandon a draft calculation (not frozen). */
export const calcAbandon = defineOp({ name: 'calc.abandon', input: z.strictObject({ id: Id, revision: Revision }), output: Ok });

// ---- items, purchases, attachments ---------------------------------------------------------------------------------

export const CalcItemOption = z.strictObject({
  id: Id,
  code: z.string(),
  name: z.string(),
  unitCode: z.string(),
  /** null without stock.view_movements. */
  qtyOnHand: Decimal.nullable(),
  /** No usable cost (0 DH or unknown): « sans valeur ». Shown to everyone as a mark, without figures. */
  noValue: z.boolean(),
  /** Per base unit, centimes per 100 units (cost basis 100); null without calc.price + purchase_prices.view. */
  costPer100Centimes: z.number().int().nullable(),
  costSource: z.enum(['cmup', 'last_purchase']).nullable(),
  uses: z.number().int(),
});

/** calc.use. The company's own stock items for the line picker (search on name, code, barcode); most used first. */
export const calcItems = defineOp({
  name: 'calc.items',
  input: z.strictObject({ search: z.string().trim().max(64).default(''), limit: z.number().int().min(1).max(100).default(30) }),
  output: z.array(CalcItemOption),
});

export const CalcPurchaseLine = z.strictObject({
  sourceRef: z.string(),
  docKind: z.enum(['supplier_invoice', 'purchase_order']),
  docId: Id,
  docNumber: z.string().nullable(),
  docDate: z.string().nullable(),
  supplierName: z.string().nullable(),
  itemId: Id.nullable(),
  description: z.string().nullable(),
  qty: Decimal,
  unitCode: z.string().nullable(),
  /** Per purchase unit, centimes per 100 units: HT, or TTC when the answer's valuationBasis is 'ttc' (M6). */
  unitPriceHtPer100Centimes: z.number().int(),
  /** Converted to the line's unit when the item has that conversion; else null. */
  linePricePer100Centimes: z.number().int().nullable(),
});

/**
 * calc.price + purchase_prices.view. « Prix depuis mes achats »: the company's real purchase lines (confirmed supplier
 * bills first, then sent / closed purchase orders), newest first, and the quick choices.
 */
export const calcPurchasePrices = defineOp({
  name: 'calc.purchase_prices',
  input: z.strictObject({
    lineId: Id.nullable().default(null),
    itemId: Id.nullable().default(null),
    search: z.string().trim().max(64).default(''),
    days: z.union([z.literal(30), z.literal(90), z.literal(365)]).default(365),
  }),
  output: z.strictObject({
    lines: z.array(CalcPurchaseLine),
    lastPricePer100Centimes: z.number().int().nullable(),
    cmupPer100Centimes: z.number().int().nullable(),
    bestPricePer100Centimes: z.number().int().nullable(),
    bestPriceRef: z.string().nullable(),
    /** The company's stock valuation basis: the figures above are HT or TTC accordingly (M6). */
    valuationBasis: z.enum(['ht', 'ttc']).default('ht'),
  }),
});

/**
 * calc.price + purchase_prices.view. « D'après vos données »: hints from the company's own figures, computed in SQL,
 * never applied without a tap, never sent to a model: the newest purchase of each stock-item line (at the line's unit)
 * and the median margin of the company's won quotes made from the same template.
 */
export const calcOwnHints = defineOp({
  name: 'calc.own_hints',
  input: z.strictObject({ id: Id }),
  output: z.strictObject({
    lines: z.array(z.strictObject({ lineId: Id, pricePer100Centimes: z.number().int(), supplierName: z.string().nullable(), docDate: z.string().nullable(), sourceRef: z.string() })),
    usualMarginBp: z.number().int().nullable(),
    usualMarginCount: z.number().int(),
  }),
});

/** calc.price + purchase_prices.view. « Articles sans valeur »: items whose stock cost is 0 or unknown. */
export const calcUnvaluedItems = defineOp({
  name: 'calc.unvalued_items',
  input: z.strictObject({}),
  output: z.array(z.strictObject({
    id: Id,
    code: z.string(),
    name: z.string(),
    unitCode: z.string(),
    qtyOnHand: Decimal,
    lastPricePer100Centimes: z.number().int().nullable(),
  })),
});

export const calcAttachments = defineOp({
  name: 'calc.attachments',
  input: z.strictObject({ id: Id }),
  output: z.array(z.strictObject({ documentId: Id, name: z.string(), attachedAt: z.string() })),
});
/** calc.use + drive.upload. Attach an existing Drive document (plan, photo, the customer's bordereau). */
export const calcAttach = defineOp({ name: 'calc.attach', input: z.strictObject({ id: Id, documentId: Id }), output: Ok });
export const calcDetachFile = defineOp({ name: 'calc.detach_file', input: z.strictObject({ id: Id, documentId: Id }), output: Ok });

// ---- templates, libraries ------------------------------------------------------------------------------------------

/** calc.use. Templates (shipped + the company's), in the 3.1 order. */
export const calcTemplatesList = defineOp({ name: 'calc_templates.list', input: z.strictObject({}), output: z.array(CalcTemplateCard) });

export const CalcLibraryRow = z.strictObject({
  id: Id,
  libraryKey: z.string(),
  code: z.string(),
  family: z.string().nullable(),
  labelFr: z.string(),
  labelAr: z.string(),
  values: z.record(z.string(), Decimal),
  shipped: z.boolean(),
  itemId: Id.nullable(),
});
export const calcLibrariesList = defineOp({
  name: 'calc_libraries.list',
  input: z.strictObject({}),
  output: z.array(z.strictObject({
    key: z.string(),
    nameFr: z.string(),
    nameAr: z.string(),
    columns: z.array(z.strictObject({ key: z.string(), labelFr: z.string(), labelAr: z.string(), unit: z.string().nullable() })),
    source: z.string(),
    rows: z.number().int(),
  })),
});
/** calc.use. A library's rows (the company's overlay replaces a shipped row with the same code). Never a price. */
export const calcLibrariesRows = defineOp({
  name: 'calc_libraries.rows',
  input: z.strictObject({ key: NameKey, family: z.string().max(40).nullable().default(null) }),
  output: z.array(CalcLibraryRow),
});

// ---- rates, settings ----- ----------------------------------------------------------------------------------------

export const CalcRateName = z.strictObject({
  id: Id,
  key: z.string(),
  kind: CalcRateKind,
  labelFr: z.string(),
  labelAr: z.string(),
  unit: z.string(),
});
/** calc.use. The company's rates by name and unit, WITHOUT amounts (so a métreur can put « Soudeur » on a line). */
export const calcRatesList = defineOp({ name: 'calc_rates.list', input: z.strictObject({}), output: z.array(CalcRateName) });

/** calc.price. The amounts in force, with their origin (typed / import). */
export const calcRatesAmounts = defineOp({
  name: 'calc_rates.amounts',
  input: z.strictObject({}),
  output: z.array(CalcRateName.extend({
    amountCentimes: z.number().int(),
    validFrom: z.iso.date(),
    origin: z.enum(['typed', 'import', 'market']),
    originDate: z.iso.date().nullable(),
  })),
});

/** calc.price. Set a rate (a new dated row: an old calculation keeps the snapshot it used). */
export const calcRatesSave = defineOp({
  name: 'calc_rates.save',
  input: z.strictObject({
    key: NameKey,
    kind: CalcRateKind,
    labelFr: z.string().trim().min(1).max(120),
    labelAr: z.string().trim().min(1).max(120),
    unit: UnitText,
    amountCentimes: Centimes,
  }),
  output: IdAnswer,
});


export const CalcSettings = z.strictObject({
  defaultMode: CalcPricingMode,
  defaultRateBp: z.number().int(),
  /** 1000 (10 %) when never set (3.4); 0 = alert off. */
  minMarginBp: z.number().int(),
  minJobPriceCentimes: z.number().int().nullable(),
  priceRounding: z.number().int(),
  /** « Contribuer au Repère Mosaid » (default on; the owner turns it off). */
  contributeMarket: z.boolean(),
});
export const calcSettingsGet = defineOp({ name: 'calc_settings.get', input: z.strictObject({}), output: CalcSettings });
export const calcSettingsSave = defineOp({
  name: 'calc_settings.save',
  input: z.strictObject({
    defaultMode: CalcPricingMode,
    defaultRateBp: z.number().int().min(0).max(100000),
    minMarginBp: Bp,
    minJobPriceCentimes: Centimes.nullable(),
    priceRounding: z.union([z.literal(0), z.literal(100), z.literal(1000), z.literal(10000)]),
    /** Owner only to change. */
    contributeMarket: z.boolean().optional(),
  }),
  output: Ok,
});

/**
 * calc.price. « Base de prix Mosaid »: one price base. Client aggregates (« Données clients », at least 5 distinct owners)
 * replace the seed rows of their key; seed rows are « Référence » (observed / indicative) or « Estimation » (hidden unless
 * includeEstimates). Each figure: min / median / max, unit, level, date. No provenance is served (only a short public
 * source for official / CONVXA / press rows). Never applied without a tap; never sent to a model.
 */
export const CalcPriceBaseRow = z.strictObject({
  key: z.string(),
  label: z.string(),
  labelAr: z.string(),
  family: z.string().nullable(),
  unit: z.string(),
  minCentimes: z.number().int().nullable(),
  medianCentimes: z.number().int(),
  maxCentimes: z.number().int().nullable(),
  level: z.enum(['clients', 'reference', 'estimation']),
  date: z.string(),
  nOwners: z.number().int().nullable(),
  /** HT, TTC (shown, never used as a cost or a rate) or none (wages). */
  tax: z.enum(['ht', 'ttc', 'none']),
  /** Official / CONVXA / press rows only (« BO n° 7469 », « ADM »...); null otherwise. */
  source: z.string().nullable(),
  /** The template rate it may fill by one tap, and the median at that rate's unit. */
  rateKey: z.string().nullable(),
  rateCentimes: z.number().int().nullable(),
});
export const calcPriceBase = defineOp({
  name: 'calc.price_base',
  input: z.strictObject({
    search: z.string().trim().max(64).default(''),
    rateKeys: z.array(NameKey).max(60).nullable().default(null),
    includeEstimates: z.boolean().default(false),
  }),
  output: z.array(CalcPriceBaseRow),
});

/** calc.price. « Utiliser »: a base figure copied into the company's rate card (origin market, dated). */
export const calcPriceBaseUseRate = defineOp({ name: 'calc.price_base_use_rate', input: z.strictObject({ key: NameKey }), output: IdAnswer });

/** calc.price. « Utiliser » on a line of the same unit: the median as its unit cost (source market, dated). */
export const calcPriceBaseUseLine = defineOp({
  name: 'calc.price_base_use_line',
  input: z.strictObject({ id: Id, revision: Revision, lineId: Id, key: NameKey }),
  output: z.strictObject({ revision: z.number().int() }),
});

export const CALC_OPS = [
  calcHome,
  calcList,
  calcGet,
  calcForQuote,
  calcCreate,
  calcSave,
  calcCostsSet,
  calcPriceSet,
  calcApplyRates,
  calcRefreshCosts,
  calcQuotePreview,
  calcToQuote,
  calcUpdateQuote,
  calcDetachQuote,
  calcRevise,
  calcVersions,
  calcCompare,
  calcWhatif,
  calcWhatifVersion,
  calcAbandon,
  calcAskPrice,
  calcItems,
  calcPurchasePrices,
  calcUnvaluedItems,
  calcOwnHints,
  calcAttachments,
  calcAttach,
  calcDetachFile,
  calcTemplatesList,
  calcLibrariesList,
  calcLibrariesRows,
  calcRatesList,
  calcRatesAmounts,
  calcRatesSave,
  calcSettingsGet,
  calcSettingsSave,
  calcPriceBase,
  calcPriceBaseUseRate,
  calcPriceBaseUseLine,
] as const;
