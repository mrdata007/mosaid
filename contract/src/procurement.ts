import { z } from 'zod';

const decimal = z.string().regex(/^-?\d+(?:\.\d+)?$/);
const amount = z.union([decimal, z.number().int().safe()]);
const category = z.enum(['TRAVAUX', 'FOURNITURES', 'SERVICES']);
const day = z.iso.date();
const doc = z.union([
  z.strictObject({ html: z.string().min(1) }),
  z.strictObject({ pdf_base64: z.string().min(4) }),
  z.strictObject({ file_base64: z.string().min(4) }),
]);
const source = {
  ref_consultation: z
    .string()
    .regex(/^\d{1,20}$/)
    .optional(),
  org_acronyme: z
    .string()
    .regex(/^[\w-]{1,40}$/)
    .optional(),
  consultation_url: z.string().optional(),
  lot: z
    .string()
    .regex(/^[1-9]\d{0,8}$/)
    .default('1'),
  estimate: amount.optional(),
  category: category.optional(),
  basis: z.enum(['HT', 'TTC']).optional(),
  region: z.string().trim().min(1).max(200).optional(),
  award_date: day.optional(),
};
export const ProcurementUpload = z.strictObject({ ...source, noticeId: z.uuid().optional(), clientEventId: z.uuid() });
export const ProcurementPvInput = z.strictObject({ ...source, notice: doc.optional(), pv: doc.optional(), fetch_from_portal: z.boolean().optional(), clientEventId: z.uuid() })
  .refine((v) => v.fetch_from_portal ? !v.pv && !v.notice : !!v.pv);
export const ProcurementPriorQuery = z.strictObject({
  category: category.optional(),
  region: z.string().optional(),
  org_acronyme: z.string().optional(),
  size_bucket: z.enum(['SMALL', 'MEDIUM', 'LARGE']).optional(),
  as_of: day.optional(),
});
export const ProcurementCps = z.strictObject({ fiscal_date: day, cps: doc, bpde: doc.optional() });
export const ProcurementBid = z.strictObject({
  fiscal_date: day,
  category,
  estimate: amount,
  basis: z.enum(['HT', 'TTC']).optional(),
  uniform_tva_rate: amount.optional(),
  regime: z.string().optional(),
  caution_provisoire_amount: amount.optional(),
  costs: z.record(z.string(), amount).optional(),
  simulation: z.record(z.string(), amount).optional(),
  min_line_markup: amount.optional(),
  pmmp_priors: ProcurementPriorQuery.optional(),
  lines: z
    .array(
      z.strictObject({
        code: z.string(),
        designation: z.string(),
        quantity: amount,
        reference_unit_price: amount,
        inventory_sku: z.uuid().optional(),
        cmup_unit_cost: amount.optional(),
        tva_rate: z
          .union([amount, z.enum(['0%', '7%', '10%', '14%', '20%'])])
          .nullable()
          .optional(),
      }),
    )
    .min(1)
    .max(1000),
});
export const PvPublication = z.looseObject({
  key: z.object({ ref_consultation: z.string(), org_acronyme: z.string() }),
  lot: z.string(),
  award_date: day,
  pv_sha256: z.string().regex(/^[0-9a-f]{64}$/),
  verification: z.looseObject({
    status: z.enum(['MATCH', 'MISMATCH', 'REVIEW_REQUIRED', 'INCOMPLETE', 'UNSUCCESSFUL']),
    flags: z.array(z.looseObject({})),
  }),
});
export const PvReceipt = z.object({
  id: z.uuid(),
  persistence: z.enum(['CREATED', 'UPDATED', 'UNCHANGED']),
  publication: PvPublication,
});
export const ProcurementPriors = z.looseObject({
  expected_competitors_lambda: decimal,
  comp_ratio_mean: decimal,
  comp_ratio_std: decimal,
  matched_lots: z.number().int(),
  evidence: z.array(z.looseObject({})),
});
export const ProcurementCosts = z.looseObject({
  lines: z.array(
    z.looseObject({ match: z.looseObject({ status: z.enum(['MATCHED', 'REVIEW_REQUIRED']), confidence: decimal }) }),
  ),
  ready_for_optimizer: z.boolean(),
});
export const ProcurementAllocation = z.looseObject({
  bid: z.looseObject({ verdict: z.enum(['OPTIMAL', 'NO_BID_RECOMMENDED']) }),
  submittable: z.boolean(),
  allocation: z
    .looseObject({
      lines: z.array(
        z.looseObject({ quantity: decimal, unit_price_ht: decimal, total_ht: decimal, tva_rate: decimal.nullable() }),
      ),
      blocking_lines: z.array(z.looseObject({ gap_per_unit_mad: decimal })),
      submission_summary: z
        .looseObject({
          by_rate: z.array(z.looseObject({ tva_rate: decimal, base_ht: decimal, tva: decimal, total_ttc: decimal })),
          total_ht: decimal,
          total_tva: decimal,
          total_ttc: decimal,
        })
        .nullable(),
    })
    .nullable(),
});
