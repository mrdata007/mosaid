// The back-office WhatsApp inbox (migration 1612), customer API side: this program holds the WhatsApp access, the admin
// program has neither network nor token. Everything goes through auth.wa_* as app_auth.
//   receiveInbox   one webhook = ONE transaction (messages, number changes, statuses, the capture queue): all of it is
//                  stored or none, so a retry from Meta never loses an alert or a bot answer half way.
//   workers        files (kick at reception + every 30 s, one at a time) and answers queued by the admin program (every
//                  2 s, one at a time, oldest first). An answer is claimed, sent once, closed: refused by Meta = failed;
//                  cut, timed out or 5xx = unknown. Nothing is ever sent twice by itself.
//   makeInboxAlert the phone alert: who kind of person writes, never a number, a name or a text; 150 a day at most.
// Logs: short codes and counts only.
import type { FastifyBaseLogger } from 'fastify';
import { moroccoDay } from '@erp/contract';
import type { DbConn, DbPool } from '../db.js';
import { inTransaction } from '../executor.js';
import type { MalwareScanner } from '../inbox/clamav.js';
import { ADMIN_CLICK_URL, type LeadAlert } from '../lead-alert.js';
import { checkInboxFile } from './inbox-media.js';
import type { InboxMessage, ParsedInbox } from './inbox-parse.js';
import { WhatsAppProviderError, type WhatsAppProvider } from './provider.js';

export type InboxLog = Pick<FastifyBaseLogger, 'warn'>;

export function authTx<T>(pool: DbPool, fn: (conn: DbConn) => Promise<T>): Promise<T> {
  return inTransaction(pool, async (conn) => {
    await conn.query('SET LOCAL ROLE app_auth');
    return fn(conn);
  });
}

// ---------------------------------------------------------------- receiving

export interface InboxReceipt {
  message: InboxMessage;
  outcome: 'new' | 'duplicate' | 'capped' | 'invalid';
  conversationId: string | null;
  alert: boolean;
  knownCustomer: boolean;
  botAllowed: boolean;
  mediaPending: boolean;
  /** The contact's phone when known, even when this message came without it. */
  phone: string | null;
}

/** Stores a parsed webhook. each: work of the same transaction, after each message (the capture queue). Throws = nothing stored. */
export async function receiveInbox(pool: DbPool, parsed: ParsedInbox, each: (conn: DbConn, r: InboxReceipt) => Promise<void>): Promise<InboxReceipt[]> {
  if (parsed.events.length === 0 && parsed.statuses.length === 0) return [];
  return authTx(pool, async (conn) => {
    const out: InboxReceipt[] = [];
    for (const e of parsed.events) {
      if (e.type === 'identity') {
        await conn.query('SELECT auth.wa_identity_changed($1, $2, $3, $4, $5, $6::timestamptz)', [e.providerMessageId, e.oldPhone, e.oldUserId, e.newPhone, e.newUserId, e.at]);
        continue;
      }
      const rows = await conn.query<Omit<InboxReceipt, 'message'>>(
        `SELECT outcome, conversation_id::text AS "conversationId", alert, known_customer AS "knownCustomer",
                bot_allowed AS "botAllowed", media_pending AS "mediaPending", phone
           FROM auth.wa_inbox_receive($1, $2, $3, $4, $5, $6, $7::timestamptz, $8, $9, $10)`,
        [e.providerMessageId, e.phone, e.userId, e.profileName, e.kind, e.body, e.at, e.mediaId, e.fileName, e.botInput === null],
      );
      const r: InboxReceipt = { message: e, ...(rows[0] as Omit<InboxReceipt, 'message'>) };
      out.push(r);
      await each(conn, r);
    }
    for (const s of parsed.statuses) {
      await conn.query('SELECT auth.wa_status($1, $2, $3, $4)', [s.messageId, s.providerMessageId, s.status, s.errorCode]);
    }
    return out;
  });
}

// ---------------------------------------------------------------- alert

export const INBOX_ALERTS_PER_DAY = 150;

