// Owner recovery (0156): the owner who forgot his PIN or is locked out gets a 6-digit code on the phone
// or e-mail of his account and, in the same browser, chooses a new PIN. No other admin is needed.
//   POST /v1/web/recovery/start  { contact }  -> always { ok: true } (known contact or not, same answer;
//        the sending is not awaited, so the time does not tell either). The browser gets an httpOnly
//        recovery cookie holding a random request token; the database keeps only hashes.
//   POST /v1/web/recovery/finish { code }     -> the code is bound to that request (hash of token + code),
//        5 tries, 10 minutes, once. Right -> the browser becomes a new device of the owner (as a web
//        enrolment: the device cookie, needs PIN), the device it held before is revoked.
// Only an owner can recover (auth.start_owner_recovery); the other owners and admins get a notice.
// The code is sent by a RecoverySender. None configured -> 503 recovery_unavailable (production needs a
// real SMS / e-mail provider, Ali's choice). The dev server on loopback logs the code (main.ts).
// E-mail only (no SMS provider, Ali 2026-11-20): a contact that is not an e-mail is refused before any
// lookup (409 recovery_email_only, the same for every phone number: nothing tells whether it is an
// owner's). 0221: the database is told (4th argument): with no SMS a verified e-mail starts a recovery
// even when the owner once chose SMS; a verified e-mail is everyone's default route.
// recovery.set_channel 'sms' on such a server: 409 recovery_email_only (opRefusedByServer, server.ts).
//   POST /v1/web/recovery/channels -> { sms, email } (no cookie): what the web may offer.
import { randomInt } from 'node:crypto';
import { normalizeContact, RECOVERY_CODE_SECONDS, WebEmailCheckBody, WebRecoveryFinishBody, WebRecoveryStartBody } from '@erp/contract';
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import type { Config } from '../config.js';
import type { DbConn, DbPool } from '../db.js';
import { ApiError } from '../errors.js';
import { inTransaction, accountStepUpFresh, type SessionResolver } from '../executor.js';
import { cookieValue, type WebCookies } from '../http.js';
import type { MailLang } from '../mail/templates.js';
import { newToken, sha256hex } from './session.js';
import { DEVICE_COOKIE_SECONDS } from './web-routes.js';

/** The last two carry no code: security e-mails to the owner who gives up the company (1086). */
export type AuthCodePurpose = 'recovery' | 'email_verify' | 'password_reset' | 'owner_transfer_requested' | 'owner_transferred';

export interface RecoveryMessage {
  channel: 'sms' | 'email';
  /** E.164 phone or e-mail address, from the owner's credentials. */
  to: string;
  code: string;
  /** Message language ('fr' default, or 'ar'). */
  lang?: MailLang;
  /** Message purpose (defaults to 'recovery'). */
  purpose?: AuthCodePurpose;
}

/** Picks 'ar' when the request's primary Accept-Language is Arabic, else 'fr'. */
export function requestMailLang(req: FastifyRequest): MailLang {
  const al = req.headers['accept-language'];
  if (typeof al === 'string') {
    const primary = al.split(',')[0]?.trim().toLowerCase() ?? '';
    if (primary === 'ar' || primary.startsWith('ar-')) return 'ar';
  }
  return 'fr';
}

export interface RecoverySender {
  send(m: RecoveryMessage): Promise<void>;
  /** The channels it can send on (httpRecoverySender sets it); absent = both. */
  readonly channels?: ReadonlySet<'sms' | 'email'>;
}

/**
 * An op this server refuses before its SQL because of what it can send (null = let it run). 0221:
 * recovery.set_channel 'sms' with no SMS provider would leave the owner with no working route.
 */
export function opRefusedByServer(name: string, input: unknown, sender: RecoverySender | null): string | null {
  if (name !== 'recovery.set_channel') return null;
  const channel = (input as { channel?: unknown } | null)?.channel;
  // Only an e-mail-only server: with no sender at all nothing is sent anyway (503 on the recovery routes).
  return channel === 'sms' && sender !== null && !senderChannels(sender).sms ? 'recovery_email_only' : null;
}

/** Which channels this server can send codes on (none without a sender). */
export function senderChannels(sender: RecoverySender | null): { sms: boolean; email: boolean } {
  if (!sender) return { sms: false, email: false };
  return { sms: sender.channels?.has('sms') ?? true, email: sender.channels?.has('email') ?? true };
}

/** Dev only (loopback server, insecure cookies): writes the code to stderr instead of sending it. */
export function devLogRecoverySender(write: (line: string) => void = (l) => process.stderr.write(`${l}\n`)): RecoverySender {
  return {
    send(m) {
      if (m.purpose === 'owner_transfer_requested' || m.purpose === 'owner_transferred') {
        write(`[dev] ${m.purpose} e-mail for ${m.channel} …${m.to.slice(-4)}`);
        return Promise.resolve();
      }
      write(`[dev] recovery code for ${m.channel} …${m.to.slice(-4)}: ${m.code}`);
      return Promise.resolve();
    },
  };
}

