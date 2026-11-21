// Marchés AI (0140 / 0141). Reads are fixed SELECTs under row security (tenders.view on
// tender_ai_proposals) after app.require_permission in a MATERIALIZED CTE; writes are one app.* call.
// The model is called by api/src/ai/routes.ts only, through the three INTERNAL ops at the bottom
// (begin, finish), always as the person who pressed the button.
import {
  aiBudget,
  aiProposalsAcceptReading,
  aiProposalsGet,
  aiProposalsList,
  aiProposalsReject,
  aiUsageSummary,
  defineOp,
  z,
} from '@erp/contract';
import { ApiError } from '../errors.js';
import { registerOp } from '../op-registry.js';
import { ok } from '../rows.js';

export const AI_ENTRIES = [
  registerOp(aiProposalsList, {
    sql: `WITH g AS MATERIALIZED (SELECT app.require_permission('tenders.view') AS ok)
          SELECT (SELECT g.ok FROM g) IS NULL AS checked,
                 coalesce((SELECT json_agg(json_build_object(
                             'id', p.id, 'tenderId', p.tender_id, 'task', p.task, 'status', CASE WHEN p.status = 'en_cours' AND p.created_at < now() - interval '15 minutes' THEN 'echec' ELSE p.status END,
                             'model', p.model, 'flags', to_json(p.flags),
                             'errorCode', CASE WHEN p.status = 'en_cours' AND p.created_at < now() - interval '15 minutes' THEN 'timeout' ELSE p.error_code END, 'createdAtLocal', app.casablanca_local(p.created_at), 'createdByName', cu.display_name,
                             'decidedAtLocal', app.casablanca_local(p.decided_at), 'decidedByName', du.display_name, 'applied', p.applied)
                             ORDER BY p.created_at DESC, p.id)
                             FROM public.tender_ai_proposals p
                             LEFT JOIN public.users cu ON cu.id = p.created_by
                             LEFT JOIN public.users du ON du.id = p.decided_by
                            WHERE p.company_id = app.current_company_id() AND p.tender_id = $1), '[]'::json) AS list`,
    params: (i) => [i.tenderId],
    guard: { permission: 'tenders.view' },
    map: (rows) => ({ rows: (rows[0]?.list ?? []) as never }),
  }),
  registerOp(aiProposalsGet, {
    sql: `WITH g AS MATERIALIZED (SELECT app.require_permission('tenders.view') AS ok)
          SELECT (SELECT g.ok FROM g) IS NULL AS checked,
                 (SELECT json_build_object(
                           'id', p.id, 'tenderId', p.tender_id, 'task', p.task, 'status', CASE WHEN p.status = 'en_cours' AND p.created_at < now() - interval '15 minutes' THEN 'echec' ELSE p.status END,
                           'model', p.model, 'flags', to_json(p.flags),
                           'errorCode', CASE WHEN p.status = 'en_cours' AND p.created_at < now() - interval '15 minutes' THEN 'timeout' ELSE p.error_code END, 'createdAtLocal', app.casablanca_local(p.created_at), 'createdByName', cu.display_name,
                           'decidedAtLocal', app.casablanca_local(p.decided_at), 'decidedByName', du.display_name, 'applied', p.applied,
                           'packVersion', p.pack_version, 'rejectReason', p.reject_reason,
                           'documents', coalesce((SELECT json_agg(json_build_object('id', x.id, 'name', d.name) ORDER BY x.o)
                                                    FROM unnest(p.document_ids) WITH ORDINALITY AS x(id, o)
                                                    LEFT JOIN public.drive_documents d
                                                      ON d.company_id = p.company_id AND d.id = x.id AND app.drive_can_read(d.id)), '[]'::json),
                           'reading', CASE WHEN p.task = 'tender_read' THEN p.payload END,
                           'advice', CASE WHEN p.task = 'tender_go' THEN p.payload END)
                    FROM public.tender_ai_proposals p
                    LEFT JOIN public.users cu ON cu.id = p.created_by
                    LEFT JOIN public.users du ON du.id = p.decided_by
                   WHERE p.company_id = app.current_company_id() AND p.id = $1) AS proposal`,
    params: (i) => [i.id],
    guard: { permission: 'tenders.view' },
    map: (rows) => {
      const p = rows[0]?.proposal;
      if (!p) throw new ApiError(404, 'not_found');
      return p as never;
    },
  }),
  registerOp(aiProposalsAcceptReading, {
    sql: `SELECT app.ai_tender_accept_once($1, $2, $3::jsonb)::text AS id`,
    params: (i) => [i.clientEventId, i.proposalId, JSON.stringify(i.selection)],
    guard: { permission: 'tenders.manage' },
    map: (rows) => ({ id: String(rows[0]?.id) }),
  }),
  registerOp(aiProposalsReject, {
    sql: `SELECT app.ai_proposal_reject($1, $2)`,
    params: (i) => [i.proposalId, i.reason],
    guard: { permission: 'tenders.manage' },
    map: ok,
  }),
  registerOp(aiBudget, {
    sql: `SELECT b.warn, b.blocked, b.can_read, b.can_advise, b.limit_micro_usd::bigint AS l, b.spent_micro_usd::bigint AS s
            FROM app.ai_budget_state() b`,
    params: () => [],
    guard: { permission: 'tenders.view' },
    map: (rows) => {
      const r = rows[0] ?? {};
      return {
        warn: r.warn === true,
        blocked: r.blocked === true,
        canRead: r.can_read === true,
        canAdvise: r.can_advise === true,
        limitMicroUsd: r.l === null || r.l === undefined ? null : Number(r.l),
        spentMicroUsd: r.s === null || r.s === undefined ? null : Number(r.s),
      };
    },
  }),
  registerOp(aiUsageSummary, {
    sql: `SELECT app.ai_usage_summary() AS summary`,
    params: () => [],
    guard: 'owner',
    map: (rows) => rows[0]?.summary as never,
  }),
];

