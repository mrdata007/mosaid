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
import {
  buildSalesBotReply,
  isWithinCustomerServiceWindow,
  SalesBotGuard,
} from './sales-bot.js';

export const WHATSAPP_WEBHOOK_ROUTE = '/webhooks/whatsapp';
const MAX_WEBHOOK_BODY_BYTES = 1024 * 1024; // 1 MiB JSON envelope ceiling
const DOWNLOAD_TIMEOUT_MS = 15_000;
const DEFAULT_IP_MAX_PER_MIN = 60;
const DEFAULT_QUEUE_CONCURRENCY = 4;
const DEFAULT_QUEUE_MAX_PENDING = 100;
const SIG_HEADER_RE = /^sha256=([0-9a-f]{64})$/;
const E164_RE = /^\+[1-9][0-9]{7,14}$/;
const PROVIDER_MSG_ID_RE = /^[^\s\x00-\x1f]{1,256}$/;
const VERIFY_CODE_RE = /\b(MOSAID-[0-9A-Fa-f]{8})\b/i;

export type WhatsAppCaptureMode = 'invoice' | 'receipt' | 'handwritten' | 'stock_photo';

export interface WhatsAppWebhookDeps {
  pool: DbPool;
  files: FileStore;
  masterKey: MasterKey | null;
  provider: WhatsAppProvider | null;
  /** Feature kill switch (WHATSAPP_WEBHOOK=on|off). Default true for standalone route tests; server.ts passes explicit boolean. */
  enabled?: boolean;
  /** Read from WHATSAPP_VERIFY_TOKEN env var by name only. Absent -> 503. */
  verifyToken: string | undefined;
  /** Read from WHATSAPP_APP_SECRET env var by name only. Absent -> 503. */
  appSecret: string | undefined;
  /** Optional expected WHATSAPP_PHONE_NUMBER_ID; when set, mismatched metadata.phone_number_id is ignored with 200. */
  phoneNumberId?: string | undefined;
  /** Optional dedicated HMAC key for phone log correlation hashes; falls back to appSecret. */
  phoneHashKey?: string | undefined;
  /** Optional ClamAV scanner hook (fail-closed when scanner.enabled is true). */
  scanner?: MalwareScanner;
  /** Optional per-IP rate limit per minute (default 60). */
  ipMaxPerMin?: number;
  /** Optional override for tests (default 5 MB). */
  maxMediaBytes?: number;
  /** Optional download timeout in ms (default 15s). */
  downloadTimeoutMs?: number;
  /** Optional background queue concurrency (default 4). */
  queueConcurrency?: number;
  /** Optional background queue max pending jobs (default 100). */
  queueMaxPending?: number;
  /** Optional clock override for deterministic tests (default () => new Date()). */
  now?: () => Date;
  /** Optional sales bot max replies per hour per phone hash (default 10). */
  salesBotMaxPerHour?: number;
}

export interface WhatsAppWebhookHandle {
  /** Resolves once all currently queued and in-flight background media jobs finish. */
  drain(): Promise<void>;
}

export interface ParsedInboundMediaMessage {
  providerMessageId: string;
  senderPhoneE164: string;
  mediaId: string;
  caption: string | null;
}

export interface ParsedInboundVerificationMessage {
  providerMessageId: string;
  senderPhoneE164: string;
  code: string;
}

export interface ParsedInboundTextMessage {
  providerMessageId: string;
  senderPhoneE164: string;
  body: string;
  timestamp: string | null;
}

export interface ParsedWebhookMessages {
  media: ParsedInboundMediaMessage[];
  verifications: ParsedInboundVerificationMessage[];
  texts: ParsedInboundTextMessage[];
}

/** Constant-time string comparison using SHA-256 digests so lengths never leak timing. */
export function timingSafeEqualStrings(a: string, b: string): boolean {
  const ha = createHash('sha256').update(a, 'utf8').digest();
  const hb = createHash('sha256').update(b, 'utf8').digest();
  return timingSafeEqual(ha, hb);
}

