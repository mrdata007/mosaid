// POST /v1/files?id=<uuid>&kind=<catalog|material|document|drive|face>  (body = the file bytes)
// kind face (0106): a photo like the others, readable only by its person and staff-record roles
// (files_select), served with no-store.
// GET  /v1/files/:id
// Upload: per-IP limit -> session check BEFORE the body is read (401: an unknown caller never makes
// the server read 5 MB) -> size (413 too_large: at once when Content-Length says too much, else as
// soon as the bytes pass the limit) -> type from the bytes (invalid_file) -> bytes written under a
// temporary name -> row registered AS THE CALLER (app.register_file: idempotent on the id; same id
// with other bytes -> invalid_event; over the company's daily cap or Drive quota -> quota_exceeded)
// -> renamed to <company_id>/<file_id>. Any failure discards the temporary file.
// kind drive (0064, plan 2026-11-18 §3): up to 25 MB, STREAMED (never held in memory) through the
// type check, the sha256 and AES-256-GCM (crypto.ts) to the temporary file: the plain bytes never
// touch the disk. Before a single body byte is read, the company's key is fetched as the caller
// (drive.upload; the call always attempts an INSERT, so a read-only company answers 403
// account_read_only and a blocked one 403 account_blocked here).
// Download: the row is read AS THE CALLER (RLS: company, documents only with the document
// permissions, drive files only through a visible document version), so another company's file or
// a document asked by a shop phone is a plain 404. A drive file is then opened by app.drive_open_file
// (one 'download' log line; allowed when the company is read-only, refused when blocked), decrypted
// chunk by chunk (each chunk checked before it is sent; the first one before any header), served
// inline for images / PDF and as an attachment otherwise, never cached.
// kind inbox (0115): a page for the Boîte de réception (jpeg / png / webp / pdf, 5 MB, collected like a
// photo), ENCRYPTED with the company's key (fetched as the caller: inbox.submit) before it touches the
// disk; registered by app.register_inbox_file. Download: the row as the caller (files_select: the
// uploader, who sees the item, purchases.view for the bill / receipt it became), then the wrapped key
// from app.inbox_open_file, decrypted like a Drive file, never cached.
// kind chat (1628): a photo or a PDF of Messages, the same way as inbox, with the app.team_chat_* functions.
// Raw bytes rather than multipart: no extra parser or dependency; the phone sends the file as the
// body (the plan named @fastify/multipart — deviation reported, see the commit).
import { createHash, randomUUID } from 'node:crypto';
import { Readable } from 'node:stream';
import { CheckPhotoParams, DRIVE_FILE_MAX_BYTES, DRIVE_INLINE_MIMES, FILE_MAX_BYTES, FileParams, FileUploadQuery } from '@erp/contract';
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import type { DbPool } from '../db.js';
import { ApiError, mapDbError } from '../errors.js';
import { inTransaction, runBatch, runOp, type SessionResolver } from '../executor.js';
import { bearerToken, sessionToken, type WebCookies } from '../http.js';
import type { RegistryEntry } from '../op-registry.js';
import { INTERNAL_REGISTRY, REGISTRY } from '../registry/index.js';
import { decryptStream, encryptStream, newDataKey, unwrapKey, wrapKey, type MasterKey } from './crypto.js';
import { DriveSniffer } from './drive-sniff.js';
import { registerLetterheadRoute } from './letterhead-route.js';
import { sniffMime } from './sniff.js';
import { ensureSilhouette, isSilhouetteRow, SILHOUETTE_MIME, SILHOUETTE_PNG } from './silhouette.js';
import { publishThenRegister, type FileStore } from './store.js';

export interface FileDeps {
  pool: DbPool;
  sessions: SessionResolver;
  now: () => Date;
  files: FileStore;
  cookies: WebCookies;
  /** Per IP and minute: uploads, and reads. */
  uploadIpMax: number;
  readIpMax: number;
  /** Drive encryption (FILES_MASTER_KEY). null: Drive uploads and downloads answer 500 internal. */
  masterKey: MasterKey | null;
}

