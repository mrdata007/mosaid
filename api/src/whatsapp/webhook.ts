// Capture Slice 2 — WhatsApp Business Cloud API webhook routes:
//   GET  /webhooks/whatsapp — Meta verification handshake (constant-time compare, 403 mismatch, 503 unset).
//   POST /webhooks/whatsapp — Fail-closed HMAC-SHA256 verification over RAW body bytes, dedup,
//                             silent 200 on unknown/inactive/off sender (no existence oracle),
//                             magic-byte sniff + ClamAV + AES-256-GCM encrypt, and ingest with
//                             channel = 'whatsapp', hr_gate = 'pending' (NEVER bypasses RH wall).
//
// Security note: Never log secrets, raw request bodies, captions, phone numbers, or media bytes.
import { createHash, createHmac, timingSafeEqual } from 'node:crypto';
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import type { DbPool } from '../db.js';
import { inTransaction } from '../executor.js';
import type { MasterKey } from '../files/crypto.js';
import type { FileStore } from '../files/store.js';
import { disabledMalwareScanner, type MalwareScanner } from '../inbox/clamav.js';
import {
  storeEncryptedWhatsAppMedia,
  validateWhatsAppMedia,
  WHATSAPP_MAX_MEDIA_BYTES,
  WhatsAppMediaError,
} from './media.js';
import { WhatsAppProviderError, type WhatsAppProvider } from './provider.js';

export const WHATSAPP_WEBHOOK_ROUTE = '/webhooks/whatsapp';
const MAX_WEBHOOK_BODY_BYTES = 1024 * 1024; // 1 MiB JSON envelope ceiling
const DOWNLOAD_TIMEOUT_MS = 15_000;
const SIG_HEADER_RE = /^sha256=([0-9a-f]{64})$/;
const E164_RE = /^\+[1-9][0-9]{7,14}$/;
const PROVIDER_MSG_ID_RE = /^[^\s\x00-\x1f]{1,256}$/;

export type WhatsAppCaptureMode = 'invoice' | 'receipt' | 'handwritten' | 'stock_photo';

export interface WhatsAppWebhookDeps {
  pool: DbPool;
  files: FileStore;
  masterKey: MasterKey | null;
  provider: WhatsAppProvider;
  /** Read from WHATSAPP_VERIFY_TOKEN env var by name only. Absent -> 503. */
  verifyToken: string | undefined;
  /** Read from WHATSAPP_APP_SECRET env var by name only. Absent -> 503. */
  appSecret: string | undefined;
  /** Optional ClamAV scanner hook (fail-closed when scanner.enabled is true). */
  scanner?: MalwareScanner;
  /** Optional override for tests (default 5 MB). */
  maxMediaBytes?: number;
  /** Optional download timeout in ms (default 15s). */
  downloadTimeoutMs?: number;
}

export interface ParsedInboundMediaMessage {
  providerMessageId: string;
  senderPhoneE164: string;
  mediaId: string;
  caption: string | null;
}

/** Constant-time string comparison using SHA-256 digests so lengths never leak timing. */
export function timingSafeEqualStrings(a: string, b: string): boolean {
  const ha = createHash('sha256').update(a, 'utf8').digest();
  const hb = createHash('sha256').update(b, 'utf8').digest();
  return timingSafeEqual(ha, hb);
}

/** Verifies Meta's X-Hub-Signature-256 header over exact raw request body bytes. */
export function verifyMetaSignature(rawBody: Buffer, headerValue: unknown, appSecret: string): boolean {
  if (!appSecret || typeof headerValue !== 'string') return false;
  const match = SIG_HEADER_RE.exec(headerValue.trim());
  if (!match || !match[1]) return false;
  const expected = createHmac('sha256', appSecret).update(rawBody).digest();
  const received = Buffer.from(match[1], 'hex');
  if (expected.length !== received.length) return false;
  return timingSafeEqual(expected, received);
}

/** Normalizes Meta's `from` digits to strict E.164 (`+<digits>`), or null if invalid. */
export function normalizeWaPhoneE164(raw: unknown): string | null {
  if (typeof raw !== 'string') return null;
  const cleaned = raw.trim().replace(/^00/, '').replace(/^\+/, '').replace(/[^0-9]/g, '');
  if (!cleaned) return null;
  const e164 = `+${cleaned}`;
  return E164_RE.test(e164) ? e164 : null;
}

