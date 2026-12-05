// W5-5c (1221 + 1222): Public unauthenticated upload link endpoints:
//   GET  /v1/public/inbox-upload/:token  — returns company display name + link label ONLY (no-store, no-referrer, noindex)
//   POST /v1/public/inbox-upload/:token  — validates token, sniffs magic bytes (JPEG/PNG/WebP/PDF, <= 5 MB),
//                                          runs ClamAV scan (fail-closed when enabled), encrypts AES-256-GCM with
//                                          company data key, checks daily caps + SHA-256 duplicate, creates external
//                                          inbox item, then IMMEDIATELY runs the server-side RH keyword gatekeeper.
// REVIEW STOP: SECURITY - second review (public, unauthenticated, untrusted bytes, rate limited, ClamAV, RH wall).
//
// Route log level 'warn': the URL carries the token, so normal requests never log the token.
// Outside the op registry, no session, no cookie read (webGuardAllows skips /v1/public/*).
import { createHash, randomUUID } from 'node:crypto';
import { FILE_MAX_BYTES, normalizePhone } from '@erp/contract';
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import type { DbPool } from '../db.js';
import { ApiError, mapDbError } from '../errors.js';
import { inTransaction } from '../executor.js';
import { encryptStream, newDataKey, unwrapKey, wrapKey, type MasterKey } from '../files/crypto.js';
import { sniffMime } from '../files/sniff.js';
import { publishThenRegister, type FileStore } from '../files/store.js';
import { disabledMalwareScanner, type MalwareScanner } from '../inbox/clamav.js';
import { evaluateHrGate, type HrTerm, type LocalOcrHook, type PublicDocTypeTile } from '../inbox/hr-gatekeeper.js';
import { parseInboxLinkToken, verifyInboxLinkToken } from '../inbox/link-token.js';

export const PUBLIC_INBOX_UPLOAD_ROUTE = '/v1/public/inbox-upload/:token';

export interface PublicInboxUploadDeps {
  pool: DbPool;
  files: FileStore;
  masterKey: MasterKey | null;
  /** Server kill switch: INBOX_PUBLIC=on|off (default off). */
  enabled: boolean;
  /** INBOX_LINK_SECRET (min 32 chars). Absent -> 503 inbox_public_off. */
  secret: string | undefined;
  /** Per-IP rate limit per minute (default 10). */
  ipMaxPerMin?: number;
  /** ClamAV scanner (fail-closed when scanner.enabled is true). */
  scanner?: MalwareScanner;
  /** Optional local-only OCR hook for images (never an external AI provider). */
  localOcr?: LocalOcrHook | null;
}

interface LinkRow {
  company_id: string;
  company_name: string;
  link_id: string;
  label: string;
  version: number;
  expires_at: string | Date;
  revoked_at: string | Date | null;
  max_files_per_day: number;
  max_bytes_per_day: string | number;
  inbox_public: boolean;
  plan_writable: boolean;
}

const VALID_TILES = new Set<PublicDocTypeTile>(['facture', 'bon_livraison', 'document_rh', 'autre']);
const tooLarge = (): Error => Object.assign(new Error('too_large'), { statusCode: 413 });

async function readAll(stream: AsyncIterable<Uint8Array>, max: number): Promise<Buffer> {
  const parts: Buffer[] = [];
  let n = 0;
  const it = stream[Symbol.asyncIterator]();
  for (;;) {
    const next = await it.next();
    if (next.done) return Buffer.concat(parts);
    n += next.value.length;
    if (n > max) throw tooLarge();
    parts.push(Buffer.from(next.value));
  }
}

function decodeHeader(val: unknown, maxLen: number): string | null {
  if (typeof val !== 'string' || val.trim() === '') return null;
  let decoded = val;
  try {
    decoded = decodeURIComponent(val);
  } catch {
    decoded = val;
  }
  const clean = decoded.replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g, '').trim();
  return clean.length > 0 ? clean.slice(0, maxLen) : null;
}

/**
 * The optional sender phone of a public upload. Accepted: a Moroccan number (0612345678, 06 12 34 56 78,
 * +212 6 12 34 56 78, 00212612345678...) -> its 10-digit national form "0612345678"; or an international number
 * written with its country code (+33 1 23 45 67 89, 0033123456789: E.164, 8 to 15 digits) -> "+33123456789".
 * null = not given. 'invalid' = given but neither (letters, too few or too many digits: a phone doubled by a
 * keyboard is 20 digits and is refused, never stored). Public and untrusted: the value is never kept as typed.
 */
export function senderPhoneOf(val: unknown): string | null | 'invalid' {
  const typed = decodeHeader(val, 200);
  if (typed === null) return null;
  const p = normalizePhone(typed);
  if (!p.ok) return 'invalid';
  if (p.phone === null) return null;
  return /^0[5-8][0-9]{8}$/.test(p.phone) || /^\+[1-9][0-9]{7,14}$/.test(p.phone) ? p.phone : 'invalid';
}

