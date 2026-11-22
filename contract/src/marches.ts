import { z } from 'zod';
import { PortalUrl, TenderNature } from './ops/tenders.js';

export const PvKey = z.object({
  portalUrl: PortalUrl.optional(),
  refConsultation: z
    .string()
    .regex(/^\d{1,20}$/)
    .optional(),
  orgAcronyme: z
    .string()
    .regex(/^[\w-]{1,40}$/)
    .optional(),
});
export const PricingMarket = z.object({
  category: TenderNature,
  orgAcronyme: z.string().regex(/^[\w-]{1,40}$/),
  regionCode: z.string().trim().min(1).max(80),
  estimateHt: z.string().trim().min(1).max(100),
});
const Bp = z.coerce.number().int().min(0).max(10000);
const AwardMethod = z.enum(['reference_price', 'technical_financial', 'lowest_markup', 'lifecycle_cost']);
export const PvUpload = PvKey.extend({
  category: TenderNature.optional(),
  regionCode: z.string().trim().min(1).max(80).optional(),
  buyerName: z.string().trim().min(1).max(300).optional(),
  openingDate: z.iso.date().optional(),
  estimateHt: z.string().trim().min(1).max(100).optional(),
  vatRateBp: Bp.optional(),
  amountBasis: z.enum(['HT', 'TTC']).optional(),
  awardMethod: AwardMethod.optional(),
}).strict();
export const PricingRequest = PricingMarket.extend({
  orgAcronyme: PricingMarket.shape.orgAcronyme.optional(),
  regionCode: PricingMarket.shape.regionCode.optional(),
  estimateHt: PricingMarket.shape.estimateHt.optional(),
  vatRateBp: Bp.optional(),
  rasShareBp: Bp.optional(),
  minMarginBp: z.coerce.number().int().min(0).max(9999).default(0),
  awardMethod: AwardMethod.optional(),
}).strict();

export const TenderCostInput = z
  .object({
    lotNo: z.number().int().min(1).max(999),
    priceNo: z.string().trim().min(1).max(80),
    unit: z.string().trim().min(1).max(60),
    unitCostHt: z.string().trim().min(1).max(80),
  })
  .strict();
const FileBase64 = z
  .string()
  .min(4)
  .max(28_000_000)
  .regex(/^[A-Za-z0-9+/]+={0,2}$/)
  .refine((v) => v.length % 4 === 0);
export const CpsPricingUpload = z
  .object({
    pdf: FileBase64,
    costs: z.array(TenderCostInput).max(2000).optional(),
    quote: FileBase64.optional(),
    lotEstimates: z
      .array(z.object({ lotNo: z.number().int().min(1).max(999), estimateHt: z.string().max(100) }).strict())
      .max(999)
      .optional(),
    // Only used if market evidence is absent. These are explicit scenario assumptions, never PV observations.
    scenario: z
      .object({
        expectedCompetitorsLambda: z.number().min(0).max(200),
        compRatioMean: z.number().min(0.5).max(1.5),
        compRatioStd: z.number().min(0).max(0.5),
      })
      .strict()
      .optional(),
  })
  .strict();