/**
 * Detects Capture mode from an optional caption keyword (FR / EN / AR MSA).
 * Defaults to `'receipt'` when no keyword matches.
 */
export function detectCaptureMode(caption: string | null | undefined): WhatsAppCaptureMode {
  if (!caption) return 'receipt';
  const norm = caption
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '');

  if (/\b(?:facture|invoice)\b/i.test(norm) || caption.includes('فاتورة')) {
    return 'invoice';
  }
  if (/\bstock\b/i.test(norm) || caption.includes('مخزون')) {
    return 'stock_photo';
  }
  if (/\b(?:note|manuscrit)\b/i.test(norm) || caption.includes('ملاحظة')) {
    return 'handwritten';
  }
  return 'receipt';
}

function sanitizeCaption(raw: unknown): string | null {
  if (typeof raw !== 'string') return null;
  const clean = raw.replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g, '').trim();
  if (!clean) return null;
  return clean.slice(0, 2000);
}

/** Extracts inbound image/document messages from a Meta WhatsApp webhook envelope. */
export function extractInboundMediaMessages(payload: unknown): ParsedInboundMediaMessage[] {
  if (!payload || typeof payload !== 'object') return [];
  const root = payload as { entry?: unknown };
  if (!Array.isArray(root.entry)) return [];

  const out: ParsedInboundMediaMessage[] = [];
  for (const entry of root.entry) {
    if (!entry || typeof entry !== 'object') continue;
    const changes = (entry as { changes?: unknown }).changes;
    if (!Array.isArray(changes)) continue;

    for (const change of changes) {
      if (!change || typeof change !== 'object') continue;
      const ch = change as { field?: unknown; value?: unknown };
      if (ch.field !== 'messages' || !ch.value || typeof ch.value !== 'object') continue;
      const messages = (ch.value as { messages?: unknown }).messages;
      if (!Array.isArray(messages)) continue;

      for (const msg of messages) {
        if (!msg || typeof msg !== 'object') continue;
        const m = msg as {
          id?: unknown;
          from?: unknown;
          type?: unknown;
          image?: { id?: unknown; caption?: unknown };
          document?: { id?: unknown; caption?: unknown };
        };
        if (typeof m.id !== 'string' || !PROVIDER_MSG_ID_RE.test(m.id.trim())) continue;
        const phone = normalizeWaPhoneE164(m.from);
        if (!phone) continue;

        let mediaObj: { id?: unknown; caption?: unknown } | undefined;
        if (m.type === 'image') mediaObj = m.image;
        else if (m.type === 'document') mediaObj = m.document;
        else continue; // Ignore text-only, reactions, stickers, audio, etc.

        if (!mediaObj || typeof mediaObj.id !== 'string' || mediaObj.id.trim().length === 0) continue;

        out.push({
          providerMessageId: m.id.trim(),
          senderPhoneE164: phone,
          mediaId: mediaObj.id.trim(),
          caption: sanitizeCaption(mediaObj.caption),
        });
      }
    }
  }
  return out;
}

const tooLarge = (): Error => Object.assign(new Error('too_large'), { statusCode: 413 });

async function readRawBody(stream: AsyncIterable<Uint8Array>, max: number): Promise<Buffer> {
  const parts: Buffer[] = [];
  let n = 0;
  for await (const chunk of stream) {
    n += chunk.byteLength;
    if (n > max) throw tooLarge();
    parts.push(Buffer.from(chunk));
  }
  return Buffer.concat(parts, n);
}

function setWebhookHeaders(reply: FastifyReply): void {
  reply.header('cache-control', 'no-store');
  reply.header('x-content-type-options', 'nosniff');
}

function dbErrorCode(err: unknown): string | null {
  if (err && typeof err === 'object' && 'message' in err && typeof err.message === 'string') {
    const m = err.message;
    for (const code of ['quota_exceeded', 'capture_off', 'account_read_only', 'forbidden_role', 'not_found']) {
      if (m.includes(code)) return code;
    }
  }
  return null;
}

