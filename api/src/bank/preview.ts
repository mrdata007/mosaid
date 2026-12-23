import { createHash } from 'node:crypto';
import { FILE_MAX_BYTES, type bankStatementPreview, type bankStatementRefusal, type z } from '@erp/contract';
import type { FastifyInstance, FastifyRequest, FastifyReply } from 'fastify';
import { ApiError, mapDbError } from '../errors.js';
import { enterAsCaller, inTransaction, runOp, type ExecDeps } from '../executor.js';
import type { RegistryEntry } from '../op-registry.js';
import { sniffMime } from '../files/sniff.js';
import { sessionToken, type WebCookies } from '../http.js';
import { ImportFileError } from '../imports/parse.js';
import { fileErrorStatus } from '../imports/routes.js';
import { readStatementPdf } from './statement-pdf.js';
import { readStatementFile, StatementRefusal } from './statement.js';

interface PreviewDeps extends ExecDeps {
  cookies: WebCookies;
  uploadIpMax: number;
}

const previewGate = { name: 'bank_statements.preview', shop: false, stepUp: false };

// Keep the accounting cue when dropping a RIB, so SQL can still route the line.
function previewLabel(label: string): string {
  const digits = label.normalize('NFKC').replace(/[٠-٩۰-۹]/g, d => String(d.charCodeAt(0) % 16));
  const iban = /\b[A-Z]{2}[0-9]{2}(?:[A-Z0-9]{11,30}|(?:[ -][A-Z0-9]{4}){2}[ -][A-Z0-9]{3}(?:[ -]?[A-Z0-9]){0,19})\b/;
  const labelled = /\b(?:compte|rib|iban)\b[\s#:.-]*(?:n[°º]\s*)?[0-9](?:[ .-]?[0-9]){9,}/i;
  const rib = /\p{Nd}(?:[^\p{L}\p{N}]*\p{Nd}){23}/u;
  if (!iban.test(digits) && !labelled.test(digits) && !rib.test(digits)) return label;
  const folded = label.normalize('NFD').replace(/\p{M}/gu, '');
  const cue = folded.match(/\b(frais|commissions?|agios|cnss|impots?|taxes?|escompte|tva|timbre|dgi|remboursement\s+(?:de\s+)?pret|ech\s+pret|echeance\s+(?:de\s+)?(?:pret|credit|emprunt))\b/i);
  return cue ? cue[0] + ' Virement — masqué' : 'Virement — masqué';
}

/** A cell of the file repeated in a message: an account number masked first, then cut (a number cut in two would escape the mask). */
function shown(text: string): string {
  const masked = previewLabel(text);
  return masked.length > 80 ? masked.slice(0, 79) + '…' : masked;
}
const MAX_ISSUES = 20;

/** Preview belongs only to the authorized uploader. The database repeats the machine
 * checks on import. An original file must never enter the general import-job table. */
export function registerBankPreview(app: FastifyInstance, deps: PreviewDeps, gridEntry?: RegistryEntry) {
  async function authorize(req: FastifyRequest, reply: FastifyReply) {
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
  }

  // The common JSON route is capped at 64 KiB. Only a bank importer may send a larger grid.
  if (gridEntry) {
    app.post('/v1/op/bank_statements.grid', {
      bodyLimit: FILE_MAX_BYTES, onRequest: authorize,
      config: { rateLimit: { max: deps.uploadIpMax, timeWindow: 60_000 } },
    }, async (req, reply) => {
      const input = gridEntry.op.input.safeParse(req.body);
      if (!input.success) return reply.code(400).send({ code: 'invalid_input' });
      const data = await runOp(deps, gridEntry, sessionToken(req, deps.cookies)!, input.data);
      return { data };
    });
  }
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
      onRequest: authorize,
    }, async (req, reply) => {
      if (!Buffer.isBuffer(req.body)) return reply.code(400).send({ code: 'unsupported_type' });
      try {
        const read = sniffMime(req.body) === 'application/pdf' ? readStatementPdf : readStatementFile;
        const { lines, skipped, unread } = await read(req.body);
        return {
          fileSha256: createHash('sha256').update(req.body).digest('hex'),
          rows: lines.map(line => [
            line.date,
            previewLabel(line.label),
            line.amount.toString(), line.balance?.toString() ?? null,
          ]),
          ...(skipped.length ? { skipped: skipped.map(line => ({ ...line, text: shown(line.text) })) } : {}),
          ...(unread ? { unread: unread.map(part => ({ ...part, name: shown(part.name) })) } : {}),
        } satisfies z.input<typeof bankStatementPreview>;
      } catch (err) {
        if (err instanceof StatementRefusal) {
          const issues = err.issues.slice(0, MAX_ISSUES).map(issue => ({ ...issue, value: shown(issue.value) }));
          return reply.code(400).send({ code: 'invalid_input', issues, count: err.issues.length } satisfies z.input<typeof bankStatementRefusal> & { code: string });
        }
        if (err instanceof ImportFileError) return reply.code(fileErrorStatus(err.code)).send({ code: err.code });
        throw err;
      }
    });
  });
}