/** A phone as stored (E.164), a Moroccan 0X number made +212X, or a lower-case e-mail; null = neither. */
export function normaliseContact(raw: string): string | null {
  const s = normalizeContact(raw).trim();
  if (s.includes('@')) {
    const e = s.toLowerCase();
    return /^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(e) && e.length <= 254 ? e : null;
  }
  const digits = s.replace(/[\s.()-]/g, '');
  if (/^\+[1-9][0-9]{7,14}$/.test(digits)) return digits;
  if (/^00[1-9][0-9]{7,14}$/.test(digits)) return `+${digits.slice(2)}`;
  if (/^0[5-7][0-9]{8}$/.test(digits)) return `+212${digits.slice(1)}`;
  return null;
}

const codeHash = (token: string, code: string) => sha256hex(`${token}:${code}`);

/** ":<http status>" of a failed provider call, else "" (only the number: never a body or the code). */
const sendStatus = (err: unknown) => {
  const m = /recovery_send_status:(\d{3})/.exec(err instanceof Error ? err.message : '');
  return m ? `:${m[1]}` : '';
};

function authTx<T>(pool: DbPool, fn: (conn: DbConn) => Promise<T>): Promise<T> {
  return inTransaction(pool, async (conn) => {
    await conn.query('SET LOCAL ROLE app_auth');
    return fn(conn);
  });
}

function parseBody<T>(schema: { safeParse(v: unknown): { success: true; data: T } | { success: false } }, body: unknown): T {
  const r = schema.safeParse(body ?? {});
  if (!r.success) throw new ApiError(400, 'invalid_input');
  return r.data;
}

export interface RecoveryDeps {
  pool: DbPool;
  config: Config;
  cookies: WebCookies;
  sender: RecoverySender | null;
  /** Where a failed sending is reported (never the code). */
  logError: (msg: string) => void;
  /** 0194 STOP 3: the e-mail check start needs a fresh PIN (step-up), now that every person may use it. */
  sessions: SessionResolver;
  now: () => Date;
}

