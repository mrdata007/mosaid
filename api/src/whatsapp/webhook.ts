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
import type { LeadAlert } from '../lead-alert.js';
import {
  storeEncryptedWhatsAppMedia,
  validateWhatsAppMedia,
  WHATSAPP_MAX_MEDIA_BYTES,
  WhatsAppMediaError,
} from './media.js';
import { WhatsAppProviderError, type WhatsAppProvider } from './provider.js';
import {
  buildSalesBotMessage,
  isPotentialVerifyCodeText,
  isWithinCustomerServiceWindow,
  SalesBotGuard,
} from './sales-bot.js';

export const WHATSAPP_WEBHOOK_ROUTE = '/webhooks/whatsapp';
const MAX_WEBHOOK_BODY_BYTES = 1024 * 1024; // 1 MiB JSON envelope ceiling
const DOWNLOAD_TIMEOUT_MS = 15_000;
const DEFAULT_IP_MAX_PER_MIN = 300;
const DEFAULT_QUEUE_CONCURRENCY = 4;
const DEFAULT_QUEUE_MAX_PENDING = 100;
const DEFAULT_MEDIA_POLL_MS = 30_000;
const MAX_MEDIA_ATTEMPTS = 10;
const FAILED_PURGE_INTERVAL_MS = 60 * 60 * 1000; // 1 hour
const FAILED_PURGE_RETENTION_DAYS = 30;
const ALERT_COOLDOWN_MS = 5 * 60 * 1000; // 5 minutes per error code
const ALERT_CODE_RE = /^[a-z0-9_:-]{1,48}$/i;
const FAILED_NOTICE_INFECTED =
  "Votre document n'a pas pu être accepté pour des raisons de sécurité. Vérifiez le fichier avant de le renvoyer.\n" +
  'لم يتم قبول المستند لأسباب أمنية. يرجى التحقق من الملف قبل إعادة إرساله.';
const FAILED_NOTICE_GENERIC =
  "Votre document n'a pas pu être traité pour le moment. Merci de le renvoyer ou de le déposer sur https://app.mosaid.ma\n" +
  'تعذر معالجة المستند حالياً. يرجى إعادة إرساله أو رفعه عبر https://app.mosaid.ma';
const PERMANENT_DOWNLOAD_ERROR_CODES = new Set([
  'invalid_media_id',
  'media_too_large',
  'media_not_found',
  'unsafe_media_url',
]);
const PERMANENT_MEDIA_ERROR_CODES = new Set([
  'empty_media',
  'media_too_large',
  'unsupported_media_type',
  'infected_file',
]);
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
  /** Optional per-IP rate limit per minute (default 300). */
  ipMaxPerMin?: number;
  /** Optional override for tests (default 5 MB). */
  maxMediaBytes?: number;
  /** Optional download timeout in ms (default 15s). */
  downloadTimeoutMs?: number;
  /** Optional media worker concurrency (default 4). */
  queueConcurrency?: number;
  /** Optional sales bot bounded queue max pending jobs (default 100). */
  queueMaxPending?: number;
  /** Optional periodic DB poll interval for pending media retries in ms (default 30s). */
  mediaPollMs?: number;
  /** Optional clock override for deterministic tests (default () => new Date()). */
  now?: () => Date;
  /** Optional sales bot kill switch (default true). */
  salesBotEnabled?: boolean;
  /** Optional sales bot max replies per hour per phone hash (default 10). */
  salesBotMaxPerHour?: number;
  /** Optional sales bot max replies per 24h day per phone hash (default 30). */
  salesBotMaxPerDay?: number;
  /** Optional zero-PII operational alert hook (e.g. ntfy) called when a media row enters status='failed'. */
  alert?: LeadAlert;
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
          interactive?: {
            button_reply?: { id?: unknown };
            list_reply?: { id?: unknown };
          };
          image?: { id?: unknown; caption?: unknown };
          document?: { id?: unknown; caption?: unknown };
        };
        if (typeof m.id !== 'string' || !PROVIDER_MSG_ID_RE.test(m.id.trim())) continue;
        const phone = normalizeWaPhoneE164(m.from);
        if (!phone) continue;

        if (m.type === 'interactive') {
          const rawReplyId =
            typeof m.interactive?.button_reply?.id === 'string'
              ? m.interactive.button_reply.id
              : typeof m.interactive?.list_reply?.id === 'string'
                ? m.interactive.list_reply.id
                : '';
          const cleanId = rawReplyId.trim();
          if (cleanId.length > 0 && cleanId.length <= 200) {
            const timestamp =
              typeof m.timestamp === 'string'
                ? m.timestamp.trim()
                : typeof m.timestamp === 'number' && Number.isFinite(m.timestamp)
                  ? String(Math.trunc(m.timestamp))
                  : null;
            result.texts.push({
              providerMessageId: m.id.trim(),
              senderPhoneE164: phone,
              body: cleanId,
              timestamp,
            });
          }
          continue;
        }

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