// ---- internal (api/src/ai/routes.ts only) -------------------------------------------------------

const Json = z.record(z.string(), z.unknown());

export const aiTenderReadBegin = defineOp({
  name: 'ai.tender_read_begin',
  input: z.strictObject({ clientEventId: z.uuid(), tenderId: z.uuid(), documentIds: z.array(z.uuid()).min(1).max(5) }),
  output: Json,
});
export const aiTenderGoBegin = defineOp({
  name: 'ai.tender_go_begin',
  input: z.strictObject({ clientEventId: z.uuid(), tenderId: z.uuid() }),
  output: Json,
});
export const aiFinish = defineOp({
  name: 'ai.finish',
  input: z.strictObject({
    proposalId: z.uuid(),
    ok: z.boolean(),
    payload: Json.nullable(),
    flags: z.array(z.string()).max(10),
    errorCode: z.string().nullable(),
    model: z.string().nullable(),
    inputTokens: z.number().int().min(0),
    outputTokens: z.number().int().min(0),
    cacheWriteTokens: z.number().int().min(0),
    cacheReadTokens: z.number().int().min(0),
  }),
  output: z.strictObject({ status: z.string() }),
});

export const AI_INTERNAL_ENTRIES = [
  registerOp(aiTenderReadBegin, {
    sql: `SELECT app.ai_tender_read_begin_once($1, $2, $3::uuid[]) AS r`,
    params: (i) => [i.clientEventId, i.tenderId, i.documentIds],
    guard: { permission: 'tenders.manage' },
    map: (rows) => rows[0]?.r as never,
  }),
  registerOp(aiTenderGoBegin, {
    sql: `SELECT app.ai_tender_go_begin_once($1, $2) AS r`,
    params: (i) => [i.clientEventId, i.tenderId],
    guard: { permission: 'tenders.manage' },
    map: (rows) => rows[0]?.r as never,
  }),
  registerOp(aiFinish, {
    sql: `SELECT app.ai_proposal_finish($1, $2, $3::jsonb, $4::text[], $5, $6, $7, $8, $9, $10) AS status`,
    params: (i) => [
      i.proposalId,
      i.ok,
      i.payload === null ? null : JSON.stringify(i.payload),
      i.flags,
      i.errorCode,
      i.model,
      i.inputTokens,
      i.outputTokens,
      i.cacheWriteTokens,
      i.cacheReadTokens,
    ],
    guard: { permission: 'tenders.manage' },
    map: (rows) => ({ status: String(rows[0]?.status) }),
  }),
];