export function registerRecoveryRoutes(app: FastifyInstance, deps: RecoveryDeps): void {
  const { pool, config, cookies, sender } = deps;
  // A code request may send a message: the enrolment limit per IP (default 10 a minute); the database
  // adds 3 codes an hour per owner.
  const startPerIp = { rateLimit: { max: config.enrolIpMax, timeWindow: 60_000 } };
  const finishPerIp = { rateLimit: { max: config.authIpMax, timeWindow: 60_000 } };
  const base = { httpOnly: true, secure: cookies.secure, sameSite: 'strict' as const, path: '/' };

  const channels = senderChannels(sender);

  app.post('/v1/web/recovery/channels', { config: finishPerIp }, async () => channels);

  app.post('/v1/web/recovery/start', { config: startPerIp }, async (req, reply) => {
    if (!sender) return reply.code(503).send({ code: 'recovery_unavailable' });
    const b = parseBody(WebRecoveryStartBody, req.body);
    // No SMS provider: only an e-mail can start a recovery. Decided on the typed text alone, before any
    // lookup, so the answer is the same for every phone number (known or not).
    if (!channels.sms && !b.contact.includes('@')) return reply.code(409).send({ code: 'recovery_email_only' });
    // #144: a shared shop/site device is nobody's own browser: no code is sent from it.
    const sharedCookie = cookieValue(req, cookies.device);
    if (sharedCookie) {
      const shared = await authTx(pool, (c) => c.query('SELECT 1 FROM auth.shared_device($1)', [sha256hex(sharedCookie)]));
      if (shared.length > 0) return reply.code(403).send({ code: 'shared_device' });
    }
    const token = newToken();
    const code = String(randomInt(0, 1_000_000)).padStart(6, '0');
    const contact = normaliseContact(b.contact);
    if (contact) {
      const rows = await authTx(pool, (c) =>
        c.query<{ channel: 'sms' | 'email'; destination: string }>('SELECT channel, destination FROM auth.start_owner_recovery($1, $2, $3, $4)', [
          contact,
          sha256hex(token),
          codeHash(token, code),
          // 0221: no SMS here -> a verified e-mail is the route whatever the stored choice.
          channels.sms,
        ]),
      );
      const r = rows[0];
      if (r && !channels[r.channel]) {
        // Cannot happen with the check above (an e-mail only finds an e-mail route); never sends, never 500.
        deps.logError(`recovery_channel_off:${r.channel}`);
      } else if (r) {
        // Not awaited: the answer takes the same time for a known and an unknown contact. Wrapped so a
        // sender that throws at once never turns into a 500 that only known contacts would get.
        const lang = requestMailLang(req);
        void Promise.resolve()
          .then(() => sender.send({ channel: r.channel, to: r.destination, code, lang, purpose: 'recovery' }))
          .catch((err: unknown) => deps.logError(`recovery_send_failed:${r.channel}${sendStatus(err)}`));
      }
    }
    reply.setCookie(cookies.recovery, token, { ...base, maxAge: RECOVERY_CODE_SECONDS });
    return { ok: true };
  });

  app.post('/v1/web/recovery/finish', { config: finishPerIp }, async (req: FastifyRequest, reply: FastifyReply) => {
    if (!sender) return reply.code(503).send({ code: 'recovery_unavailable' });
    const b = parseBody(WebRecoveryFinishBody, req.body);
    const token = cookieValue(req, cookies.recovery);
    if (!token) return reply.code(401).send({ code: 'invalid_code' });
    const secret = newToken();
    const old = cookieValue(req, cookies.device);
    const oldSession = cookieValue(req, cookies.session);
    // #144: as /v1/web/password/login, a shared shop/site device never becomes (or is replaced by) a person's
    // browser: refused before the code is used, the tablet and its sessions stay as they are.
    if (old) {
      const shared = await authTx(pool, (c) => c.query('SELECT 1 FROM auth.shared_device($1)', [sha256hex(old)]));
      if (shared.length > 0) return reply.code(403).send({ code: 'shared_device' });
    }
    const rows = await authTx(pool, async (c) => {
      const r = await c.query<{ device_id: string }>('SELECT device_id::text AS device_id FROM auth.finish_owner_recovery($1, $2, $3)', [
        sha256hex(token),
        codeHash(token, b.code),
        sha256hex(secret),
      ]);
      // As /v1/web/enrol: the device this browser held before ends (only after a right code).
      if (r[0] && old) await c.query('SELECT auth.revoke_web_device($1)', [sha256hex(old)]);
      if (r[0] && oldSession) await c.query('SELECT auth.revoke_session($1)', [sha256hex(oldSession)]);
      return r;
    });
    if (!rows[0]) return reply.code(401).send({ code: 'invalid_code' });
    reply.clearCookie(cookies.recovery, base);
    reply.clearCookie(cookies.session, base);
    reply.setCookie(cookies.device, secret, { ...base, maxAge: DEVICE_COOKIE_SECONDS });
    return { needsPin: true };
  });

  // The signed-in owner proves his new recovery e-mail: a code sent to it, typed back. Until then the
  // e-mail is not used for recovery (a mistyped address never becomes a way in). 0194: any person (his
  // login e-mail, or an address he claimed from an unconfirmed holder; the database picks where it goes).
  app.post('/v1/web/recovery/email/start', { config: startPerIp }, async (req, reply) => {
    if (!sender) return reply.code(503).send({ code: 'recovery_unavailable' });
    const token = cookieValue(req, cookies.session);
    if (!token) return reply.code(401).send({ code: 'no_session' });
    // 0194 STOP 3: a fresh PIN first (a code is mailed; the company's daily cap is in the database).
    const fresh = await inTransaction(pool, async (conn) => {
      const s = await deps.sessions(conn, token);
      return s ? (accountStepUpFresh(s, deps.now()) ? 'ok' : 'pin_required') : 'no_session';
    });
    if (fresh !== 'ok') return reply.code(401).send({ code: fresh });
    const code = String(randomInt(0, 1_000_000)).padStart(6, '0');
    const rows = await authTx(pool, (c) =>
      c.query<{ destination: string }>('SELECT destination FROM auth.start_email_check($1, $2)', [sha256hex(token), sha256hex(`${token}:${code}`)]),
    );
    const r = rows[0];
    if (!r) return reply.code(409).send({ code: 'invalid_code' });
    try {
      await sender.send({ channel: 'email', to: r.destination, code, lang: requestMailLang(req), purpose: 'email_verify' });
    } catch (err) {
      deps.logError(`recovery_send_failed:email${sendStatus(err)}`);
      return reply.code(503).send({ code: 'recovery_unavailable' });
    }
    return { ok: true };
  });

  app.post('/v1/web/recovery/email/finish', { config: finishPerIp }, async (req, reply) => {
    if (!sender) return reply.code(503).send({ code: 'recovery_unavailable' });
    const b = parseBody(WebEmailCheckBody, req.body);
    const token = cookieValue(req, cookies.session);
    if (!token) return reply.code(401).send({ code: 'no_session' });
    const rows = await authTx(pool, (c) =>
      c.query<{ ok: boolean }>('SELECT auth.finish_email_check($1, $2) AS ok', [sha256hex(token), sha256hex(`${token}:${b.code}`)]),
    );
    if (rows[0]?.ok !== true) return reply.code(401).send({ code: 'invalid_code' });
    return { ok: true };
  });
}
