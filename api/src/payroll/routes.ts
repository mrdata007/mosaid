import { PayTransferFileRequest, z } from '@erp/contract';
import type { FastifyInstance } from 'fastify';
import { ApiError, mapDbError } from '../errors.js';
import { runOp, type ExecDeps } from '../executor.js';
import { sessionToken, type WebCookies } from '../http.js';
import type { FileStore } from '../files/store.js';
import { loadLetterhead } from '../pdf/letterhead-load.js';
import { renderAdvanceReceiptPdf, type AdvanceReceiptData } from '../pdf/advance-receipt.js';
import { INTERNAL_REGISTRY, REGISTRY } from '../registry/index.js';
import {
  buildSalaryCsvFile,
  buildSimt34File,
  validateAndUnsealTransferData,
  type RawTransferData,
} from './bank-file.js';

type Deps = ExecDeps & { cookies: WebCookies; ipMax: number; files: FileStore };

const RunParams = z.strictObject({ id: z.uuid() });
const AdvanceParams = z.strictObject({ id: z.uuid() });

/** Non-AI HTTP routes for sensitive payroll downloads (SIMT 34 / CSV salary bank files, advance receipt PDF). */
export function registerPayrollRoutes(app: FastifyInstance, deps: Deps): void {
  const transferDataOp = INTERNAL_REGISTRY.get('payroll._transfer_data')!;
  const batchRecordOp = INTERNAL_REGISTRY.get('payroll._transfer_batch_record')!;
  const advanceGetOp = REGISTRY.get('payroll.advance_get')!;

  app.post(
    '/v1/payroll/runs/:id/transfer-file',
    { config: { rateLimit: { max: deps.ipMax, timeWindow: 60_000 } } },
    async (req, reply) => {
      const token = sessionToken(req, deps.cookies);
      if (!token) return reply.code(401).send({ code: 'no_session' });

      const params = RunParams.safeParse(req.params);
      const body = PayTransferFileRequest.safeParse(req.body);
      if (!params.success || !body.success) {
        return reply.code(400).send({ code: 'invalid_input' });
      }

      const raw = (await runOp(deps, transferDataOp, token, {
        runId: params.data.id,
        bankAccountId: body.data.bankAccountId ?? null,
      }, { renewStepUp: false })) as RawTransferData | null;
      if (!raw) throw new ApiError(404, 'not_found');

      const serverToday = deps.now().toISOString().slice(0, 10);
      if (body.data.executionDate && body.data.executionDate < serverToday) {
        throw new ApiError(400, 'invalid_date');
      }

      const validated = await validateAndUnsealTransferData(
        raw,
        deps.filesMasterKey ?? null,
        body.data.executionDate,
      );

      const generated = body.data.format === 'simt34'
        ? buildSimt34File(validated, deps.now())
        : buildSalaryCsvFile(validated, body.data.csv);

      try {
        await runOp(deps, batchRecordOp, token, {
          runId: params.data.id,
          format: body.data.format,
          bankAccountId: validated.emitterBankAccountId,
          beneficiaryCount: generated.beneficiaryCount,
          totalCentimes: generated.totalCentimes,
          fileName: generated.fileName,
          sha256: generated.sha256,
          config: body.data.format === 'csv' ? (body.data.csv ?? {}) : { executionDate: validated.executionDate },
          confirmReissue: body.data.confirmReissue ?? false,
        });
      } catch (err) {
        const mapped = mapDbError(err, req.headers['accept-language']);
        if (mapped?.code === 'transfer_exists') {
          const [lastBatchDate, totalRaw] = (mapped.detail ?? '').split('|');
          const lastBatchTotalCentimes = totalRaw && /^[0-9]+$/.test(totalRaw) ? Number(totalRaw) : undefined;
          return reply.code(409).send({
            code: 'transfer_exists',
            ...(mapped.detail ? { detail: mapped.detail } : {}),
            ...(lastBatchDate ? { lastBatchDate } : {}),
            ...(lastBatchTotalCentimes !== undefined ? { lastBatchTotalCentimes } : {}),
          });
        }
        throw err;
      }

      return reply
        .header('Cache-Control', 'private, no-store')
        .header('X-Content-Type-Options', 'nosniff')
        .header('X-Content-Sha256', generated.sha256)
        .header('Content-Disposition', `attachment; filename="${generated.fileName}"`)
        .type(generated.mimeType)
        .send(generated.content);
    },
  );

  app.post(
    '/v1/payroll/advances/:id/pdf',
    { config: { rateLimit: { max: deps.ipMax, timeWindow: 60_000 } } },
    async (req, reply) => {
      const token = sessionToken(req, deps.cookies);
      if (!token) return reply.code(401).send({ code: 'no_session' });

      const params = AdvanceParams.safeParse(req.params);
      if (!params.success) return reply.code(400).send({ code: 'invalid_input' });

      const detail = (await runOp(deps, advanceGetOp, token, {
        advanceId: params.data.id,
      })) as AdvanceReceiptData | null;
      if (!detail) return reply.code(404).send({ code: 'not_found' });

      const bytes = await renderAdvanceReceiptPdf(detail, await loadLetterhead(deps, token));
      return reply
        .header('Cache-Control', 'private, no-store')
        .header('X-Content-Type-Options', 'nosniff')
        .header('Content-Disposition', `attachment; filename="recu-${detail.displayNumber}.pdf"`)
        .type('application/pdf')
        .send(bytes);
    },
  );
}
