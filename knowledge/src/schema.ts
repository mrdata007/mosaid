import { z } from 'zod';

export const SECTOR_CODES = ['commun', 'btp', 'amenagement', 'negoce', 'fabrication'] as const;
export type SectorCode = (typeof SECTOR_CODES)[number];

export const FIELD_KINDS = ['text', 'date', 'amount_centimes', 'percent_bp', 'number', 'list'] as const;
export type FieldKind = (typeof FIELD_KINDS)[number];

const nonEmpty = z.string().min(1);

export const glossaryTermSchema = z.object({
  term: nonEmpty,
  meaning: nonEmpty,
  also: z.array(z.string()).default([]),
});
export type GlossaryTerm = z.infer<typeof glossaryTermSchema>;

export const docFieldSchema = z.object({
  key: nonEmpty,
  label_fr: nonEmpty,
  kind: z.enum(FIELD_KINDS),
  required: z.boolean(),
});
export type DocField = z.infer<typeof docFieldSchema>;

export const docCheckSchema = z.object({
  id: nonEmpty,
  label_fr: nonEmpty,
  expr: nonEmpty,
});
export type DocCheck = z.infer<typeof docCheckSchema>;

export const docTypeSchema = z.object({
  code: nonEmpty,
  label_fr: nonEmpty,
  looks_like: nonEmpty,
  fields: z.array(docFieldSchema),
  checks: z.array(docCheckSchema).default([]),
  examples: z.array(z.string()).default([]),
});
export type DocType = z.infer<typeof docTypeSchema>;

export const tradeRuleSchema = z.object({
  id: nonEmpty,
  text_fr: nonEmpty,
  source: nonEmpty,
  reads: z.array(z.string()).default([]),
});
export type TradeRule = z.infer<typeof tradeRuleSchema>;

export const ownerQuestionSchema = z.object({
  id: nonEmpty,
  text_fr: nonEmpty,
  query: z.string().nullable(),
});

export const packSchema = z.object({
  sector: z.enum(SECTOR_CODES),
  version: nonEmpty,
  glossary: z.array(glossaryTermSchema).default([]),
  doc_types: z.array(docTypeSchema).default([]),
  rules: z.array(tradeRuleSchema).default([]),
  owner_questions: z.array(ownerQuestionSchema).default([]),
});
export type Pack = z.infer<typeof packSchema>;
