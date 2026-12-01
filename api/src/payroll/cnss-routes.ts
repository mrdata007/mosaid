// CNSS e-BDS (1120), two human routes (never an AI channel, not under a model route name: payroll-model-scan.test.ts):
//   POST /v1/payroll/cnss/preetabli?year=&month=&event=&name=   body: the AFFEBDS file's bytes (application/octet-stream,
//        at most CNSS_PREETABLI_MAX_BYTES = 1 MiB, so CNSS_PREETABLI_MAX_LINES lines fit; the common JSON route is capped
//        at 64 KiB) -> { data: { id } }. A UTF-8 BOM (EF BB BF) is dropped at the byte level, the rest read as latin1
//        and cut by parsePreetabli; the sha256 stored is the one of the ORIGINAL bytes. Then the internal op
//        payroll.cnss_preetabli_import, as the caller (payroll.prepare, switch, AI wall; the database checks it again).
//   POST /v1/payroll/cnss/bds  { year, month, afConfirmed }  -> text/plain (latin1, 260 characters + LF per record)
//        DS_<affiliate>_<period>.txt. Read as the caller through payroll.cnss_month, written by contract planBds (the
//        same function the screen runs); any refusal, the family allowances handed back not confirmed included,
//        answers 409 cnss_bds_refused. Each file handed out is recorded (internal op payroll.cnss_bds_record:
//        pay_declarations, kind cnss_bds, sha256 of the bytes). Streamed, never stored.
import { createHash } from 'node:crypto';
import { CNSS_PREETABLI_MAX_BYTES, parsePreetabli, payrollCnssMonth, payrollCnssPreetabliImport, planBds, preetabliTextOf, z } from '@erp/contract';
import type { FastifyInstance } from 'fastify';
import type { DbPool } from '../db.js';
import { ApiError } from '../errors.js';
import { runOp, type SessionResolver } from '../executor.js';
import { sessionToken, type WebCookies } from '../http.js';
import { INTERNAL_REGISTRY, REGISTRY } from '../registry/index.js';

export interface CnssRouteDeps {
  pool: DbPool;
  sessions: SessionResolver;
  now: () => Date;
  cookies: WebCookies;
  ipMax: number;
}

const BdsBody = z.strictObject({
  year: z.number().int().min(2000).max(2100),
  month: z.number().int().min(1).max(12),
  afConfirmed: z.boolean().optional(),
});
const UploadQuery = z.strictObject({
  year: z.coerce.number().int().min(2000).max(2100),
  month: z.coerce.number().int().min(1).max(12),
  event: z.uuid(),
  name: z.string().trim().min(1).max(200),
});

/** The file's bytes: one byte per character (the préétabli's own bytes go back unchanged). */
export function bdsBytes(content: string): Buffer {
  return Buffer.from(content, 'latin1');
}

export function registerCnssRoutes(app: FastifyInstance, deps: CnssRouteDeps): void {
  const exec = { pool: deps.pool, sessions: deps.sessions, now: deps.now };
  const get = (name: string, internal = false) => {
    const e = internal ? INTERNAL_REGISTRY.get(name) : REGISTRY.get(name);
    if (!e) throw new Error(`${name} missing`);
    return e;
  };
  const ops = { month: get('payroll.cnss_month'), import: get('payroll.cnss_preetabli_import', true), record: get('payroll.cnss_bds_record', true) };
  const limits = { config: { rateLimit: { max: deps.ipMax, timeWindow: 60_000 } } };

  app.post('/v1/payroll/cnss/bds', limits, async (req, reply) => {
    const token = sessionToken(req, deps.cookies);
    if (!token) throw new ApiError(401, 'no_session');
    const body = BdsBody.safeParse(req.body);
    if (!body.success) throw new ApiError(400, 'invalid_input');
    const { year, month, afConfirmed } = body.data;
    const data = payrollCnssMonth.output.parse(await runOp(exec, ops.month, token, { year, month }));
    const plan = planBds({ ...data, afConfirmed: afConfirmed === true });
    if (plan.content === null || plan.fileName === null || data.preetabli === null) throw new ApiError(409, 'cnss_bds_refused');
    const bytes = bdsBytes(plan.content);
    await runOp(exec, ops.record, token, {
      year, month, preetabliId: data.preetabli.id, fileName: plan.fileName, fileSha256: createHash('sha256').update(bytes).digest('hex'),
      bytes: bytes.length,
    });
    return reply
      .header('Cache-Control', 'private, no-store')
      .header('X-Content-Type-Options', 'nosniff')
      .header('Content-Disposition', `attachment; filename="${plan.fileName}"`)
      .type('text/plain; charset=iso-8859-1')
      .send(bytes);
  });

  // Its own scope: only raw bytes are read here, with the larger limit.
  void app.register(async (scope) => {
    scope.addContentTypeParser('application/octet-stream', { parseAs: 'buffer', bodyLimit: CNSS_PREETABLI_MAX_BYTES },
      (_req, bytes, done) => done(null, bytes));
    scope.post('/v1/payroll/cnss/preetabli', { ...limits, bodyLimit: CNSS_PREETABLI_MAX_BYTES }, async (req) => {
      const token = sessionToken(req, deps.cookies);
      if (!token) throw new ApiError(401, 'no_session');
      const query = UploadQuery.safeParse(req.query);
      if (!query.success) throw new ApiError(400, 'invalid_input');
      if (!Buffer.isBuffer(req.body) || req.body.length === 0) throw new ApiError(400, 'invalid_input');
      const parsed = parsePreetabli(preetabliTextOf(req.body));
      if (!parsed.ok) throw new ApiError(400, 'cnss_preetabli_invalid');
      const input = payrollCnssPreetabliImport.input.safeParse({
        clientEventId: query.data.event, year: query.data.year, month: query.data.month, fileName: query.data.name,
        fileSha256: createHash('sha256').update(req.body).digest('hex'), lines: parsed.value.lines,
      });
      if (!input.success) throw new ApiError(400, 'cnss_preetabli_invalid');
      const data = await runOp(exec, ops.import, token, input.data);
      return { data };
    });
  });
}
