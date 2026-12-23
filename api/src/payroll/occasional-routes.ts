// W4-4: the occasional payment voucher and the yearly list, streamed to the caller (never stored, no file id):
//   POST /v1/payroll/occasional/voucher  { paymentId, lang }               -> application/pdf
//   POST /v1/payroll/occasional/year     { year, lang, format: pdf | csv } -> application/pdf | text/csv
// Every figure is read AS THE CALLER through the registry ops payroll.occasional_get / payroll.occasional_year, so the
// executor applies the payroll switch and AI wall (app.require_payroll_enabled), the right (payroll.view) and the
// company: another company's payment answers 404 like the op. A human route only: never marked as an AI channel, and
// not under a model route name (api/test/payroll-model-scan.test.ts).
import { payrollOccasionalGet, payrollOccasionalYear, z } from '@erp/contract';
import type { FastifyInstance, FastifyReply } from 'fastify';
import type { DbPool } from '../db.js';
import { ApiError } from '../errors.js';
import { runOp, type SessionResolver } from '../executor.js';
import { sessionToken, type WebCookies } from '../http.js';
import { REGISTRY } from '../registry/index.js';
import type { FileStore } from '../files/store.js';
import { loadLetterhead } from '../pdf/letterhead-load.js';
import { voucherPdf, yearCsv, yearPdf } from './occasional-documents.js';

export interface OccasionalRouteDeps {
  pool: DbPool;
  sessions: SessionResolver;
  now: () => Date;
  files: FileStore;
  cookies: WebCookies;
  ipMax: number;
}

const lang = z.enum(['fr', 'ar']);
const VoucherBody = z.strictObject({ paymentId: z.uuid(), lang });
const YearBody = z.strictObject({ year: z.number().int().min(2000).max(2100), lang, format: z.enum(['pdf', 'csv']) });

export function registerOccasionalRoutes(app: FastifyInstance, deps: OccasionalRouteDeps): void {
  const exec = { pool: deps.pool, sessions: deps.sessions, now: deps.now };
  const get = (name: string) => {
    const e = REGISTRY.get(name);
    if (!e) throw new Error(`${name} missing`);
    return e;
  };
  const ops = { payment: get('payroll.occasional_get'), year: get('payroll.occasional_year') };
  const send = (reply: FastifyReply, body: Buffer | string, type: string, name: string) =>
    reply
      .header('Cache-Control', 'private, no-store')
      .header('X-Content-Type-Options', 'nosniff')
      .header('Content-Disposition', `attachment; filename="${name}"`)
      .type(type)
      .send(body);
  const limits = { config: { rateLimit: { max: deps.ipMax, timeWindow: 60_000 } } };

  app.post('/v1/payroll/occasional/voucher', limits, async (req, reply) => {
    const token = sessionToken(req, deps.cookies);
    if (!token) throw new ApiError(401, 'no_session');
    const body = VoucherBody.safeParse(req.body);
    if (!body.success) throw new ApiError(400, 'invalid_input');
    const p = payrollOccasionalGet.output.parse(await runOp(exec, ops.payment, token, { paymentId: body.data.paymentId }));
    const bytes = await voucherPdf(p, body.data.lang, deps.now(), await loadLetterhead(deps, token));
    const name = `mosaid-${p.number ?? 'brouillon'}-${body.data.lang}.pdf`;
    return send(reply, bytes, 'application/pdf', name);
  });

  app.post('/v1/payroll/occasional/year', limits, async (req, reply) => {
    const token = sessionToken(req, deps.cookies);
    if (!token) throw new ApiError(401, 'no_session');
    const body = YearBody.safeParse(req.body);
    if (!body.success) throw new ApiError(400, 'invalid_input');
    const { year, lang: l, format } = body.data;
    const data = payrollOccasionalYear.output.parse(await runOp(exec, ops.year, token, { year }));
    const name = `mosaid-occasionnels-${year}.${format}`;
    if (format === 'csv') return send(reply, await yearCsv(data.rows, l), 'text/csv; charset=utf-8', name);
    return send(reply, await yearPdf(year, data.company, data.rows, l, deps.now()), 'application/pdf', name);
  });
}
