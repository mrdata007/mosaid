// Import routes (plan 2026-11-19 D3, D5, §5). Every answer of these scopes carries a sandbox CSP,
// nosniff and no-store (job data may hold personal values); downloads leave as attachments.
//
// POST /v1/imports?id=<uuid>&target=<key>&name=<file name>   (body = the file bytes)
//   Per-IP limit -> no session -> 401, BEFORE a body byte is read -> the target is known (404) ->
//   imports.precheck as the caller: shop phone 403, data.import 403, plan not full 403
//   account_read_only / account_blocked, pack target while off 403 pack_off, limits 409
//   quota_exceeded — all still before the body -> 5 MB (413 at once on Content-Length, else while
//   reading) -> parseUpload (type from the bytes; refusals 400 { code }, 413 too_large, 429
//   parser_busy) -> staged as the caller (imports.stage + stage_rows, one transaction) -> the bytes are
//   dropped. Same id + same file again: the same job. `&repick=1` (0222, with sheet= / headerRow=): the same
//   file read again on the caller's existing unrun job, every file check run again, then re-staged in place
//   (imports.restage: same file hash, else 400 invalid_event; no new job, so no upload of the day used).
// POST /v1/imports/:id/check  { fromRow }               one dry-run chunk (engine.checkChunk)
// POST /v1/imports/:id/run    { fromRow, mappingHash }  one run chunk, fresh PIN (401 pin_required)
// GET  /v1/imports/:id/report                           .xlsx of the refused lines only (cells as typed + reason)
// GET  /v1/imports/templates/:target                    .xlsx model of the target
// Another company's job, another person's, a hidden pack job: 404 everywhere (the database).
import {
  FILE_MAX_BYTES,
  fold,
  ImportCheckBody,
  ImportJobParams,
  ImportRunBody,
  ImportTemplateParams,
  ImportUploadQuery,
  ImportUploadReparse,
  importMessage,
  isFormulaNoValue,
  visibleTargets,
  type ImportFileErrorCode,
} from '@erp/contract';
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import type { DbPool } from '../db.js';
import { ApiError } from '../errors.js';
import { inTransaction, runBatch, type SessionResolver } from '../executor.js';
import { sessionToken, type WebCookies } from '../http.js';
import type { RegistryEntry } from '../op-registry.js';
import { REGISTRY } from '../registry/index.js';
import { batchAllow, checkChunk, IMPORT_GATES, precheckUpload, reportLines, runChunk, stageUpload, targetOf, type EngineDeps } from './engine.js';
import { ImportFileError, parseUpload } from './parse.js';
import type { AnyImportTarget } from './targets/types.js';
import { writeXlsx, type WriteCell } from './xlsx-write.js';

export interface ImportRouteDeps {
  pool: DbPool;
  sessions: SessionResolver;
  now: () => Date;
  cookies: WebCookies;
  /** The public ops the targets' steps and lookups may name (the server's registry). */
  registry: ReadonlyMap<string, RegistryEntry>;
  targets: ReadonlyMap<string, AnyImportTarget>;
  /** Per IP and minute: uploads, and the other import requests. */
  uploadIpMax: number;
  readIpMax: number;
}

const XLSX_MIME = 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';
/** The upload's query: the job, plus the person's "read again" choices (BUG-1 header line, BUG-2 sheet). */
const UploadQuery = ImportUploadQuery.extend(ImportUploadReparse.shape);
const tooLarge = (): Error => Object.assign(new Error('too_large'), { statusCode: 413 });

/** HTTP status of a refused file (D3): 413 too large, 429 parser busy, else 400. */
export function fileErrorStatus(code: ImportFileErrorCode): number {
  if (code === 'too_large') return 413;
  if (code === 'parser_busy') return 429;
  return 400;
}

async function readAll(stream: AsyncIterable<Uint8Array>, max: number): Promise<Buffer> {
  const parts: Buffer[] = [];
  let n = 0;
  // By hand (not for-await): stopping at the limit leaves the request stream alone, so the 413 answer
  // still reaches the client (as files/routes.ts).
  const it = stream[Symbol.asyncIterator]();
  for (;;) {
    const next = await it.next();
    if (next.done) return Buffer.concat(parts);
    n += next.value.length;
    if (n > max) throw tooLarge();
    parts.push(Buffer.from(next.value));
  }
}

