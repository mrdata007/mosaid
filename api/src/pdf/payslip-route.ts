// Payroll C7: POST /v1/payroll/payslips/:id/pdf  { paidOn? } -> { fileName, pdfBase64, bytes }.
// The payslip is read AS THE CALLER through payroll.payslip_print (payroll.view, company switch, AI wall in the
// executor and in the database), then drawn by renderPayslip. The PDF is answered in the response and never stored:
// no file row, no Drive document, nothing a file purge, a connector or a reader queue could reach (0976). No PIN
// (spec §5.4). A read-only (expired trial) company may still print: the first print freezes the mentions, the one
// write this route needs (allowWriteWhenReadOnly, as the invoice PDF's file registration).
import { PayslipDocument, PayslipPdfBody, PayslipPdfParams } from '@erp/contract';
import type { FastifyInstance } from 'fastify';
import type { DbPool } from '../db.js';
import { ApiError } from '../errors.js';
import { runOp, type SessionResolver } from '../executor.js';
import { sessionToken, type WebCookies } from '../http.js';
import { REGISTRY } from '../registry/index.js';
import { PayslipIncomplete, payslipFileName, renderPayslipStatement } from './payslip.js';

export interface PayslipPdfDeps {
  pool: DbPool;
  sessions: SessionResolver;
  now: () => Date;
  cookies: WebCookies;
  ipMax: number;
}

export const PAYSLIP_PDF_PATH = '/v1/payroll/payslips/:id/pdf';

export function registerPayslipPdfRoute(app: FastifyInstance, deps: PayslipPdfDeps): void {
  const exec = { pool: deps.pool, sessions: deps.sessions, now: deps.now };
  const print = REGISTRY.get('payroll.payslip_print');
  if (!print) throw new Error('payroll.payslip_print missing');

  app.post(PAYSLIP_PDF_PATH, { config: { rateLimit: { max: deps.ipMax, timeWindow: 60_000 } } }, async (req, reply) => {
    const token = sessionToken(req, deps.cookies);
    if (!token) return reply.code(401).send({ code: 'no_session' });
    const p = PayslipPdfParams.safeParse(req.params);
    const b = PayslipPdfBody.safeParse(req.body ?? {});
    if (!p.success || !b.success) return reply.code(400).send({ code: 'invalid_input' });
    const doc = PayslipDocument.parse(
      await runOp(exec, print, token, { payslipId: p.data.id, paidOn: b.data.paidOn ?? null }, { allowWriteWhenReadOnly: true }),
    );
    let bytes: Buffer;
    try {
      bytes = await renderPayslipStatement(doc);
    } catch (e) {
      // The database already refuses an incomplete payslip; this is the renderer's own guard.
      if (e instanceof PayslipIncomplete) throw new ApiError(409, 'payslip_incomplete');
      throw e;
    }
    void reply.header('Cache-Control', 'no-store');
    return { fileName: payslipFileName(doc), pdfBase64: bytes.toString('base64'), bytes: bytes.length };
  });
}