function parseTypeTile(val: unknown): PublicDocTypeTile | null {
  if (typeof val !== 'string') return null;
  const v = val.trim().toLowerCase() as PublicDocTypeTile;
  return VALID_TILES.has(v) ? v : null;
}

function setPublicHeaders(reply: FastifyReply): void {
  reply.header('cache-control', 'no-store');
  reply.header('referrer-policy', 'no-referrer');
  reply.header('x-robots-tag', 'noindex, nofollow');
  reply.header('x-content-type-options', 'nosniff');
}

export function registerPublicInboxUploadRoutes(app: FastifyInstance, deps: PublicInboxUploadDeps): void {
  const scanner = deps.scanner ?? disabledMalwareScanner;
  const rateLimit = { max: deps.ipMaxPerMin ?? 10, timeWindow: 60_000 };

  app.addHook('onSend', async (_req, reply, payload) => {
    setPublicHeaders(reply);
    return payload;
  });

  // Raw bytes parser scoped only to this plugin (5 MB cap enforced before buffering).
  app.removeAllContentTypeParsers();
  app.addContentTypeParser('*', (req, payload, done) => {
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

  async function resolveValidLink(token: string): Promise<LinkRow | null> {
    if (!deps.secret) return null;
    const parsed = parseInboxLinkToken(token);
    if (!parsed) return null;
    const rows = await inTransaction(deps.pool, async (conn) => {
      await conn.query('SET LOCAL ROLE app_auth');
      return conn.query<LinkRow>('SELECT * FROM auth.inbox_public_link_get($1::uuid)', [parsed.id]);
    });
    const link = rows[0];
    if (!link) return null;
    if (!link.inbox_public) return null;
    if (link.revoked_at !== null) return null;
    if (new Date(link.expires_at).getTime() <= Date.now()) return null;
    if (!verifyInboxLinkToken(token, link.link_id, Number(link.version), deps.secret)) return null;
    return link;
  }

  // GET /v1/public/inbox-upload/:token — returns ONLY display name + link label + max bytes.
  app.get<{ Params: { token: string } }>(
    PUBLIC_INBOX_UPLOAD_ROUTE,
    { logLevel: 'warn', config: { rateLimit } },
    async (req, reply) => {
      if (!deps.enabled || !deps.secret) {
        return reply.code(503).send({ code: 'inbox_public_off' });
      }
      const link = await resolveValidLink(req.params.token);
      if (!link || !link.plan_writable) {
        return reply.code(404).send({ code: 'not_found' });
      }
      return {
        companyName: link.company_name,
        label: link.label,
        maxFileBytes: FILE_MAX_BYTES,
      };
    },
  );

  // POST /v1/public/inbox-upload/:token — sniff -> ClamAV -> encrypt -> DB submit -> RH gatekeeper.
  app.post<{ Params: { token: string } }>(
    PUBLIC_INBOX_UPLOAD_ROUTE,
    { logLevel: 'warn', config: { rateLimit } },
    async (req: FastifyRequest<{ Params: { token: string } }>, reply: FastifyReply) => {
      if (!deps.enabled || !deps.secret) {
        return reply.code(503).send({ code: 'inbox_public_off' });
      }
      if (!deps.masterKey) {
        req.log.error('files_master_key_missing');
        throw new ApiError(500, 'internal');
      }

      const link = await resolveValidLink(req.params.token);
      if (!link) {
        return reply.code(404).send({ code: 'not_found' });
      }
      if (!link.plan_writable) {
        return reply.code(403).send({ code: 'account_read_only' });
      }

      const data = req.body;
      if (!Buffer.isBuffer(data) || data.length === 0) {
        throw new ApiError(400, 'invalid_file');
      }
      if (data.length > FILE_MAX_BYTES) {
        throw tooLarge();
      }

      // 0. The sender phone (optional) must be a Moroccan or an international (+CC) number; refused before the scan, nothing stored.
      const senderPhone = senderPhoneOf(req.headers['x-inbox-sender-phone']);
      if (senderPhone === 'invalid') {
        throw new ApiError(400, 'invalid_phone');
      }

      // 1. Magic-byte sniffing (JPEG / PNG / WebP / PDF only — never trust client Content-Type or extension).
      const mime = sniffMime(data);
      if (!mime) {
        throw new ApiError(400, 'invalid_file');
      }

      // 2. ClamAV malware scan (strict fail-closed when enabled).
      if (scanner.enabled) {
        const scanRes = await scanner.scan(data);
        if (scanRes.status === 'infected') {
          req.log.warn({ linkId: link.link_id, signature: scanRes.signature }, 'public_inbox_infected_file');
          throw new ApiError(400, 'infected_file');
        }
        if (scanRes.status === 'error') {
          req.log.error({ linkId: link.link_id, reason: scanRes.reason }, 'public_inbox_scanner_unavailable');
          throw new ApiError(503, 'scanner_unavailable');
        }
      }

      // 3. Optional untrusted metadata from headers (never in URL/logs).
      const typeTile = parseTypeTile(req.headers['x-inbox-type']);
      const filename = decodeHeader(req.headers['x-inbox-filename'], 180);
      const senderName = decodeHeader(req.headers['x-inbox-sender-name'], 120);
      const note = decodeHeader(req.headers['x-inbox-note'], 1500);

      const externalSender: Record<string, string> = {};
      if (senderName) externalSender.name = senderName;
      if (senderPhone) externalSender.phone = senderPhone;
      if (typeTile) externalSender.typeTile = typeTile;
      if (filename) externalSender.filename = filename;

      // 4. Fetch / create company data key and encrypt bytes BEFORE touching disk.
      const fileId = randomUUID();
      const candidateId = randomUUID();
      const candidateWrapped = wrapKey(deps.masterKey, link.company_id, candidateId, newDataKey());
      const keyRows = await inTransaction(deps.pool, async (conn) => {
        await conn.query('SET LOCAL ROLE app_auth');
        return conn.query<{ key_id: string; wrapped_key: string; company_id: string }>(
          'SELECT key_id::text, wrapped_key, company_id::text FROM auth.inbox_public_upload_key($1::uuid, $2::uuid, $3)',
          [link.company_id, candidateId, candidateWrapped],
        );
      });
      const keyRow = keyRows[0];
      if (!keyRow || keyRow.company_id !== link.company_id) {
        throw new ApiError(500, 'internal');
      }
      let dk: Buffer;
      try {
        dk = unwrapKey(deps.masterKey, keyRow.company_id, keyRow.key_id, keyRow.wrapped_key);
      } catch {
        req.log.error({ keyId: keyRow.key_id }, 'file_key_unwrap_failed');
        throw new ApiError(500, 'internal');
      }

      const sha256 = createHash('sha256').update(data).digest('hex');
      async function* once(): AsyncGenerator<Buffer> {
        yield data as Buffer;
      }
      const staged = await deps.files.stageStream(encryptStream(once(), dk, fileId));

      // 5. Publish blob -> atomic DB submit (caps + duplicate check + inbox_items insert).
      let itemId: string;
      try {
        const reg = await publishThenRegister(deps.files, staged, link.company_id, fileId, async () => {
          const submitted = await inTransaction(deps.pool, async (conn) => {
            await conn.query('SET LOCAL ROLE app_auth');
            return conn.query<{ item_id: string; company_id: string; duplicate_of: string | null }>(
              `SELECT item_id::text, company_id::text, duplicate_of::text
                 FROM auth.inbox_public_submit($1::uuid, $2::integer, $3::uuid, $4::text, $5::integer, $6::text, $7::uuid, $8::text, $9::jsonb)`,
              [
                link.link_id,
                Number(link.version),
                fileId,
                mime,
                data.length,
                sha256,
                keyRow.key_id,
                note,
                JSON.stringify(externalSender),
              ],
            );
          });
          const row = submitted[0];
          if (!row) throw new ApiError(500, 'internal');
          return { itemId: row.item_id, companyId: row.company_id };
        });
        itemId = reg.itemId;
      } catch (e) {
        await staged.discard();
        const mapped = mapDbError(e, req.headers['accept-language']);
        if (mapped) throw new ApiError(mapped.status, mapped.code, mapped.detail);
        throw e;
      }

      // 6. IMMEDIATELY run the server-side RH keyword gatekeeper (NO AI model) and persist its verdict.
      const terms = await inTransaction(deps.pool, async (conn) => {
        await conn.query('SET LOCAL ROLE app_auth');
        return conn.query<HrTerm>('SELECT term, lang, strength FROM auth.inbox_hr_terms_list()');
      });

      const verdict = await evaluateHrGate({
        typeTile,
        filename,
        note,
        mime,
        bytes: data,
        terms,
        localOcr: deps.localOcr ?? null,
      });

      await inTransaction(deps.pool, async (conn) => {
        await conn.query('SET LOCAL ROLE app_auth');
        await conn.query('SELECT * FROM auth.inbox_apply_hr_gate($1::uuid, $2::text, $3::text)', [
          itemId,
          verdict.gate,
          verdict.reason,
        ]);
      });

      // Uniform confirmation only: never expose duplicate status or RH gate verdict to unauthenticated callers.
      return reply.code(201).send({ ok: true, received: true });
    },
  );
}
