// POST /v1/files?id=<uuid>&kind=<catalog|material|document>  (body = the file bytes)
// GET  /v1/files/:id
// Upload: session check -> size (Fastify bodyLimit, 413) -> type from the bytes (invalid_file) ->
// bytes written under a temporary name -> row registered AS THE CALLER (app.register_file:
// idempotent on the id; same id with other bytes -> invalid_event) -> renamed to
// <company_id>/<file_id>. Any failure discards the temporary file.
// Download: the row is read AS THE CALLER (RLS: company, and documents only with the document
// permissions), so another company's file or a document asked by a shop phone is a plain 404.
// Raw bytes rather than multipart: no extra parser or dependency; the phone sends the file as the
// body (the plan named @fastify/multipart — deviation reported, see the commit).
import { createHash } from 'node:crypto';
import { FILE_MAX_BYTES, FileParams, FileUploadQuery } from '@erp/contract';
import type { FastifyInstance } from 'fastify';
import type { DbPool } from '../db.js';
import { ApiError } from '../errors.js';
import { runOp, type SessionResolver } from '../executor.js';
import { bearerToken } from '../http.js';
import { INTERNAL_REGISTRY } from '../registry/index.js';
import { sniffMime } from './sniff.js';
import type { FileStore } from './store.js';

export interface FileDeps {
  pool: DbPool;
  sessions: SessionResolver;
  now: () => Date;
  files: FileStore;
}

export function registerFileRoutes(app: FastifyInstance, deps: FileDeps): void {
  const registerEntry = INTERNAL_REGISTRY.get('files.register');
  const getEntry = INTERNAL_REGISTRY.get('files.get');
  if (!registerEntry || !getEntry) throw new Error('files ops missing');
  const exec = { pool: deps.pool, sessions: deps.sessions, now: deps.now };

  // Every body of this scope arrives as raw bytes, whatever its Content-Type. [Docs: fastify.dev
  // Reference/ContentTypeParser "Catch-All", Fastify 5.12.8 docs/Reference/ContentTypeParser.md]
  // No bearer token -> 401 before a single body byte is read.
  app.addHook('onRequest', async (req, reply) => {
    if (!bearerToken(req.headers.authorization)) return reply.code(401).send({ code: 'no_session' });
  });
  app.removeAllContentTypeParsers();
  app.addContentTypeParser('*', { parseAs: 'buffer', bodyLimit: FILE_MAX_BYTES }, (_req, body, done) => done(null, body));

  app.post('/v1/files', { bodyLimit: FILE_MAX_BYTES }, async (req, reply) => {
    const token = bearerToken(req.headers.authorization);
    if (!token) return reply.code(401).send({ code: 'no_session' });
    const q = FileUploadQuery.safeParse(req.query ?? {});
    if (!q.success) return reply.code(400).send({ code: 'invalid_input' });
    const data = req.body;
    if (!Buffer.isBuffer(data) || data.length === 0) throw new ApiError(400, 'invalid_file');
    const mime = sniffMime(data);
    if (!mime || (mime === 'application/pdf' && q.data.kind !== 'document')) throw new ApiError(400, 'invalid_file');
    const sha256 = createHash('sha256').update(data).digest('hex');

    const staged = await deps.files.stage(data);
    try {
      const row = (await runOp(exec, registerEntry, token, { id: q.data.id, kind: q.data.kind, mime, bytes: data.length, sha256 })) as {
        id: string;
        companyId: string;
      };
      await staged.commit(row.companyId, row.id);
    } catch (e) {
      await staged.discard();
      throw e;
    }
    return { id: q.data.id, mime, bytes: data.length };
  });

  app.get('/v1/files/:id', async (req, reply) => {
    const token = bearerToken(req.headers.authorization);
    if (!token) return reply.code(401).send({ code: 'no_session' });
    const p = FileParams.safeParse(req.params);
    if (!p.success) return reply.code(400).send({ code: 'invalid_input' });
    const row = (await runOp(exec, getEntry, token, { id: p.data.id })) as { companyId: string; mime: string; bytes: number } | null;
    if (!row) return reply.code(404).send({ code: 'not_found' });
    const stream = await deps.files.get(row.companyId, p.data.id);
    if (!stream) return reply.code(404).send({ code: 'not_found' });
    return reply
      .header('content-type', row.mime)
      .header('content-length', String(row.bytes))
      .header('cache-control', 'private, max-age=31536000, immutable')
      .header('x-content-type-options', 'nosniff')
      .send(stream);
  });
}
