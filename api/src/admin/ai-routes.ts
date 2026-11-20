// AI usage per company (plan §5, slice A6, migration 0208). Numbers only: calls, ok / failed, tokens, cost in
// micro-USD, the budget in force and the share used. Never a proposal id or a user id (the database functions
// do not return them; the strict answer schemas would refuse them anyway). The AI switch and budget writes are
// the company routes of slice A5 (write-routes.ts).
//   GET /admin/v1/ai/usage?month=YYYY-MM              lecture
//   GET /admin/v1/ai/usage/:companyId?month=YYYY-MM   lecture
import { ADMIN_COOKIE, AdminAiUsageAnswer, AdminAiUsageCompanyAnswer, AdminAiUsageQuery, type z } from '@erp/contract';
import type { FastifyInstance, FastifyRequest } from 'fastify';
import { sha256hex } from '../auth/session.js';
import type { DbPool } from '../db.js';
import { cookieValue } from '../http.js';
import type { AdminConfig } from './config.js';
import { AdminError, staffCall } from './tx.js';

export interface AdminAiDeps {
  pool: DbPool;
  config: AdminConfig;
}

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function parse<S extends z.ZodType>(schema: S, v: unknown): z.output<S> {
  const r = schema.safeParse(v ?? {});
  if (!r.success) throw new AdminError(400, 'invalid_input');
  return r.data;
}

const num = (v: unknown): number => Number(v ?? 0);

function tokenHashOf(req: FastifyRequest): string {
  const token = cookieValue(req, ADMIN_COOKIE);
  if (!token) throw new AdminError(401, 'no_session');
  return sha256hex(token);
}

export function registerAdminAiRoutes(app: FastifyInstance, deps: AdminAiDeps): void {
  const { pool, config } = deps;
  const readLimit = { rateLimit: { max: config.ipMax, timeWindow: 60_000 } };

  app.get('/admin/v1/ai/usage', { config: readLimit }, async (req) => {
    const th = tokenHashOf(req);
    const q = parse(AdminAiUsageQuery, req.query);
    const rows = await staffCall(pool, th, (c) =>
      c.query<Record<string, unknown>>(
        `SELECT month, company_id::text AS "companyId", company_name AS "companyName", calls, ok_calls AS "okCalls",
                failed_calls AS "failedCalls", input_tokens::text AS "inputTokens", output_tokens::text AS "outputTokens",
                cache_write_tokens::text AS "cacheWriteTokens", cache_read_tokens::text AS "cacheReadTokens",
                cost_micro_usd::text AS "costMicroUsd", limit_micro_usd::text AS "limitMicroUsd", pct_used::text AS "pctUsed"
           FROM staff.ai_usage_by_company($1, $2)`,
        [th, q.month ?? null],
      ),
    );
    // the month the database used (this month when none was asked): read once without a row too
    const month =
      (rows[0]?.month as string | undefined) ??
      q.month ??
      new Intl.DateTimeFormat('en-CA', { timeZone: 'Africa/Casablanca', year: 'numeric', month: '2-digit' }).format(new Date());
    return AdminAiUsageAnswer.parse({
      month,
      rows: rows.map((r) => ({
        companyId: r.companyId,
        companyName: r.companyName,
        calls: num(r.calls),
        okCalls: num(r.okCalls),
        failedCalls: num(r.failedCalls),
        inputTokens: num(r.inputTokens),
        outputTokens: num(r.outputTokens),
        cacheWriteTokens: num(r.cacheWriteTokens),
        cacheReadTokens: num(r.cacheReadTokens),
        costMicroUsd: num(r.costMicroUsd),
        limitMicroUsd: num(r.limitMicroUsd),
        pctUsed: r.pctUsed === null || r.pctUsed === undefined ? null : Number(r.pctUsed),
      })),
    });
  });

  app.get<{ Params: { companyId: string } }>('/admin/v1/ai/usage/:companyId', { config: readLimit }, async (req) => {
    const th = tokenHashOf(req);
    const q = parse(AdminAiUsageQuery, req.query);
    if (!UUID_RE.test(req.params.companyId)) throw new AdminError(404, 'not_found');
    const rows = await staffCall(pool, th, (c) =>
      c.query<{ r: Record<string, unknown> }>('SELECT staff.ai_usage_company($1, $2, $3) AS r', [th, req.params.companyId, q.month ?? null]),
    );
    const r = rows[0]?.r;
    if (!r) throw new AdminError(404, 'not_found');
    const counts = (x: Record<string, unknown>) => ({
      calls: num(x.calls),
      okCalls: num(x.okCalls),
      failedCalls: num(x.failedCalls),
      inputTokens: num(x.inputTokens),
      outputTokens: num(x.outputTokens),
      costMicroUsd: num(x.costMicroUsd),
    });
    return AdminAiUsageCompanyAnswer.parse({
      month: r.month,
      companyId: r.companyId,
      companyName: r.companyName,
      limitMicroUsd: num(r.limitMicroUsd),
      costMicroUsd: num(r.costMicroUsd),
      byTaskModel: ((r.byTaskModel as Record<string, unknown>[] | null) ?? []).map((g) => ({
        task: g.task,
        model: g.model,
        ...counts(g),
        cacheWriteTokens: num(g.cacheWriteTokens),
        cacheReadTokens: num(g.cacheReadTokens),
      })),
      byDay: ((r.byDay as Record<string, unknown>[] | null) ?? []).map((g) => ({ day: g.day, task: g.task, model: g.model, ...counts(g) })),
    });
  });
}
