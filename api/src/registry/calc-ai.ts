// Calculateur de devis, phase 4a: Mosaid IA (1440-1442). The public ops read and decide the proposals; the two internal ops
// (begin, finish) are used by POST /v1/ai/calc-run only (src/ai/calc-routes.ts), as the person who pressed the button.
// Every rule is in the database functions. No op here writes a cost, a price or a rate on a calculation: the only price that
// ever lands anywhere is the supplier's printed price a person with calc.templates accepts into the company's price list.
import {
  calcAiAcceptPrices,
  calcAiDecide,
  calcAiDrafts,
  calcAiOldPrices,
  calcAiReject,
  calcAiState,
  defineOp,
  priceListRefKey,
  z,
} from '@erp/contract';
import { registerOp } from '../op-registry.js';
import { ok } from '../rows.js';

const Json = z.record(z.string(), z.unknown());
const one = (col: string) => (rows: Record<string, unknown>[]) => rows[0]?.[col] as never;

export const calcAiBegin = defineOp({
  name: 'calc_ai.begin',
  input: z.strictObject({
    clientEventId: z.uuid(),
    task: z.enum(['suggest', 'bordereau', 'prices']),
    text: z.string().nullable(),
    tenderId: z.uuid().nullable(),
    from: z.number().int().min(0).max(100000),
    documentId: z.uuid().nullable(),
  }),
  output: Json,
});
export const calcAiFinish = defineOp({
  name: 'calc_ai.finish',
  input: z.strictObject({
    runId: z.uuid(),
    ok: z.boolean(),
    payload: Json.nullable(),
    flags: z.array(z.string()).max(10),
    errorCode: z.string().nullable(),
    model: z.string(),
    inputTokens: z.number().int().min(0),
    outputTokens: z.number().int().min(0),
    cacheWriteTokens: z.number().int().min(0),
    cacheReadTokens: z.number().int().min(0),
  }),
  output: Json,
});

export const CALC_AI_ENTRIES = [
  registerOp(calcAiState, { sql: 'SELECT app.calc_ai_state() AS v', params: () => [], guard: { permission: 'calc.use' }, map: one('v') }),
  registerOp(calcAiDrafts, { sql: 'SELECT app.calc_ai_drafts_list($1) AS v', params: (i) => [i.status], guard: { permission: 'calc.use' }, map: one('v') }),
  registerOp(calcAiDecide, {
    sql: 'SELECT app.calc_ai_draft_decide($1, $2, $3) AS done',
    params: (i) => [i.id, i.resultId, i.accepted],
    guard: { permission: 'calc.use' },
    map: ok,
  }),
  registerOp(calcAiReject, { sql: 'SELECT app.calc_ai_reject($1, $2) AS done', params: (i) => [i.id, i.reason], guard: { permission: 'calc.use' }, map: ok }),
  registerOp(calcAiOldPrices, {
    sql: 'SELECT app.calc_ai_old_prices($1, $2::text[]) AS v',
    params: (i) => [i.supplier, i.rows.map((r) => priceListRefKey(r.ref, r.designation))],
    guard: { permission: 'calc.templates' },
    map: one('v'),
  }),
  registerOp(calcAiAcceptPrices, {
    sql: 'SELECT app.calc_ai_accept_prices($1, $2, $3::date, $4, $5::jsonb) AS v',
    // the row identity is computed here, by the same function the importer uses (a re-import / a later acceptance match by reference)
    params: (i) => [i.id, i.supplier, i.listDate, i.basis, JSON.stringify(i.rows.map((r) => ({ ...r, refKey: priceListRefKey(r.ref, r.designation) })))],
    guard: { permission: 'calc.templates' },
    map: one('v'),
  }),
];

export const CALC_AI_INTERNAL_ENTRIES = [
  registerOp(calcAiBegin, {
    sql: 'SELECT app.calc_ai_begin($1, $2, $3, $4, $5, $6) AS r',
    params: (i) => [i.clientEventId, i.task, i.text, i.tenderId, i.from, i.documentId],
    guard: { anyOf: ['calc.use', 'calc.templates'] },
    map: one('r'),
  }),
  registerOp(calcAiFinish, {
    sql: 'SELECT app.calc_ai_finish($1, $2, $3::jsonb, $4::text[], $5, $6, $7, $8, $9, $10) AS r',
    params: (i) => [i.runId, i.ok, i.payload === null ? null : JSON.stringify(i.payload), i.flags, i.errorCode, i.model, i.inputTokens, i.outputTokens, i.cacheWriteTokens, i.cacheReadTokens],
    guard: { anyOf: ['calc.use', 'calc.templates'] },
    map: one('r'),
  }),
];
