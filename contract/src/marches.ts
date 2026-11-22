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
  vatRateBp: Bp.optional(),
  minMarginBp: z.coerce.number().int().min(0).max(9999).default(0),
  awardMethod: AwardMethod.optional(),
}).strict();
