import { FILE_MAX_BYTES } from '@erp/contract';
import type { FastifyInstance } from 'fastify';
import { ApiError, mapDbError } from '../errors.js';
import { enterAsCaller, inTransaction, type ExecDeps } from '../executor.js';
import { sessionToken, type WebCookies } from '../http.js';
import { ImportFileError } from '../imports/parse.js';
import { fileErrorStatus } from '../imports/routes.js';
import { readStatement } from './statement.js';

interface PreviewDeps extends ExecDeps {
  cookies: WebCookies;
  uploadIpMax: number;
}

const previewGate = { name: 'bank_statements.preview', shop: false, stepUp: false };

/** Preview belongs only to the authorized uploader. The database repeats the machine
 * checks on import. An original file must never enter the general import-job table. */
export function registerBankPreview(app: FastifyInstance, deps: PreviewDeps) {
  void app.register(async scope => {
    scope.removeAllContentTypeParsers();
    scope.addContentTypeParser('application/octet-stream', { parseAs: 'buffer', bodyLimit: FILE_MAX_BYTES },
      (_request, bytes, done) => done(null, bytes));
    scope.addHook('onSend', async (_req, reply, payload) => {
      reply.header('cache-control', 'no-store');
      reply.header('x-content-type-options', 'nosniff');
      reply.header('content-security-policy', "sandbox; default-src 'none'");
      return payload;
    });
    scope.post('/v1/bank/statements/preview', {
      config: { rateLimit: { max: deps.uploadIpMax, timeWindow: 60_000 } },
      bodyLimit: FILE_MAX_BYTES,
      async onRequest(req, reply) {
        const token = sessionToken(req, deps.cookies);
        if (!token) return reply.code(401).send({ code: 'no_session' });
        try {
          await inTransaction(deps.pool, async conn => {
            await enterAsCaller(conn, deps, token, previewGate, undefined, { requireFullPlan: true });
            await conn.query("SELECT app.require_permission('bank.import')");
          });
        } catch (err) {
          const mapped = err instanceof ApiError ? err : mapDbError(err);
          if (mapped) return reply.code(mapped.status).send({ code: mapped.code });
          throw err;
        }
      },
    }, async (req, reply) => {
      if (!Buffer.isBuffer(req.body)) return reply.code(400).send({ code: 'unsupported_type' });
      try {
        const lines = await readStatement(req.body);
        return {
          rows: lines.map(line => [
            line.date,
            // Conservative for separated and Arabic-Indic digits. Even the uploader
            // sees only the redaction in the preview of an account-number-like row.
            (line.label.match(/\p{Nd}/gu)?.length ?? 0) >= 24 ? 'Virement — masqué' : line.label,
            line.amount.toString(), line.balance?.toString() ?? null,
          ])
        };
      } catch (err) {
        if (err instanceof ImportFileError) return reply.code(fileErrorStatus(err.code)).send({ code: err.code });
        throw err;
      }
    });
  });
}
