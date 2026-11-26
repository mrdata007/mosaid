import { z } from 'zod';
import { defineOp } from '../op.js';
import { Id, Timestamp } from './common.js';
import { checksWaiting } from './partners.js';
import { IsoDate } from './sales.js';

const Count = z.number().int().nonnegative();
const Decision = z.enum(['approved', 'rejected']);
const Filters = z.strictObject({
  status: z.enum(['waiting', 'decided']).optional(),
  types: z.array(z.string().min(1).max(80)).max(40).optional(),
  requestedBy: Id.optional(),
  age: z.enum(['today', 'over3', 'over7']).optional(),
  decision: Decision.optional(),
  decidedBy: Id.optional(),
  from: IsoDate.optional(),
  to: IsoDate.optional(),
  search: z.string().trim().max(100).optional(),
  sort: z.enum(['asc', 'desc']).optional(),
});
const Row = checksWaiting.output.element.extend({
  subjectType: z.string(),
  subjectRev: Count,
  status: z.enum(['waiting', 'approved', 'rejected']),
  decidedBy: Id.nullable(),
  decidedByName: z.string().nullable(),
  decidedAt: Timestamp.nullable(),
  note: z.string().nullable(),
  batchSize: Count.nullable(),
  selfApproved: z.boolean(),
});
const People = z.array(z.strictObject({ id: Id, name: z.string().nullable(), count: Count }));

export const checksPage = defineOp({
  name: 'checks.page',
  input: Filters.extend({ offset: Count.optional(), limit: z.number().int().min(1).max(80).optional() }),
  output: z.strictObject({
    rows: z.array(Row), total: Count,
    facets: z.strictObject({ types: z.array(z.strictObject({ type: z.string(), count: Count })), requesters: People, deciders: People }),
  }),
});
export const checksCount = defineOp({
  name: 'checks.count', input: z.strictObject({}), output: z.strictObject({ waiting: Count }),
});
const Item = z.strictObject({ checkId: Id, expectedRev: Count.max(2147483647) });
export const checksBulkIds = defineOp({ name: 'checks.bulk_ids', input: Filters, output: z.array(Item).max(2000) });
export const checksDecideMany = defineOp({
  name: 'checks.decide_many', stepUp: true,
  input: z.strictObject({
    clientEventId: Id, approve: z.boolean(), note: z.string().trim().max(500).nullable().optional(),
    items: z.array(Item).min(1).max(100).refine(items => new Set(items.map(i => i.checkId.toLowerCase())).size === items.length),
  }).refine(i => i.approve || Boolean(i.note)),
  output: z.strictObject({
    batchId: Id,
    results: z.array(z.strictObject({
      checkId: Id, outcome: z.enum(['approved', 'rejected', 'stale', 'already_decided', 'forbidden_role', 'not_found', 'not_bulk']),
    })),
    counts: z.strictObject({ approved: Count, rejected: Count, skipped: Count }),
  }),
});
export const CHECKS_OPS = [checksPage, checksCount, checksBulkIds, checksDecideMany] as const;
