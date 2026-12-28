import { z } from 'zod';
import { defineOp } from '../op.js';

export const moneyDirectorAccess = defineOp({
  name: 'money.director_access',
  /** includeTaxSocial: opt-in, so a tab opened before the field existed keeps the answer it knows. */
  input: z.strictObject({ includeTaxSocial: z.boolean().optional() }),
  output: z.strictObject({
    enabled: z.boolean(),
    owner: z.boolean(),
    weekly: z.boolean(),
    receivables: z.boolean(),
    exposure: z.boolean(),
    cash: z.boolean(),
    /**
     * TVA et CNSS: same rights as money.tax_social, read from the role itself. me.permissions cannot tell: it leaves
     * sites.view_all out while the construction pack (or the plan's Chantiers) is off. Only with includeTaxSocial.
     */
    taxSocial: z.boolean().optional(),
  }).refine(r => (!r.owner || r.enabled) && r.enabled === (r.weekly || r.receivables || r.exposure || r.cash)),
});
