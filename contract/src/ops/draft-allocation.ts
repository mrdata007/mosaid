import { z } from 'zod';
import { Id } from './common.js';

/** A single event covers the complete selection. Include the displayed revision
 * so a stale tab cannot release a draft that has since been reserved again. */
export const SetDraftAllocation = z.strictObject({
  clientEventId: Id,
  allocate: z.boolean(),
  drafts: z.array(z.strictObject({ id: Id, version: z.number().int().min(0).max(2_147_483_647) })).min(1).max(80),
});
