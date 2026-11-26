import { checksBulkIds, checksCount, checksDecideMany, checksPage, type OpInput, type OpOutput } from '@erp/contract';
import { registerOp } from '../op-registry.js';

const guard = { permission: 'text.check' } as const;
const filters = (i: OpInput<typeof checksBulkIds>) => [
  i.status ?? 'waiting', i.types ?? null, i.requestedBy ?? null, i.age ?? null, i.decision ?? null, i.decidedBy ?? null,
  i.from ?? null, i.to ?? null, i.search ?? null, i.sort ?? (i.status === 'decided' ? 'desc' : 'asc'),
];

export const CHECKS_ENTRIES = [
  registerOp(checksPage, {
    sql: 'SELECT app.text_checks_page($1,$2::text[],$3,$4,$5,$6,$7,$8,$9,$10,$11,$12) AS page',
    params: i => [...filters(i), i.offset ?? 0, i.limit ?? 50], guard,
    map: rows => rows[0]!.page as OpOutput<typeof checksPage>,
  }),
  registerOp(checksCount, {
    sql: 'SELECT app.text_checks_count() AS waiting', params: () => [], guard,
    map: rows => ({ waiting: Number(rows[0]!.waiting) }),
  }),
  registerOp(checksBulkIds, {
    sql: 'SELECT * FROM app.text_checks_bulk_ids($1,$2::text[],$3,$4,$5,$6,$7,$8,$9,$10)', params: filters, guard,
    map: rows => rows.map(r => ({ checkId: String(r.id), expectedRev: Number(r.subject_rev) })),
  }),
  registerOp(checksDecideMany, {
    sql: 'SELECT app.decide_text_checks_once($1,$2,$3,$4::jsonb) AS result',
    params: i => [i.clientEventId, i.approve, i.note ?? null, JSON.stringify(i.items)], guard,
    map: rows => rows[0]!.result as OpOutput<typeof checksDecideMany>,
  }),
] as const;
