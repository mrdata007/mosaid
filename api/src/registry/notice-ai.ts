// Tender agent V1 (spec agent-tenders-2026-11-27.md §7; database 0697): the AI reading of one notice and the
// "Signaler une erreur" report. tenders.view for both (a report is about what the person sees, like a saved
// search). The database answers null / not_found while the company's switch marches_veille is off. Construction
// pack ops (prefix notice_ai.). No cost, no company data of another company, no free text.
import { noticeAiGet, noticeAiReport } from '@erp/contract';
import { registerOp } from '../op-registry.js';
import { ok } from '../rows.js';

const VIEW = { permission: 'tenders.view' } as const;

export const NOTICE_AI_ENTRIES = [
  registerOp(noticeAiGet, {
    sql: `WITH g AS MATERIALIZED (SELECT app.require_permission('tenders.view') AS ok)
          SELECT app.notice_ai_get($1) AS v FROM g`,
    params: (i) => [i.noticeId],
    guard: VIEW,
    map: (rows) => ({ reading: (rows[0]?.v ?? null) as never }),
  }),

  registerOp(noticeAiReport, {
    sql: `SELECT app.notice_ai_report($1, $2, $3)`,
    params: (i) => [i.noticeId, i.itemKey, i.reason],
    guard: VIEW,
    map: ok,
  }),
];