export function registerWhatsAppWebhookRoutes(app: FastifyInstance, deps: WhatsAppWebhookDeps): void {
  const scanner = deps.scanner ?? disabledMalwareScanner;
  const maxMediaBytes = deps.maxMediaBytes ?? WHATSAPP_MAX_MEDIA_BYTES;
  const downloadTimeoutMs = deps.downloadTimeoutMs ?? DOWNLOAD_TIMEOUT_MS;

  app.addHook('onSend', async (_req, reply, payload) => {
    setWebhookHeaders(reply);
    return payload;
  });

  // Preserve exact raw bytes for HMAC-SHA256 verification over the untouched payload.
  app.removeAllContentTypeParsers();
  app.addContentTypeParser('*', (req, payload, done) => {
    const declared = Number(req.headers['content-length']);
    if (Number.isFinite(declared) && declared > MAX_WEBHOOK_BODY_BYTES) {
      done(tooLarge(), undefined);
      return;
    }
    readRawBody(payload, MAX_WEBHOOK_BODY_BYTES).then(
      (b) => done(null, b),
      (e: Error) => done(e, undefined),
    );
  });

  // GET /webhooks/whatsapp — Meta webhook verification handshake.
  app.get(
    WHATSAPP_WEBHOOK_ROUTE,
    { logLevel: 'warn' },
    async (req: FastifyRequest, reply: FastifyReply) => {
      if (!deps.verifyToken || deps.verifyToken.trim().length === 0) {
        return reply.code(503).send({ code: 'whatsapp_unconfigured' });
      }
      const q = (req.query ?? {}) as Record<string, unknown>;
      const mode = typeof q['hub.mode'] === 'string' ? q['hub.mode'] : '';
      const token = typeof q['hub.verify_token'] === 'string' ? q['hub.verify_token'] : '';
      const challenge = typeof q['hub.challenge'] === 'string' ? q['hub.challenge'] : '';

      if (
        mode !== 'subscribe' ||
        challenge.length === 0 ||
        challenge.length > 1024 ||
        !timingSafeEqualStrings(token, deps.verifyToken)
      ) {
        return reply.code(403).send({ code: 'forbidden' });
      }
      return reply.code(200).type('text/plain; charset=utf-8').send(challenge);
    },
  );

  // POST /webhooks/whatsapp — Signed inbound webhook receiver.
  app.post(
    WHATSAPP_WEBHOOK_ROUTE,
    { logLevel: 'warn' },
    async (req: FastifyRequest, reply: FastifyReply) => {
      // 1. Fail-closed if WHATSAPP_APP_SECRET is unset.
      if (!deps.appSecret || deps.appSecret.trim().length === 0) {
        return reply.code(503).send({ code: 'whatsapp_unconfigured' });
      }

      const rawBody = req.body;
      if (!Buffer.isBuffer(rawBody)) {
        return reply.code(400).send({ code: 'invalid_payload' });
      }

      // 2. Constant-time HMAC-SHA256 verification over raw body bytes.
      if (!verifyMetaSignature(rawBody, req.headers['x-hub-signature-256'], deps.appSecret)) {
        return reply.code(401).send({ code: 'invalid_signature' });
      }

      // 3. Parse JSON payload; ignore non-media events (statuses, text replies, etc.) with 200 OK.
      let payload: unknown;
      try {
        payload = JSON.parse(rawBody.toString('utf8'));
      } catch {
        return reply.code(400).send({ code: 'invalid_payload' });
      }

      const messages = extractInboundMediaMessages(payload);
      if (messages.length === 0) {
        return reply.code(200).send({ ok: true });
      }

      for (const msg of messages) {
        // 4. Fast pre-download dedup on provider_message_id.
        const seenRows = await inTransaction(deps.pool, async (conn) => {
          await conn.query('SET LOCAL ROLE app_auth');
          return conn.query<{ seen: boolean }>('SELECT auth.whatsapp_message_seen($1::text) AS seen', [
            msg.providerMessageId,
          ]);
        });
        if (seenRows[0]?.seen) {
          continue;
        }

        // 5. Resolve sender phone -> single active (company_id, user_id, capture_on).
        // Unknown, inactive, or capture_on = false -> silent 200 OK (no existence oracle).
        const resolvedRows = await inTransaction(deps.pool, async (conn) => {
          await conn.query('SET LOCAL ROLE app_auth');
          return conn.query<{ company_id: string; user_id: string; capture_on: boolean }>(
            'SELECT company_id::text, user_id::text, capture_on FROM auth.whatsapp_resolve_sender($1::text)',
            [msg.senderPhoneE164],
          );
        });
        const sender = resolvedRows[0];
        if (!sender || !sender.capture_on) {
          continue;
        }

        // 6. Detect capture mode from caption keyword (default 'receipt').
        const mode = detectCaptureMode(msg.caption);

        // 7. Download media with timeout & hard 5 MB cap, sniff magic bytes, ClamAV scan, encrypt & store.
        const ac = new AbortController();
        const timer = setTimeout(() => ac.abort(), downloadTimeoutMs);
        timer.unref?.();

        let downloadedBytes: Buffer;
        try {
          const dl = await deps.provider.downloadMedia(msg.mediaId, maxMediaBytes, ac.signal);
          downloadedBytes = dl.bytes;
        } catch (err) {
          clearTimeout(timer);
          const code = err instanceof WhatsAppProviderError ? err.code : 'upstream_error';
          req.log.warn({ code }, 'whatsapp_media_download_failed');
          if (code === 'upstream_error' || code === 'aborted') {
            return reply.code(503).send({ code: 'upstream_unavailable' });
          }
          continue; // media_too_large / media_not_found / invalid_media_id / unsafe_media_url -> silent 200
        } finally {
          clearTimeout(timer);
        }

        let validated;
        try {
          validated = await validateWhatsAppMedia(downloadedBytes, scanner, maxMediaBytes);
        } catch (err) {
          const code = err instanceof WhatsAppMediaError ? err.code : 'unsupported_media_type';
          req.log.warn({ code }, 'whatsapp_media_rejected');
          if (code === 'scanner_unavailable') {
            return reply.code(503).send({ code: 'scanner_unavailable' });
          }
          continue; // bad MIME / >5MB / empty / infected -> silent 200 (never stored)
        }

        // 8. Atomically register encrypted file + ingest idempotently into inbox_items
        //    (channel = 'whatsapp', hr_gate = 'pending'). On concurrent duplicate or error, both
        //    the DB rows and encrypted disk blob are rolled back cleanly.
        try {
          await storeEncryptedWhatsAppMedia({
            pool: deps.pool,
            files: deps.files,
            masterKey: deps.masterKey,
            companyId: sender.company_id,
            userId: sender.user_id,
            media: validated,
            ingestInTx: async (conn, fileId) => {
              const dupCheck = await conn.query<{ seen: boolean }>(
                'SELECT auth.whatsapp_message_seen($1::text) AS seen',
                [msg.providerMessageId],
              );
              if (dupCheck[0]?.seen) {
                return { itemId: null, skipFile: true };
              }
              const rows = await conn.query<{ item_id: string | null }>(
                `SELECT auth.whatsapp_ingest_once(
                   $1::text, $2::uuid, $3::uuid, $4::uuid, $5::text, $6::text
                 )::text AS item_id`,
                [
                  msg.providerMessageId,
                  sender.company_id,
                  sender.user_id,
                  fileId,
                  mode,
                  msg.caption,
                ],
              );
              return { itemId: rows[0]?.item_id ?? null };
            },
          });
        } catch (err) {
          if (err instanceof WhatsAppMediaError) {
            req.log.error({ code: err.code }, 'whatsapp_media_store_failed');
            return reply.code(503).send({ code: 'storage_unavailable' });
          }
          const code = dbErrorCode(err);
          req.log.warn({ code: code ?? 'ingest_error' }, 'whatsapp_ingest_failed');
          if (code === 'quota_exceeded' || code === 'capture_off' || code === 'account_read_only' || code === 'forbidden_role') {
            continue;
          }
          return reply.code(503).send({ code: 'ingest_unavailable' });
        }
      }

      // Uniform 200 OK — never leaks sender validity, company existence, duplicates, or RH state.
      return reply.code(200).send({ ok: true });
    },
  );
}
