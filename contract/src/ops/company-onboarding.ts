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

// 1605: the A4 letterhead picture drawn behind the documents the company prints.
//   POST /v1/company/letterhead?id=<uuid>   body = the picture (PNG / JPEG, 5 MB at most, checked and cleaned by the
//                                           server, 2 MB at most once stored); sets it (company.edit). Not an operation:
//                                           the bytes are checked before the picture can be set.
//   company.letterhead_get (any member), company.letterhead_remove (company.edit).
export const LETTERHEAD_PATH = '/v1/company/letterhead';
export const LETTERHEAD_MAX_BYTES = 2 * 1024 * 1024;
/** Pixels, portrait: from the 96 dpi A4 of the online editors to a little over 300 dpi (2480 x 3508). */
export const LETTERHEAD_MIN_WIDTH = 794;
export const LETTERHEAD_MAX_WIDTH = 2600;
export const LETTERHEAD_MAX_HEIGHT = 3700;
export const LetterheadUploadQuery = z.strictObject({ id: z.uuid() });
export const LetterheadUploadAnswer = z.strictObject({ fileId: z.uuid() });

export const companyLetterheadGet = defineOp({
  name: 'company.letterhead_get',
  shop: true,
  input: z.strictObject({}),
  output: z.strictObject({ fileId: z.uuid().nullable() }),
});

export const companyLetterheadRemove = defineOp({
  name: 'company.letterhead_remove',
  input: z.strictObject({}),
  output: Ok,
});
