// Calculateur de devis, phase 2b (migration 1417): the customer-safe annex PDF and the owner's internal sheet PDF.
// Op: calc.annex_map (sales.view, never an AI channel): for the calculation's live quote, the group and section each
// quote line sits under (titles only). Nothing else of the calculator is read for the annex: the quote's own lines,
// quantities, units, unit prices and totals come from quotes.get. No cost, rate, margin, formula or hidden section can
// be in this answer (its keys are a closed list; api/test/calc-annex.test.ts reads them).
// Two routes (api/src/pdf/calc-routes.ts), not ops, because they answer a PDF:
//   POST /v1/calc/:id/annex   sales.view   renders the annex from the quote as it stands (the quote's document language, or
//                                          the other one on request) and files the quote-language one with the quote in Drive
//                                          (ONE document of the quote, docType calc_annex; a new version when it changed)
//   POST /v1/calc/:id/sheet   calc.price   renders the internal calculation sheet; answered, never stored, never filed
import { z } from 'zod';
import { defineOp } from '../op.js';
import { Id } from './common.js';

export const CalcAnnexRow = z.strictObject({
  quoteLineId: Id,
  position: z.number().int(),
  /** The quote line's unit code (the company unit), null when the line has none. */
  unit: z.string().nullable(),
  sectionId: Id.nullable(),
  sectionTitle: z.string().nullable(),
  priceNo: z.string().nullable(),
  groupId: Id.nullable(),
  groupTitle: z.string().nullable(),
});

export const calcAnnexMap = defineOp({
  name: 'calc.annex_map',
  input: z.strictObject({ id: Id }),
  output: z.strictObject({
    quoteId: Id,
    /** The quote's document language: its customer's preferred language (fr by default). */
    lang: z.enum(['fr', 'ar']),
    customerMode: z.enum(['by_section', 'one_line']),
    rows: z.array(CalcAnnexRow),
  }),
});

export const CALC_ANNEX_OPS = [calcAnnexMap] as const;

/** The language of the PDF (FR, or AR laid out right to left). */
export const CalcPdfLang = z.enum(['fr', 'ar']);
export const CalcPdfParams = z.strictObject({ id: z.uuid() });
export const CalcPdfBody = z.strictObject({ lang: CalcPdfLang.default('fr') });
/** The annex: no lang = the quote's document language (the one that is filed); the other language is answered, never stored. */
export const CalcAnnexBody = z.strictObject({ lang: CalcPdfLang.optional() });
export const CalcPdfAnswer = z.strictObject({
  fileName: z.string(),
  pdfBase64: z.string(),
  bytes: z.number().int(),
});
/** The annex answer also says where it was filed: the Drive document of the quote, or null (no Drive right / no folder). */
export const CalcAnnexAnswer = CalcPdfAnswer.extend({
  documentId: z.uuid().nullable(),
  filed: z.boolean(),
});
/** Drive document type of the filed annex (docType): one per quote, in the quote's document language. */
export const CALC_ANNEX_DOC_TYPE = 'calc_annex';
