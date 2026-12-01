// CNSS e-BDS (1120): the month's BDS file, streamed to the caller (never stored):
//   POST /v1/payroll/cnss/bds  { year, month }  -> text/plain (latin1, 260 characters + LF per record) DS_<affiliate>_<AAAAMM>.txt
// Every figure is read AS THE CALLER through the registry op payroll.cnss_month, so the executor applies the payroll
// switch and AI wall (app.require_payroll_enabled), the right (payroll.view) and the company. The file is written by
// contract planBds, the same function the screen runs to say what blocks: any refusal answers 409 cnss_bds_refused
// (the screen names each one). A human route only: never marked as an AI channel, and not under a model route name
// (api/test/payroll-model-scan.test.ts).
import { payrollCnssMonth, planBds, z } from '@erp/contract';
import type { FastifyInstance } from 'fastify';
import type { DbPool } from '../db.js';
import { ApiError } from '../errors.js';
import { runOp, type SessionResolver } from '../executor.js';
import { sessionToken, type WebCookies } from '../http.js';
import { REGISTRY } from '../registry/index.js';

export interface CnssRouteDeps {
  pool: DbPool;
  sessions: SessionResolver;
  now: () => Date;
  cookies: WebCookies;
  ipMax: number;
}

const Body = z.strictObject({ year: z.number().int().min(2000).max(2100), month: z.number().int().min(1).max(12) });

/** The file's bytes: one byte per character (the préétabli's own bytes go back unchanged). */
export function bdsBytes(content: string): Buffer {
  return Buffer.from(content, 'latin1');
}

export function registerCnssRoutes(app: FastifyInstance, deps: CnssRouteDeps): void {
  const exec = { pool: deps.pool, sessions: deps.sessions, now: deps.now };
  const op = REGISTRY.get('payroll.cnss_month');
  if (!op) throw new Error('payroll.cnss_month missing');
  const limits = { config: { rateLimit: { max: deps.ipMax, timeWindow: 60_000 } } };

  app.post('/v1/payroll/cnss/bds', limits, async (req, reply) => {
    const token = sessionToken(req, deps.cookies);
    if (!token) throw new ApiError(401, 'no_session');
    const body = Body.safeParse(req.body);
    if (!body.success) throw new ApiError(400, 'invalid_input');
    const month = payrollCnssMonth.output.parse(await runOp(exec, op, token, body.data));
    const plan = planBds(month);
    if (plan.content === null || plan.fileName === null) throw new ApiError(409, 'cnss_bds_refused');
    return reply
      .header('Cache-Control', 'private, no-store')
      .header('X-Content-Type-Options', 'nosniff')
      .header('Content-Disposition', `attachment; filename="${plan.fileName}"`)
      .type('text/plain; charset=iso-8859-1')
      .send(bdsBytes(plan.content));
  });
}