const tooLarge = (): Error => Object.assign(new Error('too_large'), { statusCode: 413 });
const isDriveUpload = (req: FastifyRequest): boolean =>
  req.method === 'POST' && (req.query as Record<string, unknown> | undefined)?.kind === 'drive';

/** Collects a body up to `max` bytes (photos, documents: 5 MB, held in memory as before). */
async function readAll(stream: AsyncIterable<Uint8Array>, max: number): Promise<Buffer> {
  const parts: Buffer[] = [];
  let n = 0;
  // By hand (not for-await): stopping at the limit leaves the request stream alone, so the 413 answer
  // still reaches the client.
  const it = stream[Symbol.asyncIterator]();
  for (;;) {
    const next = await it.next();
    if (next.done) return Buffer.concat(parts);
    n += next.value.length;
    if (n > max) throw tooLarge();
    parts.push(Buffer.from(next.value));
  }
}

/**
 * The download name's extension comes from the STORED type, never from the name (verdict D1 F1): a
 * name whose extension is not one of the type's gets the type's own added ('devis.bat' stored as
 * text -> 'devis.bat.txt', 'x.docm' stored as docx -> 'x.docm.docx').
 */
const EXTENSIONS: Readonly<Record<string, readonly string[]>> = {
  'application/pdf': ['.pdf'],
  'image/jpeg': ['.jpg', '.jpeg'],
  'image/png': ['.png'],
  'image/webp': ['.webp'],
  'application/vnd.openxmlformats-officedocument.wordprocessingml.document': ['.docx'],
  'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet': ['.xlsx'],
  'text/plain': ['.txt', '.csv'],
};
export function safeDownloadName(name: string, mime: string): string {
  const exts = EXTENSIONS[mime] ?? ['.bin'];
  const base = name.replace(/[\u0000-\u001f\u007f"\\/:*?<>|]/g, '_').replace(/[. ]+$/, '').slice(0, 190) || 'document';
  const dot = base.lastIndexOf('.');
  const ext = dot > 0 ? base.slice(dot).toLowerCase() : '';
  return exts.includes(ext) ? base : `${base}${exts[0]}`;
}

/** RFC 6266 / 5987: an ASCII fallback plus the UTF-8 name (already cleaned by safeDownloadName). */
function disposition(kind: 'inline' | 'attachment', clean: string): string {
  const ascii = clean.replace(/[^\x20-\x7e]/g, '_');
  return `${kind}; filename="${ascii}"; filename*=UTF-8''${encodeURIComponent(clean)}`;
}

export function registerFileRoutes(app: FastifyInstance, deps: FileDeps): void {
  const registerEntry = INTERNAL_REGISTRY.get('files.register');
  const getEntry = INTERNAL_REGISTRY.get('files.get');
  const driveKeyEntry = INTERNAL_REGISTRY.get('files.drive_key');
  const registerDriveEntry = INTERNAL_REGISTRY.get('files.register_drive');
  const openDriveEntry = INTERNAL_REGISTRY.get('files.open_drive');
  const checkPhotoEntry = INTERNAL_REGISTRY.get('files.open_check_photo');
  const usageEntry = REGISTRY.get('drive.usage');
  const inboxKeyEntry = INTERNAL_REGISTRY.get('files.inbox_key');
  const registerInboxEntry = INTERNAL_REGISTRY.get('files.register_inbox');
  const openInboxEntry = INTERNAL_REGISTRY.get('files.open_inbox');
  const chatKeyEntry = INTERNAL_REGISTRY.get('files.team_chat_key');
  const registerChatEntry = INTERNAL_REGISTRY.get('files.register_team_chat');
  const openChatEntry = INTERNAL_REGISTRY.get('files.open_team_chat');
  const faceKeyEntry = INTERNAL_REGISTRY.get('files.face_key');
  const registerFaceEntry = INTERNAL_REGISTRY.get('files.register_face');
  const openFaceEntry = INTERNAL_REGISTRY.get('files.open_face');
  const placeholderEntry = INTERNAL_REGISTRY.get('files.face_placeholder');
  if (
    !placeholderEntry ||
    !registerEntry || !getEntry || !driveKeyEntry || !registerDriveEntry || !openDriveEntry || !checkPhotoEntry || !usageEntry ||
    !inboxKeyEntry || !registerInboxEntry || !openInboxEntry ||
    !chatKeyEntry || !registerChatEntry || !openChatEntry ||
    !faceKeyEntry || !registerFaceEntry || !openFaceEntry
  ) {
    throw new Error('files ops missing');
  }
  const exec = { pool: deps.pool, sessions: deps.sessions, now: deps.now };

  const master = (req: FastifyRequest): MasterKey => {
    if (!deps.masterKey) {
      req.log.error('files_master_key_missing');
      throw new ApiError(500, 'internal');
    }
    return deps.masterKey;
  };
  const dataKey = (req: FastifyRequest, companyId: string, keyId: string, wrapped: string): Buffer => {
    try {
      return unwrapKey(master(req), companyId, keyId, wrapped);
    } catch (e) {
      if (e instanceof ApiError) throw e;
      // Fails closed: another master key, a changed key row. Never the key or the error text.
      req.log.error({ keyId }, 'file_key_unwrap_failed');
      throw new ApiError(500, 'internal');
    }
  };

  // Every answer of this scope (Drive review, A3b): photos, documents, Drive files, the JSON of an
  // upload and every error (401 / 404 / 413 / 500) carries a sandbox CSP and nosniff, so nothing
  // served from /v1/files can ever run in our origin, whatever its bytes or type.
  app.addHook('onSend', async (_req, reply, payload) => {
    reply.header('content-security-policy', "sandbox; default-src 'none'");
    reply.header('x-content-type-options', 'nosniff');
    return payload;
  });

  // Every body of this scope arrives as raw bytes, whatever its Content-Type. [Docs: fastify.dev
  // Reference/ContentTypeParser "Catch-All", Fastify 5.12.8 docs/Reference/ContentTypeParser.md]
  // No session (Bearer header, or the browser's session cookie after the web guard) -> 401 before a single body byte is read (and before the rate limit counts it).
  app.addHook('onRequest', async (req, reply) => {
    if (!sessionToken(req, deps.cookies)) return reply.code(401).send({ code: 'no_session' });
  });
  // A token that is not a live session -> 401, still before the body is read. preParsing runs after
  // every onRequest hook (the route's rate limit included) and before the body parser, so a flood is
  // limited first and an unknown caller never makes the server read the body. The op itself checks
  // the session again in its own transaction (runOp).
  app.addHook('preParsing', async (req, reply, payload) => {
    const token = sessionToken(req, deps.cookies);
    const session = token ? await inTransaction(deps.pool, (conn) => deps.sessions(conn, token)) : null;
    if (!session) return reply.code(401).send({ code: 'no_session' });
    return payload;
  });
  // One parser for both sizes: a declared Content-Length over the kind's limit is refused before any
  // byte is read; photos / documents are collected (5 MB), a drive body is handed on as the stream.
  app.removeAllContentTypeParsers();
  app.addContentTypeParser('*', (req, payload, done) => {
    const drive = isDriveUpload(req);
    const max = drive ? DRIVE_FILE_MAX_BYTES : FILE_MAX_BYTES;
    const declared = Number(req.headers['content-length']);
    if (Number.isFinite(declared) && declared > max) {
      done(tooLarge(), undefined);
      return;
    }
    if (drive) {
      done(null, payload);
      return;
    }
    readAll(payload, max).then(
      (b) => done(null, b),
      (e: Error) => done(e, undefined),
    );
  });

  async function driveUpload(req: FastifyRequest, token: string, id: string): Promise<{ id: string; mime: string; bytes: number }> {
    const body = req.body;
    if (!(body instanceof Readable)) throw new ApiError(400, 'invalid_file');
    const m = master(req);
    const session = await inTransaction(deps.pool, (conn) => deps.sessions(conn, token));
    if (!session) throw new ApiError(401, 'no_session');
    // 1. The company's key, before any body byte: refused without drive.upload, read-only, blocked.
    const candidateId = randomUUID();
    const candidate = wrapKey(m, session.companyId, candidateId, newDataKey());
    const key = (await runOp(exec, driveKeyEntry!, token, { candidateId, candidateWrapped: candidate })) as {
      keyId: string;
      wrappedKey: string;
      companyId: string;
    };
    if (key.companyId !== session.companyId) throw new ApiError(500, 'internal');
    const dk = dataKey(req, key.companyId, key.keyId, key.wrappedKey);
    // Quota pre-check when the size is declared (Sonnet S2): no point reading 25 MB that cannot be
    // stored. register_file stays the real check (row lock).
    const declared = Number(req.headers['content-length']);
    // 0080: a site chief stores an ID card photo with attendance.draft and no drive.view, so the usage
    // read may answer 403: then the pre-check is skipped (the key above already said yes).
    if (Number.isFinite(declared) && declared > 0) {
      const usage = (await runOp(exec, usageEntry!, token, {}).catch((e: unknown) => {
        if (mapDbError(e)?.code === 'forbidden_role') return null;
        throw e;
      })) as { bytesUsed: number; quotaBytes: number } | null;
      if (usage && usage.bytesUsed + declared > usage.quotaBytes) throw new ApiError(409, 'quota_exceeded');
    }
    // 2. Stream: size, type, hash and encryption in one pass.
    const sniffer = new DriveSniffer();
    const hash = createHash('sha256');
    let bytes = 0;
    // Pulled by hand, not with for-await: stopping early (too large) must not destroy the request
    // stream, or the socket closes before the 413 answer reaches the client.
    const source = (body as AsyncIterable<Uint8Array>)[Symbol.asyncIterator]();
    async function* plain(): AsyncGenerator<Buffer> {
      for (;;) {
        const next = await source.next();
        if (next.done) return;
        const b = Buffer.from(next.value);
        bytes += b.length;
        if (bytes > DRIVE_FILE_MAX_BYTES) throw tooLarge();
        hash.update(b);
        sniffer.push(b);
        yield b;
      }
    }
    const staged = await deps.files.stageStream(encryptStream(plain(), dk, id));
    try {
      const mime = sniffer.finish();
      if (bytes === 0 || !mime) throw new ApiError(400, 'invalid_file');
      const sha256 = hash.digest('hex');
      await publishThenRegister(deps.files, staged, session.companyId, id, async () =>
        (await runOp(exec, registerDriveEntry!, token, { id, mime, bytes, sha256, keyId: key.keyId })) as { id: string; companyId: string });
      return { id, mime, bytes };
    } catch (e) {
      await staged.discard();
      throw e;
    }
  }

  /** An inbox page or a file of a chat: type from the bytes, then encrypted with the company's key before the disk. */
  async function encryptedUpload(req: FastifyRequest, token: string, id: string, keyEntry: RegistryEntry, registerWith: RegistryEntry): Promise<{ id: string; mime: string; bytes: number }> {
    const data = req.body;
    if (!Buffer.isBuffer(data) || data.length === 0) throw new ApiError(400, 'invalid_file');
    const mime = sniffMime(data);
    if (!mime) throw new ApiError(400, 'invalid_file');
    const m = master(req);
    const session = await inTransaction(deps.pool, (conn) => deps.sessions(conn, token));
    if (!session) throw new ApiError(401, 'no_session');
    const candidateId = randomUUID();
    const candidate = wrapKey(m, session.companyId, candidateId, newDataKey());
    const key = (await runOp(exec, keyEntry, token, { candidateId, candidateWrapped: candidate })) as {
      keyId: string;
      wrappedKey: string;
      companyId: string;
    };
    if (key.companyId !== session.companyId) throw new ApiError(500, 'internal');
    const dk = dataKey(req, key.companyId, key.keyId, key.wrappedKey);
    const sha256 = createHash('sha256').update(data).digest('hex');
    async function* once(): AsyncGenerator<Buffer> {
      yield data as Buffer;
    }
    const staged = await deps.files.stageStream(encryptStream(once(), dk, id));
    try {
      await publishThenRegister(deps.files, staged, session.companyId, id, async () =>
        (await runOp(exec, registerWith, token, { id, mime, bytes: data.length, sha256, keyId: key.keyId })) as {
          id: string;
          companyId: string;
        });
    } catch (e) {
      await staged.discard();
      throw e;
    }
    return { id, mime, bytes: data.length };
  }

  /** A face photo (0401): image only, encrypted with the company's key before touching disk. */
  async function faceUpload(req: FastifyRequest, token: string, id: string): Promise<{ id: string; mime: string; bytes: number }> {
    const data = req.body;
    if (!Buffer.isBuffer(data) || data.length === 0) throw new ApiError(400, 'invalid_file');
    const mime = sniffMime(data);
    if (!mime || mime === 'application/pdf') throw new ApiError(400, 'invalid_file');
    const m = master(req);
    const session = await inTransaction(deps.pool, (conn) => deps.sessions(conn, token));
    if (!session) throw new ApiError(401, 'no_session');
    const candidateId = randomUUID();
    const candidate = wrapKey(m, session.companyId, candidateId, newDataKey());
    const key = (await runOp(exec, faceKeyEntry!, token, { candidateId, candidateWrapped: candidate })) as {
      keyId: string;
      wrappedKey: string;
      companyId: string;
    };
    if (key.companyId !== session.companyId) throw new ApiError(500, 'internal');
    const dk = dataKey(req, key.companyId, key.keyId, key.wrappedKey);
    const sha256 = createHash('sha256').update(data).digest('hex');
    async function* once(): AsyncGenerator<Buffer> {
      yield data as Buffer;
    }
    let staged: Awaited<ReturnType<FileStore['stageStream']>>;
    try {
      staged = await deps.files.stageStream(encryptStream(once(), dk, id));
    } finally {
      dk.fill(0);
    }
    try {
      await publishThenRegister(deps.files, staged, session.companyId, id, async () =>
        (await runOp(exec, registerFaceEntry!, token, { id, mime, bytes: data.length, sha256, keyId: key.keyId })) as {
          id: string;
          companyId: string;
        });
    } catch (e) {
      await staged.discard();
      throw e;
    }
    return { id, mime, bytes: data.length };
  }

  registerLetterheadRoute(app, deps);

  app.post('/v1/files', { config: { rateLimit: { max: deps.uploadIpMax, timeWindow: 60_000 } } }, async (req, reply) => {
    const token = sessionToken(req, deps.cookies);
    if (!token) return reply.code(401).send({ code: 'no_session' });
    const q = FileUploadQuery.safeParse(req.query ?? {});
    if (!q.success) return reply.code(400).send({ code: 'invalid_input' });
    if (q.data.kind === 'drive') return driveUpload(req, token, q.data.id);
    if (q.data.kind === 'inbox') return encryptedUpload(req, token, q.data.id, inboxKeyEntry, registerInboxEntry);
    if (q.data.kind === 'chat') return encryptedUpload(req, token, q.data.id, chatKeyEntry, registerChatEntry);
    if (q.data.kind === 'face') return faceUpload(req, token, q.data.id);
    const data = req.body;
    if (!Buffer.isBuffer(data) || data.length === 0) throw new ApiError(400, 'invalid_file');
    const mime = sniffMime(data);
    const isDestructionScan = q.data.kind === 'stock_destruction';
    if (!mime || (mime === 'application/pdf' && q.data.kind !== 'document' && !isDestructionScan)) {
      throw new ApiError(400, 'invalid_file');
    }
    const sha256 = createHash('sha256').update(data).digest('hex');

    const staged = await deps.files.stage(data);
    try {
      const input = { id: q.data.id, kind: q.data.kind, mime, bytes: data.length, sha256 };
      if (isDestructionScan) {
        // Publish the bytes before the scan row can become visible to stock.scrap.
        await runBatch(exec, token, { ...registerEntry.op, shop: false }, input, async (tx) => {
          const row = (await tx.run(registerEntry, input)) as { id: string; companyId: string };
          await staged.commit(row.companyId, row.id);
          const stream = await deps.files.get(row.companyId, row.id);
          if (!stream) throw new Error('destruction_scan_missing');
          const storedHash = createHash('sha256');
          for await (const chunk of stream) storedHash.update(chunk as Buffer);
          if (storedHash.digest('hex') !== sha256) throw new ApiError(400, 'invalid_event');
        }, { commit: true, allowEntry: (entry) => entry === registerEntry });
      } else {
        const session = await inTransaction(deps.pool, (conn) => deps.sessions(conn, token));
        if (!session) throw new ApiError(401, 'no_session');
        await publishThenRegister(deps.files, staged, session.companyId, q.data.id, async () =>
          (await runOp(exec, registerEntry, token, input)) as { id: string; companyId: string });
      }
    } catch (e) {
      await staged.discard();
      throw e;
    }
    return { id: q.data.id, mime, bytes: data.length };
  });

  async function driveDownload(req: FastifyRequest, reply: FastifyReply, token: string, row: { companyId: string; mime: string; bytes: number }, id: string) {
    // The log line is a write: allowed for a read-only company (never when blocked: files.get already refused).
    const opened = (await runOp(exec, openDriveEntry!, token, { id }, { allowWriteWhenReadOnly: true })) as {
      keyId: string;
      wrappedKey: string;
      name: string;
    };
    return sendDecrypted(req, reply, row, id, opened);
  }

  /** Decrypts a stored drive file chunk by chunk and sends it (the first chunk checked before any header). */
  async function sendDecrypted(
    req: FastifyRequest,
    reply: FastifyReply,
    row: { companyId: string; mime: string; bytes: number },
    id: string,
    opened: { keyId: string; wrappedKey: string; name: string },
  ) {
    const dk = dataKey(req, row.companyId, opened.keyId, opened.wrappedKey);
    const raw = await deps.files.get(row.companyId, id);
    if (!raw) return reply.code(404).send({ code: 'not_found' });
    const it = decryptStream(raw, dk, id);
    let first: IteratorResult<Buffer>;
    try {
      first = await it.next();
    } catch {
      raw.destroy();
      req.log.error({ fileId: id }, 'file_decrypt_failed');
      throw new ApiError(500, 'internal');
    }
    async function* rest(): AsyncGenerator<Buffer> {
      if (!first.done) yield first.value;
      for (;;) {
        const n = await it.next();
        if (n.done) return;
        yield n.value;
      }
    }
    // Only images and PDF are shown in the page; text (CSV, TXT), docx and xlsx always leave as an
    // attachment (plan D-3; text/plain is never in DRIVE_INLINE_MIMES).
    const inline = DRIVE_INLINE_MIMES.includes(row.mime) && row.mime !== 'text/plain';
    return reply
      .header('content-type', row.mime === 'text/plain' ? 'text/plain; charset=utf-8' : row.mime)
      .header('content-length', String(row.bytes))
      .header('content-disposition', disposition(inline ? 'inline' : 'attachment', safeDownloadName(opened.name, row.mime)))
      // Every opening is logged and a shared PC must not keep the plain bytes.
      .header('cache-control', 'private, no-store')
      .header('vary', 'Cookie')
      .header('x-content-type-options', 'nosniff')
      // Shown in the page or not, a Drive file never runs anything in our origin (Sonnet S1).
      .header('content-security-policy', "sandbox; default-src 'none'")
      .header('cross-origin-resource-policy', 'same-origin')
      .send(Readable.from(rest()));
  }

  // 0101: the Checker's photo of a waiting worker_identity check (text.check; the database answers
  // not_found for anything else). The ID card is a Drive file (decrypted, one log line written by the
  // database); the face is a plain photo. Never cached: the check may be decided a minute later.
  app.get('/v1/check-photos/:checkId/:which', { config: { rateLimit: { max: deps.readIpMax, timeWindow: 60_000 } } }, async (req, reply) => {
    const token = sessionToken(req, deps.cookies);
    if (!token) return reply.code(401).send({ code: 'no_session' });
    const p = CheckPhotoParams.safeParse(req.params);
    if (!p.success) return reply.code(400).send({ code: 'invalid_input' });
    const got = (await runOp(exec, checkPhotoEntry!, token, p.data, { allowWriteWhenReadOnly: true })) as {
      fileId: string;
      companyId: string;
      mime: string;
      bytes: number;
      enc: string;
      keyId: string | null;
      wrappedKey: string | null;
      name: string;
    } | null;
    if (!got) return reply.code(404).send({ code: 'not_found' });
    if (got.enc !== 'none') {
      if (!got.keyId || !got.wrappedKey) throw new ApiError(500, 'internal');
      return sendDecrypted(req, reply, got, got.fileId, { keyId: got.keyId, wrappedKey: got.wrappedKey, name: got.name });
    }
    let stream = await deps.files.get(got.companyId, got.fileId);
    // 0198: the company's silhouette (an imported employee's face) has no uploaded bytes: write them once.
    if (!stream && got.mime === SILHOUETTE_MIME && got.bytes === SILHOUETTE_PNG.length
        && (await runOp(exec, placeholderEntry, token, { id: got.fileId }, { allowWriteWhenReadOnly: true })) === true) {
      await ensureSilhouette(deps.files, got.companyId, got.fileId);
      stream = await deps.files.get(got.companyId, got.fileId);
    }
    if (!stream) return reply.code(404).send({ code: 'not_found' });
    return reply
      .header('content-type', got.mime)
      .header('content-length', String(got.bytes))
      .header('cache-control', 'private, no-store')
      .header('vary', 'Cookie')
      .header('x-content-type-options', 'nosniff')
      .header('cross-origin-resource-policy', 'same-origin')
      .send(stream);
  });

  app.get('/v1/files/:id', { config: { rateLimit: { max: deps.readIpMax, timeWindow: 60_000 } } }, async (req, reply) => {
    const token = sessionToken(req, deps.cookies);
    if (!token) return reply.code(401).send({ code: 'no_session' });
    const p = FileParams.safeParse(req.params);
    if (!p.success) return reply.code(400).send({ code: 'invalid_input' });
    const row = (await runOp(exec, getEntry, token, { id: p.data.id })) as { companyId: string; mime: string; bytes: number; kind: string; enc: string; sha256: string } | null;
    if (!row) return reply.code(404).send({ code: 'not_found' });
    if (row.kind === 'inbox') {
      const opened = (await runOp(exec, openInboxEntry!, token, { id: p.data.id })) as { keyId: string; wrappedKey: string };
      return sendDecrypted(req, reply, row, p.data.id, { ...opened, name: `piece-${p.data.id.slice(0, 8)}` });
    }
    if (row.kind === 'chat') {
      const opened = (await runOp(exec, openChatEntry!, token, { id: p.data.id })) as { keyId: string; wrappedKey: string; name: string };
      return sendDecrypted(req, reply, row, p.data.id, opened);
    }
    if (row.kind === 'face' && row.enc !== 'none') {
      const opened = (await runOp(exec, openFaceEntry!, token, { id: p.data.id })) as { keyId: string; wrappedKey: string };
      return sendDecrypted(req, reply, row, p.data.id, { ...opened, name: `visage-${p.data.id.slice(0, 8)}` });
    }
    if (row.kind === 'drive' || row.enc !== 'none') return driveDownload(req, reply, token, row, p.data.id);
    // 0198: the company's silhouette ("photo à prendre") is made by the database alone; its bytes are ours.
    if (isSilhouetteRow(row)) await ensureSilhouette(deps.files, row.companyId, p.data.id);
    const stream = await deps.files.get(row.companyId, p.data.id);
    if (!stream) return reply.code(404).send({ code: 'not_found' });
    const viaCookie = bearerToken(req.headers.authorization) === null;
    return reply
      .header('content-type', row.mime)
      .header('content-length', String(row.bytes))
      // Phones (Bearer): the bytes of an id never change, keep them a year. Browsers (cookie): an
      // office PC may be shared, so the browser must ask again each time (the cookie may be gone).
      // A face (0106, personal data, readable by few) is never kept, on any device.
      .header(
        'cache-control',
        row.kind === 'face' || row.kind === 'stock_destruction' ? 'private, no-store' : viaCookie ? 'private, no-cache' : 'private, max-age=31536000, immutable',
      )
      .header('vary', 'Cookie')
      .header('x-content-type-options', 'nosniff')
      // Browsers: only our own pages may embed or fetch it (the cookie makes a GET authenticated).
      .header('cross-origin-resource-policy', 'same-origin')
      .send(stream);
  });
}
