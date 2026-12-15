import { z } from 'zod';
import { defineOp } from '../op.js';

export const moneyDirectorAccess = defineOp({
  name: 'money.director_access',
  input: z.strictObject({}),
  output: z.strictObject({
    enabled: z.boolean(),
    owner: z.boolean(),
    weekly: z.boolean(),
    receivables: z.boolean(),
    exposure: z.boolean(),
    cash: z.boolean(),
  }).refine(r => (!r.owner || r.enabled) && r.enabled === (r.weekly || r.receivables || r.exposure || r.cash)),
});
