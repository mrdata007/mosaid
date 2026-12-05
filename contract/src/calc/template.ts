// Calculateur de devis (architecture 2026-12-05 v2, 3.1 / 3.5): a sector template is DATA, one JSON document checked
// by CalcTemplateV1. Shipped templates live in db/seed/calc-templates/*.json and are loaded by migration 1406
// (api/test calc-templates checks every file against this schema and against the database copy).
// A template carries formulas and technical ratios, never a price in dirhams (D6): the money rates it needs are
// named (`rates`) and asked from the company; an indicative price is only ever a hint beside the rate.
import { z } from 'zod';

/**
 * The onboarding industry list (owner-chosen, 1370 on feat/onboarding-industry: COMPANY_INDUSTRIES in
 * contract/src/ops/company-industry.ts there). Not on main yet: the same values are kept here, and a test will compare
 * the two lists when the branch merges. `autre` is never a template tag.
 */
export const CALC_INDUSTRIES = [
  'negoce_distribution',
  'btp_gros_oeuvre',
  'btp_second_oeuvre',
  'charpente_metallique',
  'menuiserie',
  'peinture',
  'atelier_fabrication',
  'transport_logistique',
  'services',
  'agroalimentaire',
  'commerce_detail',
] as const;
export type CalcIndustry = (typeof CALC_INDUSTRIES)[number];
/** Template tags: the industries plus `commun` (a template every company sees). */
export const CALC_TEMPLATE_TAGS = [...CALC_INDUSTRIES, 'commun'] as const;
export const CalcTemplateTag = z.enum(CALC_TEMPLATE_TAGS);

/** Staff-set company_sectors (0097) -> industries, for a company with no industry on file (3.1 fallback). */
export const CALC_SECTOR_FALLBACK: Readonly<Record<'btp' | 'amenagement' | 'negoce' | 'fabrication', readonly CalcIndustry[]>> = {
  btp: ['btp_gros_oeuvre', 'btp_second_oeuvre'],
  amenagement: ['btp_second_oeuvre', 'peinture', 'menuiserie'],
  negoce: ['negoce_distribution', 'commerce_detail'],
  fabrication: ['atelier_fabrication', 'charpente_metallique'],
};

export const CALC_LINE_KINDS = ['material', 'labour', 'machine', 'subcontract', 'transport', 'other', 'percent'] as const;
export const CalcLineKind = z.enum(CALC_LINE_KINDS);
export type CalcLineKind = z.infer<typeof CalcLineKind>;
// 'risk' = « Aléas / risque » (1423): a percent line kind with its own category, placed after the frais généraux.
export const CALC_COST_CATEGORIES = ['material', 'labour', 'subcontract', 'equipment', 'transport', 'overhead', 'risk', 'other'] as const;
export const CalcCostCategory = z.enum(CALC_COST_CATEGORIES);
export type CalcCostCategory = z.infer<typeof CalcCostCategory>;
/** The category a kind defaults to (2.2); a percent line must choose one. */
export const DEFAULT_COST_CATEGORY: Record<Exclude<CalcLineKind, 'percent'>, CalcCostCategory> = {
  material: 'material',
  labour: 'labour',
  machine: 'equipment',
  subcontract: 'subcontract',
  transport: 'transport',
  other: 'other',
};
export const CalcSectionMode = z.enum(['lines', 'per_unit']);
export const CalcCustomerMode = z.enum(['detail', 'one_line', 'merged']);
export const CalcRateKind = z.enum(['labour', 'machine', 'subcontract', 'transport', 'material', 'overhead', 'other']);

/** A text in both languages: every template label has FR and AR (3.1, test 12). */
export const Bilingual = z.strictObject({ fr: z.string().trim().min(1).max(160), ar: z.string().trim().min(1).max(160) });
export type Bilingual = z.infer<typeof Bilingual>;