/**
 * Returns provider_message_ids from a webhook payload whose message is a `document` that is not
 * explicitly labeled as an image MIME type, so enqueue can default uncaptioned PDFs to 'invoice'
 * without altering the exported ParsedInboundMediaMessage shape.
 */
function collectPdfHintMessageIds(payload: unknown): Set<string> {
  const ids = new Set<string>();
  if (!payload || typeof payload !== 'object') return ids;
  const entries = (payload as { entry?: unknown }).entry;
  if (!Array.isArray(entries)) return ids;
  for (const entry of entries) {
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
        const m = msg as { id?: unknown; type?: unknown; document?: { mime_type?: unknown } };
        if (m.type !== 'document' || typeof m.id !== 'string') continue;
        const mime = typeof m.document?.mime_type === 'string' ? m.document.mime_type.trim().toLowerCase() : '';
        if (!mime.startsWith('image/')) {
          ids.add(m.id.trim());
        }
      }
    }
  }
  return ids;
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
  const mediaPollMs = Math.max(100, deps.mediaPollMs ?? DEFAULT_MEDIA_POLL_MS);
  const salesBotEnabled = deps.salesBotEnabled ?? true;
  const now = deps.now ?? (() => new Date());
  const salesBotGuard = new SalesBotGuard({
    maxPerHour: deps.salesBotMaxPerHour,
    maxPerDay: deps.salesBotMaxPerDay,
  });
  const rateLimit = { max: ipMaxPerMin, timeWindow: 60_000 };

  interface PendingMediaRow {
    provider_message_id: string;
    company_id: string;
    user_id: string;
    media_id: string;
    caption: string | null;
    mode: WhatsAppCaptureMode;
    attempts: number;
  }

  interface SalesJob {
    msg: ParsedInboundTextMessage;
    senderRef: string;
    log: FastifyRequest['log'];
  }

  interface FailedNotificationTarget {
    status: string;
    last_error: string | null;
    sender_phone_e164: string | null;
    within_24h: boolean;
    already_notified: boolean;
  }

  interface ExpiredMediaRow {
    provider_message_id: string;
    last_error: string | null;
    sender_phone_e164: string | null;
    within_24h: boolean;
  }

  const salesQueue: SalesJob[] = [];
  const activeControllers = new Set<AbortController>();
  const drainWaiters: Array<() => void> = [];
  const lastAlertAtByCode = new Map<string, number>();
  let activeMedia = 0;
  let claimingMedia = false;
  let maintenanceRunning = false;
  let lastPurgeAtMs = 0;
  let activeSales = 0;
  let closed = false;
  const baseLog = app.log;

  const isIdle = (): boolean =>
    !claimingMedia && !maintenanceRunning && activeMedia === 0 && activeSales === 0 && salesQueue.length === 0;

  const notifyDrainIfIdle = (): void => {
    if (isIdle()) {
      while (drainWaiters.length > 0) {
        drainWaiters.shift()?.();
      }
    }
  };

  const sanitizeAlertCode = (raw: string | null | undefined): string => {
    const trimmed = typeof raw === 'string' ? raw.trim() : '';
    return ALERT_CODE_RE.test(trimmed) ? trimmed : 'error';
  };

  const notifyFailedMedia = async (
    msgId: string,
    errorCode: string,
    preloaded?: FailedNotificationTarget,
  ): Promise<void> => {
    let target = preloaded;
    if (!target) {
      try {
        const rows = await inTransaction(deps.pool, async (conn) => {
          await conn.query('SET LOCAL ROLE app_auth');
          return conn.query<FailedNotificationTarget>(
            `SELECT status, last_error, sender_phone_e164, within_24h, already_notified
               FROM auth.whatsapp_failed_notification_target($1::text)`,
            [msgId],
          );
        });
        target = rows[0];
      } catch {
        baseLog.warn({ code: 'failed_target_lookup_error' }, 'whatsapp_failed_notify_lookup_failed');
        return;
      }
    }
    if (!target || target.status !== 'failed') return;

    const safeCode = sanitizeAlertCode(target.last_error ?? errorCode);
    if (deps.alert) {
      const nowMs = now().getTime();
      const prevAt = lastAlertAtByCode.get(safeCode);
      if (prevAt === undefined || nowMs - prevAt >= ALERT_COOLDOWN_MS) {
        lastAlertAtByCode.set(safeCode, nowMs);
        try {
          deps.alert(`Mosaid WhatsApp capture : 1 document en échec (${safeCode})`, {
            title: 'Mosaid - WhatsApp capture',
            tags: 'warning',
          });
        } catch {
          baseLog.warn({ code: 'alert_error' }, 'whatsapp_failed_alert_error');
        }
      }
    }

    if (target.within_24h && !target.already_notified && target.sender_phone_e164 && deps.provider) {
      const body = safeCode === 'infected_file' ? FAILED_NOTICE_INFECTED : FAILED_NOTICE_GENERIC;
      const ac = new AbortController();
      activeControllers.add(ac);
      const timer = setTimeout(() => ac.abort(), downloadTimeoutMs);
      timer.unref?.();
      let sent = false;
      try {
        await deps.provider.sendText({ toE164: target.sender_phone_e164, body }, ac.signal);
        sent = true;
      } catch (err) {
        const code = err instanceof WhatsAppProviderError ? err.code : 'upstream_error';
        baseLog.warn({ code }, 'whatsapp_failed_sender_notice_error');
      } finally {
        clearTimeout(timer);
        activeControllers.delete(ac);
      }
      if (sent) {
        await inTransaction(deps.pool, async (conn) => {
          await conn.query('SET LOCAL ROLE app_auth');
          await conn.query('SELECT auth.whatsapp_mark_sender_notified($1::text)', [msgId]);
        }).catch(() => undefined);
      }
    }
  };

  const completePendingMedia = async (providerMessageId: string): Promise<void> => {
    await inTransaction(deps.pool, async (conn) => {
      await conn.query('SET LOCAL ROLE app_auth');
      await conn.query('SELECT auth.whatsapp_complete_pending_media($1::text)', [providerMessageId]);
    }).catch(() => undefined);
  };

  const failPendingMedia = async (
    providerMessageId: string,
    errorCode: string,
    permanent: boolean,
    attempts: number,
  ): Promise<void> => {
    await inTransaction(deps.pool, async (conn) => {
      await conn.query('SET LOCAL ROLE app_auth');
      await conn.query('SELECT auth.whatsapp_fail_pending_media($1::text, $2::text, $3::boolean)', [
        providerMessageId,
        errorCode,
        permanent,
      ]);
    }).catch(() => undefined);

    if (permanent || attempts >= MAX_MEDIA_ATTEMPTS) {
      await notifyFailedMedia(providerMessageId, errorCode);
    }
  };

  const processMediaRow = async (row: PendingMediaRow): Promise<void> => {
    const provider = deps.provider;
    if (!provider || closed) return;
    const msgId = row.provider_message_id;
    const msgRef = createHash('sha256').update(msgId, 'utf8').digest('hex').slice(0, 12);

    try {
      // 1. Pre-download dedup on provider_message_id.
      const seenRows = await inTransaction(deps.pool, async (conn) => {
        await conn.query('SET LOCAL ROLE app_auth');
        return conn.query<{ seen: boolean }>('SELECT auth.whatsapp_message_seen($1::text) AS seen', [msgId]);
      });
      if (seenRows[0]?.seen) {
        await completePendingMedia(msgId);
        return;
      }
      if (closed) return;

      // 2. Check rate-limit quota BEFORE downloading media from Meta; record drop cleanly without PII.
      const quotaRows = await inTransaction(deps.pool, async (conn) => {
        await conn.query('SET LOCAL ROLE app_auth');
        return conn.query<{ status: string }>(
          'SELECT auth.whatsapp_check_quota($1::uuid, $2::uuid) AS status',
          [row.company_id, row.user_id],
        );
      });
      const quotaStatus = quotaRows[0]?.status ?? 'invalid_input';
      if (quotaStatus !== 'ok') {
        await inTransaction(deps.pool, async (conn) => {
          await conn.query('SET LOCAL ROLE app_auth');
          await conn.query('SELECT auth.whatsapp_record_drop($1::text, $2::uuid)', [msgId, row.company_id]);
        });
        await failPendingMedia(msgId, 'quota_exceeded', true, row.attempts);
        baseLog.warn(
          { code: 'quota_exceeded', reason: quotaStatus, msgRef },
          'whatsapp_media_quota_dropped',
        );
        return;
      }

      // 3. Download media with timeout, shutdown abort & hard 5 MB cap.
      const ac = new AbortController();
      activeControllers.add(ac);
      const timer = setTimeout(() => ac.abort(), downloadTimeoutMs);
      timer.unref?.();

      let downloadedBytes: Buffer;
      try {
        const dl = await provider.downloadMedia(row.media_id, maxMediaBytes, ac.signal);
        downloadedBytes = dl.bytes;
      } catch (err) {
        const code = err instanceof WhatsAppProviderError ? err.code : 'upstream_error';
        baseLog.warn({ code, msgRef, attempts: row.attempts }, 'whatsapp_media_download_failed');
        if (!closed) {
          const permanent = PERMANENT_DOWNLOAD_ERROR_CODES.has(code);
          await failPendingMedia(msgId, code, permanent, row.attempts);
        }
        return;
      } finally {
        clearTimeout(timer);
        activeControllers.delete(ac);
      }

      if (closed) return;

      // 4. Sniff magic bytes & run ClamAV (fail-closed: scanner_unavailable retries later without storing).
      let validated;
      try {
        validated = await validateWhatsAppMedia(downloadedBytes, scanner, maxMediaBytes);
      } catch (err) {
        const code = err instanceof WhatsAppMediaError ? err.code : 'unsupported_media_type';
        baseLog.warn({ code, msgRef, attempts: row.attempts }, 'whatsapp_media_rejected');
        const permanent = PERMANENT_MEDIA_ERROR_CODES.has(code);
        await failPendingMedia(msgId, code, permanent, row.attempts);
        return;
      }

      if (closed) return;

      // 5. Preserve the queued capture mode so requeued rows (whose caption was scrubbed
      //    to NULL on failure) never lose their original mode.
      const mode = row.mode;

      // 6. Atomically register encrypted file + ingest idempotently into inbox_items
      //    (channel = 'whatsapp', hr_gate = 'pending').
      try {
        await storeEncryptedWhatsAppMedia({
          pool: deps.pool,
          files: deps.files,
          masterKey: deps.masterKey,
          companyId: row.company_id,
          userId: row.user_id,
          media: validated,
          ingestInTx: async (conn, fileId) => {
            const dupCheck = await conn.query<{ seen: boolean }>(
              'SELECT auth.whatsapp_message_seen($1::text) AS seen',
              [msgId],
            );
            if (dupCheck[0]?.seen) {
              return { itemId: null, skipFile: true };
            }
            const rows = await conn.query<{ item_id: string | null }>(
              `SELECT auth.whatsapp_ingest_once(
                 $1::text, $2::uuid, $3::uuid, $4::uuid, $5::text, $6::text
               )::text AS item_id`,
              [msgId, row.company_id, row.user_id, fileId, mode, row.caption],
            );
            return { itemId: rows[0]?.item_id ?? null };
          },
        });
        await completePendingMedia(msgId);
      } catch (err) {
        if (err instanceof WhatsAppMediaError) {
          baseLog.error({ code: err.code, msgRef }, 'whatsapp_media_store_failed');
          await failPendingMedia(msgId, err.code, true, row.attempts);
          return;
        }
        const code = dbErrorCode(err);
        baseLog.warn({ code: code ?? 'ingest_error', msgRef }, 'whatsapp_ingest_failed');
        if (code === 'quota_exceeded') {
          await inTransaction(deps.pool, async (conn) => {
            await conn.query('SET LOCAL ROLE app_auth');
            await conn.query('SELECT auth.whatsapp_record_drop($1::text, $2::uuid)', [msgId, row.company_id]);
          }).catch(() => undefined);
          await failPendingMedia(msgId, 'quota_exceeded', true, row.attempts);
        } else if (code !== null) {
          await failPendingMedia(msgId, code, true, row.attempts);
        } else {
          await failPendingMedia(msgId, 'ingest_error', false, row.attempts);
        }
      }
    } catch {
      // Never leak raw errors, phone numbers, tokens, or message bodies from background tasks.
      baseLog.warn({ code: 'background_error', msgRef }, 'whatsapp_media_background_failed');
      if (!closed) {
        await failPendingMedia(msgId, 'background_error', false, row.attempts);
      }
    }
  };

  let kickMediaPending = false;
  const kickMediaWorker = (): void => {
    if (closed || !deps.provider) return;
    if (claimingMedia) {
      kickMediaPending = true;
      return;
    }
    const freeSlots = concurrency - activeMedia;
    if (freeSlots <= 0) return;
    claimingMedia = true;
    void (async () => {
      try {
        const claimed = await inTransaction(deps.pool, async (conn) => {
          await conn.query('SET LOCAL ROLE app_auth');
          return conn.query<PendingMediaRow>(
            `SELECT provider_message_id, company_id::text, user_id::text, media_id, caption, mode, attempts
               FROM auth.whatsapp_claim_pending_media($1::integer)`,
            [freeSlots],
          );
        });
        for (const row of claimed) {
          if (closed) break;
          activeMedia += 1;
          void processMediaRow(row).finally(() => {
            activeMedia -= 1;
            kickMediaWorker();
            notifyDrainIfIdle();
          });
        }
      } catch {
        baseLog.warn({ code: 'media_claim_error' }, 'whatsapp_media_claim_failed');
      } finally {
        claimingMedia = false;
        if (kickMediaPending && !closed && activeMedia < concurrency) {
          kickMediaPending = false;
          kickMediaWorker();
        }
        notifyDrainIfIdle();
      }
    })();
  };

  const processTextJob = async (job: SalesJob): Promise<void> => {
    const { msg, senderRef, log } = job;
    const provider = deps.provider;
    if (!provider || closed || !salesBotEnabled) return;

    try {
      const nowDate = now();
      const nowMs = nowDate.getTime();
      const nowSec = Math.floor(nowMs / 1000);

      // Only reply inside Meta's 24-hour customer service window.
      if (!isWithinCustomerServiceWindow(msg.timestamp, nowSec)) {
        return;
      }

      // Never reply with the sales bot to potential/mistyped verification codes.
      if (isPotentialVerifyCodeText(msg.body)) {
        return;
      }

      // Numbers with ANY link row (pending, verified, or revoked) NEVER receive sales replies.
      const linkRows = await inTransaction(deps.pool, async (conn) => {
        await conn.query('SET LOCAL ROLE app_auth');
        return conn.query<{ linked: boolean }>(
          'SELECT auth.whatsapp_has_any_link($1::text) AS linked',
          [msg.senderPhoneE164],
        );
      });
      if (linkRows[0]?.linked || closed) {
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

      const outbound = buildSalesBotMessage(msg.body);
      const ac = new AbortController();
      activeControllers.add(ac);
      const timer = setTimeout(() => ac.abort(), downloadTimeoutMs);
      timer.unref?.();

      try {
        if (outbound.kind === 'text') {
          await provider.sendText(
            { toE164: msg.senderPhoneE164, body: outbound.body, previewUrl: outbound.previewUrl },
            ac.signal,
          );
        } else if (provider.sendInteractive) {
          try {
            if (outbound.kind === 'button') {
              await provider.sendInteractive(
                {
                  kind: 'button',
                  toE164: msg.senderPhoneE164,
                  headerImageUrl: outbound.headerImageUrl,
                  body: outbound.body,
                  footer: outbound.footer,
                  buttons: outbound.buttons,
                },
                ac.signal,
              );
            } else {
              await provider.sendInteractive(
                {
                  kind: 'list',
                  toE164: msg.senderPhoneE164,
                  headerText: outbound.headerText,
                  body: outbound.body,
                  footer: outbound.footer,
                  buttonText: outbound.buttonText,
                  sectionTitle: outbound.sectionTitle,
                  rows: outbound.rows,
                },
                ac.signal,
              );
            }
          } catch (err) {
            if (err instanceof WhatsAppProviderError && err.code === 'upstream_error' && !closed && !ac.signal.aborted) {
              log.warn({ code: err.code, senderRef }, 'whatsapp_sales_bot_interactive_fallback');
              await provider.sendText(
                { toE164: msg.senderPhoneE164, body: outbound.fallbackText, previewUrl: false },
                ac.signal,
              );
            } else {
              throw err;
            }
          }
        } else {
          await provider.sendText(
            { toE164: msg.senderPhoneE164, body: outbound.fallbackText, previewUrl: false },
            ac.signal,
          );
        }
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

  const pumpSalesQueue = (): void => {
    while (!closed && activeSales < concurrency && salesQueue.length > 0) {
      const next = salesQueue.shift();
      if (!next) break;
      activeSales += 1;
      void processTextJob(next).finally(() => {
        activeSales -= 1;
        pumpSalesQueue();
        notifyDrainIfIdle();
      });
    }
  };

  const enqueueSalesJob = (job: SalesJob): void => {
    if (closed || !salesBotEnabled) return;
    if (salesQueue.length >= maxPending) {
      job.log.warn({ code: 'sales_queue_full', senderRef: job.senderRef }, 'whatsapp_sales_bot_dropped');
      return;
    }
    salesQueue.push(job);
    pumpSalesQueue();
  };

  const runMediaPass = (): void => {
    if (closed || !enabled || !deps.provider) return;
    if (maintenanceRunning) {
      kickMediaWorker();
      return;
    }
    maintenanceRunning = true;
    void (async () => {
      try {
        // 1. Expire rows stuck at attempts >= 10 past next_retry_at (crash recovery) and notify.
        const expired = await inTransaction(deps.pool, async (conn) => {
          await conn.query('SET LOCAL ROLE app_auth');
          return conn.query<ExpiredMediaRow>(
            `SELECT provider_message_id, last_error, sender_phone_e164, within_24h
               FROM auth.whatsapp_expire_stuck_media()`,
          );
        });
        for (const row of expired) {
          if (closed) break;
          await notifyFailedMedia(row.provider_message_id, row.last_error ?? 'max_attempts_exceeded', {
            status: 'failed',
            last_error: row.last_error ?? 'max_attempts_exceeded',
            sender_phone_e164: row.sender_phone_e164,
            within_24h: row.within_24h,
            already_notified: false,
          });
        }

        // 2. Throttled automatic 30-day purge of failed rows (startup tick + at most once per hour).
        const nowMs = now().getTime();
        if (lastPurgeAtMs === 0 || nowMs - lastPurgeAtMs >= FAILED_PURGE_INTERVAL_MS) {
          lastPurgeAtMs = nowMs;
          const purgedRows = await inTransaction(deps.pool, async (conn) => {
            await conn.query('SET LOCAL ROLE app_auth');
            return conn.query<{ purged: number }>(
              'SELECT auth.whatsapp_purge_failed_media($1::integer, false) AS purged',
              [FAILED_PURGE_RETENTION_DAYS],
            );
          });
          const purged = purgedRows[0]?.purged ?? 0;
          if (purged > 0) {
            baseLog.info({ purged }, 'whatsapp_failed_media_purged');
          }
        }
      } catch {
        baseLog.warn({ code: 'media_maintenance_error' }, 'whatsapp_media_maintenance_failed');
      } finally {
        maintenanceRunning = false;
        kickMediaWorker();
        notifyDrainIfIdle();
      }
    })();
  };

  const pollTimer = setInterval(() => {
    runMediaPass();
  }, mediaPollMs);
  pollTimer.unref?.();

  const drain = (): Promise<void> => {
    if (isIdle()) {
      return Promise.resolve();
    }
    return new Promise((resolve) => {
      drainWaiters.push(resolve);
    });
  };

  app.addHook('onClose', async () => {
    closed = true;
    clearInterval(pollTimer);
    salesQueue.length = 0;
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

        // 4. Durably persist inbound media messages in Postgres BEFORE returning 200 OK.
        //    If persistence fails, answer 503 so Meta retries (never drop media silently).
        let persistedAnyMedia = false;
        const pdfHintIds = messages.length > 0 ? collectPdfHintMessageIds(payload) : null;
        for (const msg of messages) {
          const initialMode = detectCaptureMode(
            msg.caption,
            pdfHintIds?.has(msg.providerMessageId) ? 'application/pdf' : undefined,
          );
          try {
            const rows = await inTransaction(deps.pool, async (conn) => {
              await conn.query('SET LOCAL ROLE app_auth');
              return conn.query<{ enqueued: boolean }>(
                `SELECT auth.whatsapp_enqueue_media(
                   $1::text, $2::text, $3::text, $4::text, $5::text
                 ) AS enqueued`,
                [msg.providerMessageId, msg.senderPhoneE164, msg.mediaId, msg.caption, initialMode],
              );
            });
            if (rows[0]?.enqueued) persistedAnyMedia = true;
          } catch {
            req.log.error({ code: 'media_persist_failed' }, 'whatsapp_media_enqueue_failed');
            return reply.code(503).send({ code: 'storage_unavailable' });
          }
        }
        if (persistedAnyMedia) {
          kickMediaWorker();
        }

        // 5. Enqueue non-code text messages onto the separate bounded sales queue (when enabled).
        if (salesBotEnabled) {
          for (const tmsg of texts) {
            if (isPotentialVerifyCodeText(tmsg.body)) continue;
            const senderRef = keyedPhoneHash(tmsg.senderPhoneE164, hashKey);
            enqueueSalesJob({ msg: tmsg, senderRef, log: req.log });
          }
        }

        // Uniform 200 OK — never leaks sender validity, company existence, duplicates, or RH state.
        return reply.code(200).send({ ok: true });
      },
    );
  });

  return { drain };
}
