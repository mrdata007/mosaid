import { z } from 'zod';

export const SECTOR_CODES = ['commun', 'btp', 'amenagement', 'negoce', 'fabrication'] as const;
export type SectorCode = (typeof SECTOR_CODES)[number];

export const FIELD_KINDS = ['text', 'date', 'amount_centimes', 'percent_bp', 'number', 'list'] as const;
export type FieldKind = (typeof FIELD_KINDS)[number];

export const RULE_KINDS = ['lecture', 'metier'] as const;
export type RuleKind = (typeof RULE_KINDS)[number];

const nonEmpty = z.string().min(1);

export const glossaryTermSchema = z.strictObject({
  term: nonEmpty,
  meaning: nonEmpty,
  also: z.array(z.string()).default([]),
});
export type GlossaryTerm = z.infer<typeof glossaryTermSchema>;

export const docFieldSchema = z.strictObject({
  key: nonEmpty,
  label_fr: nonEmpty,
  kind: z.enum(FIELD_KINDS),
  required: z.boolean(),
});
export type DocField = z.infer<typeof docFieldSchema>;

export const docCheckSchema = z.strictObject({
  id: nonEmpty,
  label_fr: nonEmpty,
  expr: nonEmpty,
});
export type DocCheck = z.infer<typeof docCheckSchema>;

export const docTypeSchema = z.strictObject({
  code: nonEmpty,
  label_fr: nonEmpty,
  looks_like: nonEmpty,
  fields: z.array(docFieldSchema),
  checks: z.array(docCheckSchema).default([]),
  examples: z.array(z.string()).default([]),
});
export type DocType = z.infer<typeof docTypeSchema>;

export const tradeRuleSchema = z.strictObject({
  id: nonEmpty,
  text_fr: nonEmpty,
  source: nonEmpty,
  reads: z.array(z.string()).default([]),
  /** lecture = how to read a document (sent in read prompts); metier = trade/legal knowledge (advice only, never in a read prompt). */
  kind: z.enum(RULE_KINDS).default('metier'),
});
export type TradeRule = z.infer<typeof tradeRuleSchema>;

export const ownerQuestionSchema = z.strictObject({
  id: nonEmpty,
  text_fr: nonEmpty,
  query: z.string().nullable(),
});

export const packSchema = z.strictObject({
  sector: z.enum(SECTOR_CODES),
  version: nonEmpty,
  glossary: z.array(glossaryTermSchema).default([]),
  doc_types: z.array(docTypeSchema).default([]),
  rules: z.array(tradeRuleSchema).default([]),
  owner_questions: z.array(ownerQuestionSchema).default([]),
});
export type Pack = z.infer<typeof packSchema>;

// ---- Arabic companion pack (pack.ar.yaml) -----------------------------------------------------------

export const glossaryTermArSchema = z.strictObject({
  term: nonEmpty,
  term_ar: nonEmpty,
  meaning_ar: nonEmpty,
  also_ar: z.array(z.string()).default([]),
});
export type GlossaryTermAr = z.infer<typeof glossaryTermArSchema>;

export const docFieldArSchema = z.strictObject({
  key: nonEmpty,
  label_ar: nonEmpty,
});
export type DocFieldAr = z.infer<typeof docFieldArSchema>;

export const docCheckArSchema = z.strictObject({
  id: nonEmpty,
  label_ar: nonEmpty,
});
export type DocCheckAr = z.infer<typeof docCheckArSchema>;

export const docTypeArSchema = z.strictObject({
  code: nonEmpty,
  label_ar: nonEmpty,
  looks_like_ar: nonEmpty,
  fields: z.array(docFieldArSchema),
  checks: z.array(docCheckArSchema).default([]),
});
export type DocTypeAr = z.infer<typeof docTypeArSchema>;

export const tradeRuleArSchema = z.strictObject({
  id: nonEmpty,
  text_ar: nonEmpty,
  source_ar: nonEmpty,
});
export type TradeRuleAr = z.infer<typeof tradeRuleArSchema>;

export const ownerQuestionArSchema = z.strictObject({
  id: nonEmpty,
  text_ar: nonEmpty,
});
export type OwnerQuestionAr = z.infer<typeof ownerQuestionArSchema>;

export const packArSchema = z.strictObject({
  sector: z.enum(SECTOR_CODES),
  version: nonEmpty,
  glossary: z.array(glossaryTermArSchema).default([]),
  doc_types: z.array(docTypeArSchema).default([]),
  rules: z.array(tradeRuleArSchema).default([]),
  owner_questions: z.array(ownerQuestionArSchema).default([]),
});
export type PackAr = z.infer<typeof packArSchema>;