/** At most 150 alerts a day (Morocco), kept in memory; the last one says to open the inbox. */
export function makeInboxAlert(alert: LeadAlert | undefined, now: () => Date): (r: Pick<InboxReceipt, 'conversationId' | 'knownCustomer'>) => void {
  let day = '';
  let n = 0;
  return (r) => {
    if (!alert) return;
    const today = moroccoDay(now());
    if (today !== day) {
      day = today;
      n = 0;
    }
    if (n >= INBOX_ALERTS_PER_DAY) return;
    n++;
    const text =
      n === INBOX_ALERTS_PER_DAY
        ? "Beaucoup de messages aujourd'hui : ouvrez la boîte WhatsApp"
        : r.knownCustomer
          ? 'Un client Mosaid vous écrit sur WhatsApp'
          : 'Un prospect vous écrit sur WhatsApp';
    alert(text, { title: 'Mosaid - WhatsApp', tags: 'speech_balloon', click: `${ADMIN_CLICK_URL}whatsapp/${r.conversationId ?? ''}` });
  };
}

// ---------------------------------------------------------------- sending

export type SendOutcome = { outcome: 'failed' | 'unknown'; code: string };

/** A refusal (4xx, or refused before leaving) = failed; anything that may have left = unknown. Codes only, never Meta's text. */
export function sendOutcomeOf(err: unknown): SendOutcome {
  if (!(err instanceof WhatsAppProviderError)) return { outcome: 'unknown', code: 'send_error' };
  if (err.status !== undefined && err.status >= 400 && err.status < 500) {
    return { outcome: 'failed', code: err.metaCode !== undefined ? `meta_${err.metaCode}` : `http_${err.status}` };
  }
  if (err.code.startsWith('invalid_')) return { outcome: 'failed', code: 'invalid_request' };
  return { outcome: 'unknown', code: err.code };
}

export async function closeSend(pool: DbPool, messageId: string, outcome: 'sent' | 'failed' | 'unknown', providerMessageId: string | null, error: string | null): Promise<void> {
  await authTx(pool, (c) => c.query('SELECT auth.wa_send_done($1::uuid, $2, $3, $4)', [messageId, outcome, providerMessageId, error]));
}

export interface Recipient {
  toE164?: string;
  recipient?: string;
}

/** An automatic answer, written in the inbox with its exact text before it leaves. false = the bot must stay silent. */
export async function sendBotMessage(
  pool: DbPool,
  trigger: string,
  text: string,
  send: (to: Recipient & { callbackData: string }) => Promise<{ providerMessageId: string }>,
): Promise<boolean> {
  const rows = await authTx(pool, (c) => c.query<{ id: string; phone: string | null; uid: string | null }>('SELECT message_id::text AS id, phone, wa_user_id AS uid FROM auth.wa_bot_begin($1, $2)', [trigger, text]));
  const row = rows[0];
  if (!row) return false;
  let providerMessageId: string;
  try {
    ({ providerMessageId } = await send({ ...recipientOf(row), callbackData: row.id }));
  } catch (err) {
    const o = sendOutcomeOf(err);
    await closeSend(pool, row.id, o.outcome, null, o.code).catch(() => undefined);
    throw err;
  }
  // a failure here leaves the row "sending": it turns "unknown", and Meta's status says the rest
  await closeSend(pool, row.id, 'sent', providerMessageId, null).catch(() => undefined);
  return true;
}

/** The phone when known, else the WhatsApp user ID. */
const recipientOf = (r: { phone: string | null; uid: string | null }): Recipient => (r.phone !== null ? { toE164: r.phone } : { recipient: r.uid ?? '' });

// ---------------------------------------------------------------- workers

export interface InboxWorkerDeps {
  pool: DbPool;
  provider: WhatsAppProvider;
  scanner: MalwareScanner;
  log: InboxLog;
  maxMediaBytes: number;
  /** Per download and per send. */
  timeoutMs: number;
  mediaPollMs: number;
  replyPollMs: number;
  onIdle: () => void;
}

export interface InboxWorkers {
  /** Fetches the files that are due (a pass already running does one more round). */
  kickFiles(): void;
  /** Sends the answers that wait. */
  kickReplies(): void;
  isIdle(): boolean;
  /** No new work; a send under way is left to finish. */
  stop(): void;
}

/** One pass at a time; asked again meanwhile = one more pass. */
function singleRunner(pass: () => Promise<void>, failed: () => void, onIdle: () => void) {
  let running = false;
  let again = false;
  const kick = (): void => {
    if (running) {
      again = true;
      return;
    }
    running = true;
    void (async () => {
      do {
        again = false;
        try {
          await pass();
        } catch {
          failed();
        }
      } while (again);
      running = false;
      onIdle();
    })();
  };
  return { kick, idle: () => !running };
}