const Key = z.string().regex(/^[a-z][a-z0-9_]{0,39}$/);
/** A decimal as text, never a float ("12.5"). */
const DecText = z.string().regex(/^-?[0-9]{1,12}(\.[0-9]{1,6})?$/);
const Formula = z.string().trim().min(1).max(200);
const UnitText = z.string().trim().min(1).max(20);

export const CalcPercentBase = z.strictObject({
  /** section: lines placed before it in its own section; before: every line placed before it in `lines` sections. */
  scope: z.enum(['section', 'before']),
  /** Empty = every category. */
  categories: z.array(CalcCostCategory).max(8),
});
export type CalcPercentBase = z.infer<typeof CalcPercentBase>;

export const CalcTemplateLine = z.strictObject({
  key: Key,
  kind: CalcLineKind,
  costCategory: CalcCostCategory.optional(),
  label: Bilingual,
  unit: UnitText.optional(),
  /** A typed default quantity, or a formula (never both). */
  qty: DecText.optional(),
  formula: Formula.optional(),
  inputs: z.array(z.strictObject({ key: Key, label: Bilingual, unit: UnitText.optional(), default: DecText.nullable().optional() })).max(8).optional(),
  wasteBp: z.number().int().min(0).max(10000).optional(),
  step: z.string().regex(/^[0-9]{1,6}(\.[0-9]{1,3})?$/).optional(),
  /** The reference table the line picks a row from (and the default row code). */
  library: Key.optional(),
  libraryRow: z.string().min(1).max(40).optional(),
  /** The company money rate the line's unit cost comes from (asked by the wizard). */
  rate: Key.optional(),
  publishes: Key.optional(),
  publishesBasis: z.enum(['net', 'gross']).optional(),
  percentBase: CalcPercentBase.optional(),
  /** Price basis of the unit cost: per 1, per 100, per 1000 units (2.5). */
  costBasis: z.union([z.literal(1), z.literal(100), z.literal(1000)]).optional(),
});

export const CalcTemplateSection = z.strictObject({
  key: Key,
  group: Key.nullable().optional(),
  title: Bilingual,
  mode: CalcSectionMode.optional(),
  priceNo: z.string().trim().min(1).max(20).optional(),
  unit: UnitText.optional(),
  qty: DecText.optional(),
  customerMode: CalcCustomerMode.optional(),
  customerUnit: UnitText.optional(),
  customerQtyFrom: Key.optional(),
  lines: z.array(CalcTemplateLine).max(200),
});

export const CalcTemplateV1 = z.strictObject({
  schema: z.literal(1),
  key: Key,
  version: z.number().int().min(1),
  name: Bilingual,
  description: Bilingual.optional(),
  picture: Key,
  industries: z.array(CalcTemplateTag).min(1).max(12),
  variables: z.array(z.strictObject({
    key: Key,
    label: Bilingual,
    unit: UnitText.optional(),
    default: DecText.nullable().optional(),
    min: DecText.optional(),
    max: DecText.optional(),
  })).max(40),
  rates: z.array(z.strictObject({ key: Key, kind: CalcRateKind, label: Bilingual, unit: UnitText })).max(40),
  groups: z.array(z.strictObject({ key: Key, title: Bilingual })).max(60),
  sections: z.array(CalcTemplateSection).max(500),
  /** The whole calculation as ONE customer line (4.2): label, unit and the published total or variable giving its quantity. */
  customer: z.strictObject({ mode: z.literal('one_line'), label: Bilingual, unit: UnitText, qtyFrom: Key.optional() }).optional(),
  /** The key indicator shown beside the price (DH/kg, DH/m²): price / this published total (or variable). */
  keyUnit: z.strictObject({ unit: UnitText, from: Key }).optional(),
});
export type CalcTemplateV1 = z.infer<typeof CalcTemplateV1>;

/** Formulas a calc.use person may put on a line without calc.templates: the three common shapes (2.3 option D). */
export const CALC_SHAPE_FORMULAS = ['longueur * nombre', 'longueur * largeur', 'longueur * largeur * hauteur'] as const;
