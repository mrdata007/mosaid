import { z } from 'zod';
import { defineOp } from '../op.js';
import { Ok } from './common.js';

export const COMPANY_VAT_LABEL_MAX = 120;

export const CompanyVatLabel = z.string()
  // eslint-disable-next-line no-control-regex
  .regex(/^[^\u0000-\u001f\u007f-\u009f]*$/)
  .transform((s) => s.replace(/^ +| +$/g, ''))
  .refine((s) => s.trim().length > 0 && Array.from(s).length <= COMPANY_VAT_LABEL_MAX);

export const companyOnboardingGet = defineOp({
  name: 'company.onboarding_get',
  input: z.strictObject({}),
  output: z.strictObject({ logoFileId: z.uuid().nullable(), vatLabel: CompanyVatLabel.nullable() }),
});

export const companySetOnboarding = defineOp({
  name: 'company.set_onboarding',
  input: z.strictObject({
    logoFileId: z.uuid().nullable().optional(),
    vatLabel: CompanyVatLabel.nullable().optional(),
  }).refine(({ logoFileId, vatLabel }) => logoFileId !== undefined || vatLabel !== undefined),
  output: Ok,
});