export function startInboxWorkers(deps: InboxWorkerDeps): InboxWorkers {
  const { pool, provider, scanner, log } = deps;
  let stopped = false;
  const downloads = new Set<AbortController>();

  const withTimeout = async <T>(fn: (signal: AbortSignal) => Promise<T>, track?: Set<AbortController>): Promise<T> => {
    const ac = new AbortController();
    track?.add(ac);
    const timer = setTimeout(() => ac.abort(), deps.timeoutMs);
    timer.unref?.();
    try {
      return await fn(ac.signal);
    } finally {
      clearTimeout(timer);
      track?.delete(ac);
    }
  };

  const failFile = async (id: string, reason: string | null, code: string): Promise<void> => {
    log.warn({ code }, 'whatsapp_inbox_file_not_kept');
    await authTx(pool, (c) => c.query('SELECT auth.wa_media_fail($1::uuid, $2)', [id, reason]));
  };

  const oneFile = async (): Promise<boolean> => {
    const rows = await authTx(pool, (c) => c.query<{ id: string; mediaId: string }>('SELECT message_id::text AS id, provider_media_id AS "mediaId" FROM auth.wa_media_claim()'));
    const f = rows[0];
    if (!f) return false;
    let bytes: Buffer;
    try {
      ({ bytes } = await withTimeout((signal) => provider.downloadMedia(f.mediaId, deps.maxMediaBytes, signal), downloads));
    } catch (err) {
      const code = err instanceof WhatsAppProviderError ? err.code : 'upstream_error';
      const reason = code === 'media_too_large' ? 'too_big' : code === 'media_not_found' || code === 'invalid_media_id' || code === 'unsafe_media_url' ? 'gone' : null;
      await failFile(f.id, reason, code);
      return true;
    }
    const check = await checkInboxFile(bytes, scanner, deps.maxMediaBytes);
    if (!check.ok) {
      await failFile(f.id, check.reason === 'retry' ? null : check.reason, check.reason === 'retry' ? 'scanner_unavailable' : check.reason);
      return true;
    }
    const stored = await authTx(pool, (c) => c.query<{ r: string }>('SELECT auth.wa_media_store($1::uuid, $2, $3, $4) AS r', [f.id, check.mime, check.sha256, bytes]));
    if (stored[0]?.r === 'limit') log.warn({ code: 'limit' }, 'whatsapp_inbox_file_not_kept');
    return true;
  };

  const oneReply = async (): Promise<boolean> => {
    const rows = await authTx(pool, (c) => c.query<{ id: string; phone: string | null; uid: string | null; body: string }>('SELECT message_id::text AS id, phone, wa_user_id AS uid, body FROM auth.wa_reply_claim()'));
    const m = rows[0];
    if (!m) return false;
    let providerMessageId: string;
    try {
      ({ providerMessageId } = await withTimeout((signal) => provider.sendText({ ...recipientOf(m), body: m.body, callbackData: m.id }, signal)));
    } catch (err) {
      const o = sendOutcomeOf(err);
      log.warn({ code: o.code, outcome: o.outcome }, 'whatsapp_inbox_reply_not_sent');
      await closeSend(pool, m.id, o.outcome, null, o.code);
      return true;
    }
    await closeSend(pool, m.id, 'sent', providerMessageId, null);
    return true;
  };

  const drainWith = (one: () => Promise<boolean>) => async (): Promise<void> => {
    while (!stopped && (await one()));
  };
  const files = singleRunner(drainWith(oneFile), () => log.warn({ code: 'files_error' }, 'whatsapp_inbox_worker_failed'), deps.onIdle);
  const replies = singleRunner(drainWith(oneReply), () => log.warn({ code: 'replies_error' }, 'whatsapp_inbox_worker_failed'), deps.onIdle);
  const timers = [setInterval(files.kick, deps.mediaPollMs), setInterval(replies.kick, deps.replyPollMs)];
  for (const t of timers) t.unref?.();

  return {
    kickFiles: files.kick,
    kickReplies: replies.kick,
    isIdle: () => files.idle() && replies.idle(),
    stop() {
      stopped = true;
      for (const t of timers) clearInterval(t);
      for (const ac of downloads) ac.abort();
    },
  };
}