/** RFC 6266 / 5987 attachment header for a name we built ourselves. */
function attachment(name: string): string {
  const clean = name.replace(/[\u0000-\u001f\u007f"\\/:*?<>|]/g, '_').slice(0, 190);
  const ascii = clean.replace(/[^\x20-\x7e]/g, '_');
  return `attachment; filename="${ascii}"; filename*=UTF-8''${encodeURIComponent(clean)}`;
}

function sendXlsx(reply: FastifyReply, name: string, bytes: Buffer) {
  return reply
    .header('content-type', XLSX_MIME)
    .header('content-length', String(bytes.length))
    .header('content-disposition', attachment(name))
    .header('cross-origin-resource-policy', 'same-origin')
    .send(bytes);
}

/** Every message of a line, the error (or first warning) first, then the other warnings: "a ; b". */
export function lineMessages(l: { code: string | null; params: Record<string, string | number | null> | null; warnings: { code: string; params?: Record<string, string | number | null> | null }[] }, language = 'fr'): string {
  const out: string[] = [];
  if (l.code) out.push(importMessage(l.code, l.params ?? {}, language));
  l.warnings.forEach((w, i) => {
    if (i === 0 && w.code === l.code) return;
    out.push(importMessage(w.code, w.params ?? {}, language));
  });
  return out.join(' ; ');
}

/** "modele-factures-clients-impayees-d-ouverture.xlsx": the target's French name, plain ASCII. */
export function templateFileName(labelFr: string): string {
  const slug = fold(labelFr)
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 80);
  return `modele-${slug || 'import'}.xlsx`;
}

/** The last column of the refused-lines file: never a header a target maps (re-sent, it stays unused). */
export const REASON_HEADER = 'Motif du refus (Mosaid)';

/** One line of the refused-lines file: its cells as typed, then "ligne N : why". */
export function reportRow(l: { line: number; cells: (string | number | boolean | null)[] | null; code: string | null; params: Record<string, string | number | null> | null; warnings: { code: string; params?: Record<string, string | number | null> | null }[] }, width: number, language = 'fr'): WriteCell[] {
  // a formula with no saved value went in empty (BUG-7): it goes back empty
  const cell = (c: string | number | boolean | null | undefined) => (c === undefined || isFormulaNoValue(c) ? null : c);
  return [...Array.from({ length: width }, (_, i) => cell(l.cells?.[i])), `${language === 'ar' ? 'السطر' : 'ligne'} ${l.line} : ${lineMessages(l, language)}`];
}

/** The headers every answer of the import scopes carries (downloads included). */
async function guardHeaders(_req: FastifyRequest, reply: FastifyReply, payload: unknown) {
  reply.header('content-security-policy', "sandbox; default-src 'none'");
  reply.header('x-content-type-options', 'nosniff');
  reply.header('cache-control', 'no-store');
  return payload;
}

export function registerImportRoutes(app: FastifyInstance, deps: ImportRouteDeps): void {
  const engine: EngineDeps = {
    exec: { pool: deps.pool, sessions: deps.sessions, now: deps.now },
    registry: deps.registry,
    targets: deps.targets,
    log: (fields, msg) => app.log.info(fields, msg),
  };
  const targetsEntry = REGISTRY.get('imports.targets');
  const permissionsEntry = REGISTRY.get('me.permissions');
  if (!targetsEntry || !permissionsEntry) throw new Error('import ops missing');

  // ---- upload: raw bytes, everything checked before the body -----------------------------------
  void app.register(async (scope) => {
    scope.addHook('onSend', guardHeaders);
    scope.addHook('onRequest', async (req, reply) => {
      if (!sessionToken(req, deps.cookies)) return reply.code(401).send({ code: 'no_session' });
    });
    // preParsing runs after onRequest (the rate limit included) and before the body parser.
    scope.addHook('preParsing', async (req, reply, payload) => {
      const token = sessionToken(req, deps.cookies);
      const session = token ? await inTransaction(deps.pool, (conn) => deps.sessions(conn, token)) : null;
      if (!session || !token) return reply.code(401).send({ code: 'no_session' });
      const q = UploadQuery.safeParse(req.query ?? {});
      if (!q.success) return reply.code(400).send({ code: 'invalid_input' });
      await precheckUpload(engine, token, q.data.id, q.data.target);
      return payload;
    });
    scope.removeAllContentTypeParsers();
    scope.addContentTypeParser('*', (req, payload, done) => {
      const declared = Number(req.headers['content-length']);
      if (Number.isFinite(declared) && declared > FILE_MAX_BYTES) {
        done(tooLarge(), undefined);
        return;
      }
      readAll(payload, FILE_MAX_BYTES).then(
        (b) => done(null, b),
        (e: Error) => done(e, undefined),
      );
    });

    scope.post('/v1/imports', { config: { rateLimit: { max: deps.uploadIpMax, timeWindow: 60_000 } } }, async (req, reply) => {
      const token = sessionToken(req, deps.cookies);
      if (!token) return reply.code(401).send({ code: 'no_session' });
      const q = UploadQuery.safeParse(req.query ?? {});
      if (!q.success) return reply.code(400).send({ code: 'invalid_input' });
      const bytes = req.body;
      if (!Buffer.isBuffer(bytes) || bytes.length === 0) return reply.code(400).send({ code: 'empty_file' });
      const target = targetOf(engine, q.data.target);
      let sheet;
      try {
        sheet = await parseUpload(bytes, {
          maxRows: target.meta.maxRows,
          preferSheet: q.data.sheet,
          headerRow: q.data.headerRow,
          headerFields: target.meta.fields.map((f) => ({ key: f.key, aliases: [f.labelFr, ...(f.labelAr ? [f.labelAr] : []), ...f.aliases] })),
          ownFiles: true,
        });
      } catch (e) {
        if (!(e instanceof ImportFileError)) throw e;
        req.log.info({ jobId: q.data.id, target: q.data.target, refused: e.code }, 'import_file_refused');
        // params say where (cell_too_long: line, column header, max), never a cell value
        return reply.code(fileErrorStatus(e.code)).send(e.params ? { code: e.code, params: e.params } : { code: e.code });
      }
      const answer = await stageUpload(engine, token, { id: q.data.id, target: q.data.target, name: q.data.name, repick: q.data.repick === '1' }, bytes, sheet);
      return { ...answer, sheets: sheet.sheets, headerRow: sheet.headerRow, headerChoices: sheet.headerChoices, hiddenColumns: sheet.hiddenColumns };
    });
  });

  // ---- chunks and downloads: small JSON bodies ---------------------------------------------------
  void app.register(async (scope) => {
    scope.addHook('onSend', guardHeaders);
    const limit = { config: { rateLimit: { max: deps.readIpMax, timeWindow: 60_000 } } };

    scope.post<{ Params: { id: string } }>('/v1/imports/:id/check', limit, async (req, reply) => {
      const token = sessionToken(req, deps.cookies);
      if (!token) return reply.code(401).send({ code: 'no_session' });
      const p = ImportJobParams.safeParse(req.params);
      const b = ImportCheckBody.safeParse(req.body ?? {});
      if (!p.success || !b.success) return reply.code(400).send({ code: 'invalid_input' });
      return checkChunk(engine, token, p.data.id, b.data.fromRow);
    });

    scope.post<{ Params: { id: string } }>('/v1/imports/:id/run', limit, async (req, reply) => {
      const token = sessionToken(req, deps.cookies);
      if (!token) return reply.code(401).send({ code: 'no_session' });
      const p = ImportJobParams.safeParse(req.params);
      const b = ImportRunBody.safeParse(req.body ?? {});
      if (!p.success || !b.success) return reply.code(400).send({ code: 'invalid_input' });
      return runChunk(engine, token, p.data.id, b.data.fromRow, b.data.mappingHash);
    });

    scope.get<{ Params: { id: string }; Querystring: { lang?: string } }>('/v1/imports/:id/report', limit, async (req, reply) => {
      const token = sessionToken(req, deps.cookies);
      if (!token) return reply.code(401).send({ code: 'no_session' });
      const p = ImportJobParams.safeParse(req.params);
      if (!p.success) return reply.code(400).send({ code: 'invalid_input' });
      const r = await reportLines(engine, token, p.data.id);
      const width = r.headers.length;
      // the refused lines only, the file's own (mapped) columns in its order, then why: fix and send again
      const ar = req.query.lang === 'ar';
      const rows: WriteCell[][] = [[...r.headers, ar ? 'سبب الرفض (موساعد)' : REASON_HEADER], ...r.lines.map((l) => reportRow(l, width, ar ? 'ar' : 'fr'))];
      const base = r.fileName.replace(/\.[A-Za-z0-9]{1,5}$/, '');
      // BUG-006: an Arabic screen gets an Arabic file name and sheet name (the browser reads filename*)
      return sendXlsx(
        reply,
        `${ar ? 'الأسطر-المرفوضة' : 'lignes-refusees'}-${base}.xlsx`,
        writeXlsx([{ name: ar ? 'الأسطر المرفوضة' : 'Lignes refusées', rows, textColumns: Array.from({ length: width }, (_, i) => i) }]),
      );
    });

    scope.get<{ Params: { target: string } }>('/v1/imports/templates/:target', limit, async (req, reply) => {
      const token = sessionToken(req, deps.cookies);
      if (!token) return reply.code(401).send({ code: 'no_session' });
      const p = ImportTemplateParams.safeParse(req.params);
      if (!p.success) return reply.code(400).send({ code: 'invalid_input' });
      const target = targetOf(engine, p.data.target);
      // as the caller: data.import (imports.targets), pack gate on the target, the fields he may see
      const meta = await runBatch(
        engine.exec,
        token,
        IMPORT_GATES.read,
        { target: p.data.target },
        async (tx) => {
          await tx.run(targetsEntry, {});
          const permissions = new Set((await tx.run(permissionsEntry, {})) as string[]);
          return visibleTargets([target.meta], permissions, true)[0];
        },
        { commit: false, allowEntry: batchAllow(engine) },
      );
      if (!meta) throw new ApiError(403, 'forbidden_role');
      const textColumns = meta.fields.flatMap((f, i) => (f.pii || ['ice', 'phone', 'code', 'text'].includes(f.kind) ? [i] : []));
      const help: WriteCell[][] = [
        ['Colonne', 'Obligatoire', 'Aide', 'Exemple'],
        ...meta.fields.map((f) => [f.labelFr, f.required ? 'oui' : 'non', f.help ?? '', f.example]),
      ];
      return sendXlsx(
        reply,
        templateFileName(meta.labelFr),
        writeXlsx([
          { name: 'Modèle', rows: [meta.fields.map((f) => f.labelFr), meta.fields.map((f) => f.example)], textColumns },
          { name: 'Aide', rows: help },
        ]),
      );
    });
  });
}