/** Keyed HMAC-SHA256 prefix for correlating phone numbers in logs without plain SHA-256. */
export function keyedPhoneHash(phoneE164: string, key: string): string {
  return createHmac('sha256', key).update(phoneE164, 'utf8').digest('hex').slice(0, 12);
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

/** Extracts an uppercase MOSAID-XXXXXXXX proof-of-ownership code from a text message, if present. */
export function extractVerificationCode(text: string | null | undefined): string | null {
  if (!text) return null;
  const match = VERIFY_CODE_RE.exec(text.trim());
  return match && match[1] ? match[1].toUpperCase() : null;
}

/**
 * Detects Capture mode from an optional caption keyword (FR / EN / AR MSA).
 * When no keyword matches: PDFs -> `'invoice'`, non-PDF images -> `'handwritten'`
 * (safe non-financial default that still lands in "À valider").
 */
export function detectCaptureMode(
  caption: string | null | undefined,
  mime?: string | null,
): WhatsAppCaptureMode {
  if (caption) {
    const norm = caption
      .toLowerCase()
      .normalize('NFD')
      .replace(/[\u0300-\u036f]/g, '');

    if (/\b(?:facture|invoice)\b/i.test(norm) || caption.includes('فاتورة')) {
      return 'invoice';
    }
    if (/\b(?:ticket|recu|carburant)\b/i.test(norm) || caption.includes('إيصال')) {
      return 'receipt';
    }
    if (/\bstock\b/i.test(norm) || caption.includes('مخزون')) {
      return 'stock_photo';
    }
    if (/\b(?:note|manuscrit)\b/i.test(norm) || caption.includes('ملاحظة')) {
      return 'handwritten';
    }
  }
  if (mime === 'application/pdf') return 'invoice';
  return 'handwritten';
}

function sanitizeCaption(raw: unknown): string | null {
  if (typeof raw !== 'string') return null;
  const clean = raw.replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g, '').trim();
  if (!clean) return null;
  return clean.slice(0, 2000);
}

/**
 * Extracts inbound media and verification-code text messages from a Meta WhatsApp webhook envelope.
 * When `expectedPhoneNumberId` is provided, changes whose `value.metadata.phone_number_id` does not
 * match are silently skipped.
 */
export function extractInboundWebhookMessages(
  payload: unknown,
  expectedPhoneNumberId?: string,
): ParsedWebhookMessages {
  const result: ParsedWebhookMessages = { media: [], verifications: [], texts: [] };
  if (!payload || typeof payload !== 'object') return result;
  const root = payload as { entry?: unknown };
  if (!Array.isArray(root.entry)) return result;

  const wantedPhoneId = expectedPhoneNumberId?.trim() || undefined;

  for (const entry of root.entry) {
    if (!entry || typeof entry !== 'object') continue;
    const changes = (entry as { changes?: unknown }).changes;
    if (!Array.isArray(changes)) continue;

    for (const change of changes) {
      if (!change || typeof change !== 'object') continue;
      const ch = change as { field?: unknown; value?: unknown };
      if (ch.field !== 'messages' || !ch.value || typeof ch.value !== 'object') continue;
      const value = ch.value as { metadata?: { phone_number_id?: unknown }; messages?: unknown };

      if (wantedPhoneId) {
        const metaPhoneId =
          typeof value.metadata?.phone_number_id === 'string' ? value.metadata.phone_number_id.trim() : '';
        if (!metaPhoneId || !timingSafeEqualStrings(metaPhoneId, wantedPhoneId)) {
          continue;
        }
      }

      if (!Array.isArray(value.messages)) continue;

      for (const msg of value.messages) {
        if (!msg || typeof msg !== 'object') continue;
        const m = msg as {
          id?: unknown;
          from?: unknown;
          timestamp?: unknown;
          type?: unknown;
          text?: { body?: unknown };
          image?: { id?: unknown; caption?: unknown };
          document?: { id?: unknown; caption?: unknown };
        };
        if (typeof m.id !== 'string' || !PROVIDER_MSG_ID_RE.test(m.id.trim())) continue;
        const phone = normalizeWaPhoneE164(m.from);
        if (!phone) continue;

        if (m.type === 'text') {
          const rawText = typeof m.text?.body === 'string' ? m.text.body : '';
          const code = extractVerificationCode(rawText);
          if (code) {
            result.verifications.push({
              providerMessageId: m.id.trim(),
              senderPhoneE164: phone,
              code,
            });
          } else {
            const cleanText = rawText.trim();
            if (cleanText.length > 0) {
              const timestamp =
                typeof m.timestamp === 'string'
                  ? m.timestamp.trim()
                  : typeof m.timestamp === 'number' && Number.isFinite(m.timestamp)
                    ? String(Math.trunc(m.timestamp))
                    : null;
              result.texts.push({
                providerMessageId: m.id.trim(),
                senderPhoneE164: phone,
                body: cleanText.slice(0, 4096),
                timestamp,
              });
            }
          }
          continue;
        }

        let mediaObj: { id?: unknown; caption?: unknown } | undefined;
        if (m.type === 'image') mediaObj = m.image;
        else if (m.type === 'document') mediaObj = m.document;
        else continue; // Ignore reactions, stickers, audio, etc.

        if (!mediaObj || typeof mediaObj.id !== 'string' || mediaObj.id.trim().length === 0) continue;

        result.media.push({
          providerMessageId: m.id.trim(),
          senderPhoneE164: phone,
          mediaId: mediaObj.id.trim(),
          caption: sanitizeCaption(mediaObj.caption),
        });
      }
    }
  }
  return result;
}

