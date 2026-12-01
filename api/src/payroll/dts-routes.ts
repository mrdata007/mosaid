// Payroll C11: the annual salary declaration file (DGI état 9421, Simpl-IR EDI v5.1), streamed to the caller (never
// stored, no file id):
//   POST /v1/payroll/dts/file  { year, format: zip | xml }  -> application/zip (one XML at its root) | application/xml
// The year is read AS THE CALLER through the registry op payroll.dts_year, so the executor applies the payroll switch and
// AI wall (app.require_payroll_enabled), the right (payroll.declare) and the company. Anything missing -> 409
// dts_incomplete (the screen lists each item from the same op). The XML is checked against Mosaid's structural schema
// before it leaves (a failure is a Mosaid bug: 500). Mosaid never sends anything to the DGI: the user uploads the file.
// A human route only: never marked as an AI channel (api/test/payroll-model-scan.test.ts).
import { DtsFileBody, DtsYear, DTS_FILE_PATH, dtsFileName } from '@erp/contract';
import type { FastifyInstance, FastifyReply } from 'fastify';
import type { DbPool } from '../db.js';
import { ApiError } from '../errors.js';
import { runOp, type SessionResolver } from '../executor.js';
import { zip } from '../export/zip.js';
import { sessionToken, type WebCookies } from '../http.js';
import { REGISTRY } from '../registry/index.js';
import { dtsXml, validateDtsStructure } from './dts-xml.js';

export interface DtsRouteDeps {
  pool: DbPool;
  sessions: SessionResolver;
  now: () => Date;
  cookies: WebCookies;
  ipMax: number;
}

export function registerDtsRoutes(app: FastifyInstance, deps: DtsRouteDeps): void {
  const exec = { pool: deps.pool, sessions: deps.sessions, now: deps.now };
  const year = REGISTRY.get('payroll.dts_year');
  if (!year) throw new Error('payroll.dts_year missing');
  const send = (reply: FastifyReply, body: Buffer | string, type: string, name: string) =>
    reply
      .header('Cache-Control', 'private, no-store')
      .header('X-Content-Type-Options', 'nosniff')
      .header('Content-Disposition', `attachment; filename="${name}"`)
      .type(type)
      .send(body);

  app.post(DTS_FILE_PATH, { config: { rateLimit: { max: deps.ipMax, timeWindow: 60_000 } } }, async (req, reply) => {
    const token = sessionToken(req, deps.cookies);
    if (!token) throw new ApiError(401, 'no_session');
    const body = DtsFileBody.safeParse(req.body ?? {});
    if (!body.success) throw new ApiError(400, 'invalid_input');
    const y = DtsYear.parse(await runOp(exec, year, token, { year: body.data.year }));
    if (y.missing.length > 0 || !y.declarant.taxId) throw new ApiError(409, 'dts_incomplete');
    const xml = dtsXml(y);
    const check = await validateDtsStructure(xml);
    if (!check.valid) throw new Error('dts_structure_invalid');
    const xmlName = dtsFileName(y.declarant.taxId, y.year, 'xml');
    if (body.data.format === 'xml') return send(reply, xml, 'application/xml; charset=utf-8', xmlName);
    return send(reply, await zip([{ name: xmlName, data: xml }]), 'application/zip', dtsFileName(y.declarant.taxId, y.year, 'zip'));
  });
}
