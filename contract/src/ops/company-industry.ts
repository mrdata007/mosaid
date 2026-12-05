import { z } from 'zod';
import { defineOp } from '../op.js';
import { Ok } from './common.js';

/** What the owner says the company does (1370). Never a sector: staff-set company_sectors still drive packs, AI and plan gates. */
export const COMPANY_INDUSTRIES = [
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
  'autre',
] as const;
export const CompanyIndustry = z.enum(COMPANY_INDUSTRIES);
export type CompanyIndustry = z.infer<typeof CompanyIndustry>;

export const COMPANY_INDUSTRY_DETAIL_MAX = 80;

export const CompanyIndustryDetail = z.string()
  // eslint-disable-next-line no-control-regex
  // Also zero-width and bidi controls (U+200B-200F, U+202A-202E, U+2066-2069, U+FEFF): the text can reach an AI prompt.
  .regex(/^[^\u0000-\u001f\u007f-\u009f\u200b-\u200f\u202a-\u202e\u2066-\u2069\ufeff]*$/)
  .transform((s) => s.trim())
  .refine((s) => s.length > 0 && Array.from(s).length <= COMPANY_INDUSTRY_DETAIL_MAX);

/** Primary first. `suggested` is only set while nothing is chosen, from a converted demo request, for the owner to confirm. */
export const companyIndustryGet = defineOp({
  name: 'company.industry_get',
  input: z.strictObject({}),
  output: z.strictObject({
    industries: z.array(CompanyIndustry).max(COMPANY_INDUSTRIES.length),
    primary: CompanyIndustry.nullable(),
    detail: z.string().nullable(),
    suggested: CompanyIndustry.nullable(),
  }),
});

export const companySetIndustry = defineOp({
  name: 'company.set_industry',
  input: z.strictObject({
    industries: z.array(CompanyIndustry).max(COMPANY_INDUSTRIES.length),
    primary: CompanyIndustry.nullable().optional(),
    detail: CompanyIndustryDetail.nullable().optional(),
  }).refine(({ industries }) => new Set(industries).size === industries.length)
    .refine(({ industries, primary }) => (industries.length === 0 ? primary == null : primary == null ? industries.length === 1 : industries.includes(primary)))
    .refine(({ industries, detail }) => detail == null || industries.includes('autre')),
  output: Ok,
});