/** Extracts inbound image/document messages from a Meta WhatsApp webhook envelope. */
export function extractInboundMediaMessages(
  payload: unknown,
  expectedPhoneNumberId?: string,
): ParsedInboundMediaMessage[] {
  return extractInboundWebhookMessages(payload, expectedPhoneNumberId).media;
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

export function registerWhatsAppWebhookRoutes(
  app: FastifyInstance,
  deps: WhatsAppWebhookDeps,
): WhatsAppWebhookHandle {
  const enabled = deps.enabled ?? true;
  const scanner = deps.scanner ?? disabledMalwareScanner;
  const maxMediaBytes = deps.maxMediaBytes ?? WHATSAPP_MAX_MEDIA_BYTES;
  const downloadTimeoutMs = deps.downloadTimeoutMs ?? DOWNLOAD_TIMEOUT_MS;
  const ipMaxPerMin = deps.ipMaxPerMin ?? DEFAULT_IP_MAX_PER_MIN;
  const concurrency = Math.max(1, deps.queueConcurrency ?? DEFAULT_QUEUE_CONCURRENCY);
  const maxPending = Math.max(1, deps.queueMaxPending ?? DEFAULT_QUEUE_MAX_PENDING);
  const now = deps.now ?? (() => new Date());
  const salesBotGuard = new SalesBotGuard({ maxPerHour: deps.salesBotMaxPerHour });
  const rateLimit = { max: ipMaxPerMin, timeWindow: 60_000 };

  type QueuedJob =
    | {
        kind: 'media';
        msg: ParsedInboundMediaMessage;
        senderRef: string;
        log: FastifyRequest['log'];
      }
    | {
        kind: 'text';
        msg: ParsedInboundTextMessage;
        senderRef: string;
        log: FastifyRequest['log'];
      };

  const queue: QueuedJob[] = [];
  const activeControllers = new Set<AbortController>();
  const drainWaiters: Array<() => void> = [];
  let active = 0;
  let closed = false;

  const notifyDrainIfIdle = (): void => {
    if (active === 0 && queue.length === 0) {
      while (drainWaiters.length > 0) {
        drainWaiters.shift()?.();
      }
    }
  };

  const processMediaJob = async (job: Extract<QueuedJob, { kind: 'media' }>): Promise<void> => {
    const { msg, senderRef, log } = job;
    const provider = deps.provider;
    if (!provider || closed) return;

    try {
      // 4. Fast pre-download dedup on provider_message_id.
      const seenRows = await inTransaction(deps.pool, async (conn) => {
        await conn.query('SET LOCAL ROLE app_auth');
        return conn.query<{ seen: boolean }>('SELECT auth.whatsapp_message_seen($1::text) AS seen', [
          msg.providerMessageId,
        ]);
      });
      if (seenRows[0]?.seen || closed) {
        return;
      }

      // 5. Resolve sender phone -> single verified active (company_id, user_id, capture_on).
      // Unknown, pending, revoked, inactive, or capture_on = false -> silent drop (no existence oracle).
      const resolvedRows = await inTransaction(deps.pool, async (conn) => {
        await conn.query('SET LOCAL ROLE app_auth');
        return conn.query<{ company_id: string; user_id: string; capture_on: boolean }>(
          'SELECT company_id::text, user_id::text, capture_on FROM auth.whatsapp_resolve_sender($1::text)',
          [msg.senderPhoneE164],
        );
      });
      const sender = resolvedRows[0];
      if (!sender || !sender.capture_on || closed) {
        return;
      }

      // 6. Check rate-limit quota BEFORE downloading media from Meta; record drop cleanly without PII.
      const quotaRows = await inTransaction(deps.pool, async (conn) => {
        await conn.query('SET LOCAL ROLE app_auth');
        return conn.query<{ status: string }>(
          'SELECT auth.whatsapp_check_quota($1::uuid, $2::uuid) AS status',
          [sender.company_id, sender.user_id],
        );
      });
      const quotaStatus = quotaRows[0]?.status ?? 'invalid_input';
      if (quotaStatus !== 'ok') {
        await inTransaction(deps.pool, async (conn) => {
          await conn.query('SET LOCAL ROLE app_auth');
          await conn.query('SELECT auth.whatsapp_record_drop($1::text, $2::uuid)', [
            msg.providerMessageId,
            sender.company_id,
          ]);
        });
        log.warn(
          { code: 'quota_exceeded', reason: quotaStatus, senderRef },
          'whatsapp_media_quota_dropped',
        );
        return;
      }

      // 7. Download media with timeout, shutdown abort & hard 5 MB cap, sniff magic bytes, ClamAV scan.
      const ac = new AbortController();
      activeControllers.add(ac);
      const timer = setTimeout(() => ac.abort(), downloadTimeoutMs);
      timer.unref?.();

      let downloadedBytes: Buffer;
      try {
        const dl = await provider.downloadMedia(msg.mediaId, maxMediaBytes, ac.signal);
        downloadedBytes = dl.bytes;
      } catch (err) {
        const code = err instanceof WhatsAppProviderError ? err.code : 'upstream_error';
        log.warn({ code, senderRef }, 'whatsapp_media_download_failed');
        return;
      } finally {
        clearTimeout(timer);
        activeControllers.delete(ac);
      }

      if (closed) return;

      let validated;
      try {
        validated = await validateWhatsAppMedia(downloadedBytes, scanner, maxMediaBytes);
      } catch (err) {
        const code = err instanceof WhatsAppMediaError ? err.code : 'unsupported_media_type';
        log.warn({ code, senderRef }, 'whatsapp_media_rejected');
        return; // bad MIME / >5MB / empty / infected / scanner_unavailable -> fail-closed, never stored
      }

      if (closed) return;

      // 8. Detect capture mode from caption keyword; uncaptioned PDF -> 'invoice', uncaptioned image -> 'handwritten'.
      const mode = detectCaptureMode(msg.caption, validated.mime);

      // 9. Atomically register encrypted file + ingest idempotently into inbox_items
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
          log.error({ code: err.code, senderRef }, 'whatsapp_media_store_failed');
          return;
        }
        const code = dbErrorCode(err);
        log.warn({ code: code ?? 'ingest_error', senderRef }, 'whatsapp_ingest_failed');
        if (code === 'quota_exceeded') {
          await inTransaction(deps.pool, async (conn) => {
            await conn.query('SET LOCAL ROLE app_auth');
            await conn.query('SELECT auth.whatsapp_record_drop($1::text, $2::uuid)', [
              msg.providerMessageId,
              sender.company_id,
            ]);
          }).catch(() => undefined);
        }
      }
    } catch {
      // Never leak raw errors, phone numbers, tokens, or message bodies from background tasks.
      log.warn({ code: 'background_error', senderRef }, 'whatsapp_media_background_failed');
    }
  };

  const processTextJob = async (job: Extract<QueuedJob, { kind: 'text' }>): Promise<void> => {
    const { msg, senderRef, log } = job;
    const provider = deps.provider;
    if (!provider || closed) return;

    try {
      const nowDate = now();
      const nowMs = nowDate.getTime();
      const nowSec = Math.floor(nowMs / 1000);

      // Only reply inside Meta's 24-hour customer service window.
      if (!isWithinCustomerServiceWindow(msg.timestamp, nowSec)) {
        return;
      }

      // Linked verified Mosaid users NEVER receive sales qualification replies.
      const resolvedRows = await inTransaction(deps.pool, async (conn) => {
        await conn.query('SET LOCAL ROLE app_auth');
        return conn.query<{ company_id: string }>(
          'SELECT company_id::text FROM auth.whatsapp_resolve_sender($1::text)',
          [msg.senderPhoneE164],
        );
      });
      if (resolvedRows.length > 0 || closed) {
        return;
      }

      const gate = salesBotGuard.allowAndRecord(msg.providerMessageId, senderRef, nowMs);
      if (gate === 'duplicate') {
        return;
      }
      if (gate === 'throttled') {
        log.warn({ code: 'sales_bot_throttled', senderRef }, 'whatsapp_sales_bot_throttled');
        return;
      }

      const replyBody = buildSalesBotReply(msg.body);
      const ac = new AbortController();
      activeControllers.add(ac);
      const timer = setTimeout(() => ac.abort(), downloadTimeoutMs);
      timer.unref?.();

      try {
        await provider.sendText({ toE164: msg.senderPhoneE164, body: replyBody }, ac.signal);
      } catch (err) {
        const code = err instanceof WhatsAppProviderError ? err.code : 'upstream_error';
        log.warn({ code, senderRef }, 'whatsapp_sales_bot_send_failed');
      } finally {
        clearTimeout(timer);
        activeControllers.delete(ac);
      }
    } catch {
      log.warn({ code: 'sales_bot_error', senderRef }, 'whatsapp_sales_bot_background_failed');
    }
  };

  const pumpQueue = (): void => {
    while (!closed && active < concurrency && queue.length > 0) {
      const next = queue.shift();
      if (!next) break;
      active += 1;
      const run = next.kind === 'media' ? processMediaJob(next) : processTextJob(next);
      void run.finally(() => {
        active -= 1;
        pumpQueue();
        notifyDrainIfIdle();
      });
    }
  };

  const enqueueJob = (job: QueuedJob): void => {
    if (closed) {
      job.log.warn({ code: 'queue_closed', senderRef: job.senderRef }, 'whatsapp_media_dropped');
      return;
    }
    if (queue.length >= maxPending) {
      job.log.warn({ code: 'queue_full', senderRef: job.senderRef }, 'whatsapp_media_dropped');
      return;
    }
    queue.push(job);
    pumpQueue();
  };

  const drain = (): Promise<void> => {
    if (active === 0 && queue.length === 0) return Promise.resolve();
    return new Promise((resolve) => {
      drainWaiters.push(resolve);
    });
  };

  app.addHook('onClose', async () => {
    closed = true;
    queue.length = 0;
    for (const ac of activeControllers) {
      ac.abort();
    }
    activeControllers.clear();
    await drain();
  });

  // Encapsulate onSend and raw content-type parser in a Fastify plugin scope so they NEVER leak
  // to sibling routes on the parent Fastify instance.
  void app.register(async (scope) => {
    scope.addHook('onSend', async (_req, reply, payload) => {
      setWebhookHeaders(reply);
      return payload;
    });

    // Preserve exact raw bytes for HMAC-SHA256 verification over the untouched payload.
    scope.removeAllContentTypeParsers();
    scope.addContentTypeParser('*', (req, payload, done) => {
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
    scope.get(
      WHATSAPP_WEBHOOK_ROUTE,
      { logLevel: 'warn', config: { rateLimit } },
      async (req: FastifyRequest, reply: FastifyReply) => {
        if (!enabled) {
          return reply.code(404).send({ code: 'not_found' });
        }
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
          req.log.warn(
            { code: 'verify_token_mismatch' },
            'whatsapp_webhook_verify_failed',
          );
          return reply.code(403).send({ code: 'forbidden' });
        }
        return reply.code(200).type('text/plain; charset=utf-8').send(challenge);
      },
    );

    // POST /webhooks/whatsapp — Signed inbound webhook receiver.
    scope.post(
      WHATSAPP_WEBHOOK_ROUTE,
      { logLevel: 'warn', config: { rateLimit } },
      async (req: FastifyRequest, reply: FastifyReply) => {
        if (!enabled) {
          return reply.code(404).send({ code: 'not_found' });
        }
        // 1. Fail-closed if WHATSAPP_APP_SECRET or provider is unset.
        if (!deps.appSecret || deps.appSecret.trim().length === 0 || !deps.provider) {
          return reply.code(503).send({ code: 'whatsapp_unconfigured' });
        }

        const hashKey = deps.phoneHashKey?.trim() || deps.appSecret;

        const rawBody = req.body;
        if (!Buffer.isBuffer(rawBody)) {
          return reply.code(400).send({ code: 'invalid_payload' });
        }

        // 2. Constant-time HMAC-SHA256 verification over raw body bytes.
        if (!verifyMetaSignature(rawBody, req.headers['x-hub-signature-256'], deps.appSecret)) {
          return reply.code(401).send({ code: 'invalid_signature' });
        }

        // 3. Parse JSON payload; check optional phone_number_id match; ignore other events with 200 OK.
        let payload: unknown;
        try {
          payload = JSON.parse(rawBody.toString('utf8'));
        } catch {
          return reply.code(400).send({ code: 'invalid_payload' });
        }

        const { media: messages, verifications, texts } = extractInboundWebhookMessages(payload, deps.phoneNumberId);
        if (messages.length === 0 && verifications.length === 0 && texts.length === 0) {
          return reply.code(200).send({ ok: true });
        }

        // 3b. Process proof-of-ownership verification messages (MOSAID-XXXXXXXX) synchronously.
        // Always silent 200 OK regardless of outcome (no oracle, NO sales reply).
        for (const vmsg of verifications) {
          const codeHash = createHash('sha256').update(vmsg.code, 'utf8').digest('hex');
          const senderRef = keyedPhoneHash(vmsg.senderPhoneE164, hashKey);
          const rows = await inTransaction(deps.pool, async (conn) => {
            await conn.query('SET LOCAL ROLE app_auth');
            return conn.query<{ outcome: string }>(
              'SELECT outcome FROM auth.whatsapp_verify_link($1::text, $2::text)',
              [vmsg.senderPhoneE164, codeHash],
            );
          });
          const outcome = rows[0]?.outcome ?? 'not_found';
          if (outcome !== 'verified') {
            req.log.warn({ outcome, senderRef }, 'whatsapp_verify_link_rejected');
          }
        }

        // 4. Enqueue media messages and non-code text messages onto the bounded background queue
        //    and return 200 OK immediately.
        for (const msg of messages) {
          const senderRef = keyedPhoneHash(msg.senderPhoneE164, hashKey);
          enqueueJob({ kind: 'media', msg, senderRef, log: req.log });
        }
        for (const tmsg of texts) {
          const senderRef = keyedPhoneHash(tmsg.senderPhoneE164, hashKey);
          enqueueJob({ kind: 'text', msg: tmsg, senderRef, log: req.log });
        }

        // Uniform 200 OK — never leaks sender validity, company existence, duplicates, or RH state.
        return reply.code(200).send({ ok: true });
      },
    );
  });

  return { drain };
}
