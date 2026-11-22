// 0194 S4 (plan docs/superpowers/plans/2026-11-20-credential-onboarding.md §4.1, §5.8, §7): the person's own
// e-mail and password, and the password reset by a confirmed e-mail (built, switched off: no code sender on the
// server -> 503 recovery_unavailable, the web hides the links). Routes, not ops: passwords never travel in an op
// input (client_events keeps those), and a person's own security settings do not depend on the company's plan.
//   POST /v1/web/account/email    { email }           session cookie + fresh PIN -> { status }
//        Only the caller's own row (app.set_my_email has no "person" parameter).
//   POST /v1/web/account/password { current, next }   session cookie + fresh PIN -> { ok: true }
//        The new password's rules first (nothing counted), then the current password COUNTED BEFORE COMPARED
//        on the password counters (auth.begin_password_change; 5 wrong -> the 0193 lock), then
//        auth.change_password. 403 wrong_password for any refusal of the current one. Other devices keep
//        working; the person's unconfirmed browsers end.
//   POST /v1/web/password/reset/available -> { available }  (the web shows the links only when true)
//   POST /v1/web/password/reset/start  { contact } -> always { ok: true } (known or not, confirmed or not; the
//        sending is not awaited). The browser gets an httpOnly reset cookie with a random request token; the
//        database keeps only hashes, and binds the code to that token (hash of token + code).
//   POST /v1/web/password/reset/finish { code, password } -> { ok: true }: rules with no context first, then the
//        code (auth.check_password_reset: counted, 5 tries, 10 minutes), then the personal rule (name, phone,
//        e-mail, company: known only once the code was right), then the new hash (auth.finish_password_reset).
//        No device, no session: the person signs in with the new password + his PIN.
// Nothing secret is logged: Fastify logs no bodies; these handlers log no values (a failed sending logs only
// recovery_send_failed:email[:status]).
import { randomInt } from 'node:crypto';
import {
  RECOVERY_CODE_SECONDS,
  WebAccountEmailAnswer,
  WebAccountEmailBody,
  WebAccountLanguageBody,
  WebAccountPasswordBody,
  WebPasswordResetFinishBody,
  WebPasswordResetStartBody,
  type z,
} from '@erp/contract';
import type { FastifyInstance, FastifyRequest } from 'fastify';
import type { Config } from '../config.js';
import type { DbConn, DbPool } from '../db.js';
import { ApiError } from '../errors.js';
import { inTransaction, setUserContext, accountStepUpFresh, type Session, type SessionResolver } from '../executor.js';
import { cookieValue, type WebCookies } from '../http.js';
import { passwordProblem } from './common-passwords.js';
import { normalisePassword, type PasswordHasher } from './password.js';
import { PASSWORD_IP_MAX_DEFAULT } from './password-routes.js';
import { normaliseContact, requestMailLang, type RecoverySender } from './recovery.js';
import { newToken, sha256hex } from './session.js';

/** Default of RESET_IP_MAX_PER_HOUR: password reset requests per IP and hour. */
export const RESET_IP_MAX_PER_HOUR_DEFAULT = 6;

export interface AccountDeps {
  pool: DbPool;
  passwords: PasswordHasher;
  config: Config;
  cookies: WebCookies;
  sessions: SessionResolver;
  now: () => Date;
  /** The e-mail code sender (the owner-recovery one). null = reset off (503 recovery_unavailable). */
  sender: RecoverySender | null;
  /** Where a failed sending is reported (never the code, never the address). */
  logError: (msg: string) => void;
}

function authTx<T>(pool: DbPool, fn: (conn: DbConn) => Promise<T>): Promise<T> {
  return inTransaction(pool, async (conn) => {
    await conn.query('SET LOCAL ROLE app_auth');
    return fn(conn);
  });
}

function parse<S extends z.ZodType>(schema: S, body: unknown): z.output<S> {
  const r = schema.safeParse(body ?? {});
  if (!r.success) throw new ApiError(400, 'invalid_input');
  return r.data;
}

const codeHash = (token: string, code: string) => sha256hex(`${token}:${code}`);

/** ":<http status>" of a failed provider call, else "" (only the number). */
const sendStatus = (err: unknown) => {
  const m = /recovery_send_status:(\d{3})/.exec(err instanceof Error ? err.message : '');
  return m ? `:${m[1]}` : '';
};

/** A live personal session with a fresh PIN (step-up), else the refusal. Inside the caller's transaction. */
async function freshSession(deps: AccountDeps, conn: DbConn, token: string): Promise<Session> {
  const s = await deps.sessions(conn, token);
  if (!s) throw new ApiError(401, 'no_session');
  if (s.isShop) throw new ApiError(403, 'forbidden_role');
  if (!accountStepUpFresh(s, deps.now())) throw new ApiError(401, 'pin_required');
  return s;
}

export function registerAccountRoutes(app: FastifyInstance, deps: AccountDeps): void {
  const { pool, passwords, config, cookies, sender } = deps;
  const pwPerIp = { rateLimit: { max: config.passwordIpMax ?? PASSWORD_IP_MAX_DEFAULT, timeWindow: 60_000 } };
  const startPerIp = { rateLimit: { max: config.enrolIpMax, timeWindow: 60_000 } };
  const authPerIp = { rateLimit: { max: config.authIpMax, timeWindow: 60_000 } };
  // On top of the per-minute limit: a few reset requests per IP and hour, so one stranger cannot use up the
  // company's daily code cap (auth._company_code_cap) by asking codes for its people one after the other.
  const resetPerIpHour = app.createRateLimit({
    max: config.resetIpMaxPerHour ?? RESET_IP_MAX_PER_HOUR_DEFAULT,
    timeWindow: 3_600_000,
    keyGenerator: (req: FastifyRequest) => `pwreset:${req.ip}`,
  });
  const base = { httpOnly: true, secure: cookies.secure, sameSite: 'strict' as const, path: '/' };

  app.post('/v1/web/account/email', { config: authPerIp }, async (req) => {
    const token = cookieValue(req, cookies.session);
    if (!token) throw new ApiError(401, 'no_session');
    const b = parse(WebAccountEmailBody, req.body);
    const status = await inTransaction(pool, async (conn) => {
      const s = await freshSession(deps, conn, token);
      await setUserContext(conn, s);
      const r = await conn.query<{ status: string }>('SELECT app.set_my_email($1) AS status', [b.email]);
      return r[0]?.status;
    });
    const out = WebAccountEmailAnswer.safeParse({ status });
    if (!out.success) throw new Error('set_my_email_answer');
    return out.data;
  });

  app.post('/v1/web/account/language', { config: authPerIp }, async (req) => {
    const token = cookieValue(req, cookies.session);
    if (!token) throw new ApiError(401, 'no_session');
    const { language } = parse(WebAccountLanguageBody, req.body);
    await inTransaction(pool, async (conn) => {
      const s = await deps.sessions(conn, token);
      if (!s) throw new ApiError(401, 'no_session');
      await setUserContext(conn, s);
      await conn.query('SELECT app.set_my_preferred_language($1)', [language]);
    });
    return { ok: true };
  });

  app.post('/v1/web/account/password', { config: pwPerIp }, async (req, reply) => {
    const token = cookieValue(req, cookies.session);
    if (!token) throw new ApiError(401, 'no_session');
    const b = parse(WebAccountPasswordBody, req.body);
    const tokenHash = sha256hex(token);
    // Cheap checks first: a live session, not a shop phone, a fresh PIN. Then the rules (nothing counted).
    await inTransaction(pool, (conn) => freshSession(deps, conn, token));
    const ctx = (
      await authTx(pool, (c) =>
        c.query<{ display_name: string; phone_e164: string | null; email: string | null; company_name: string; has_password: boolean }>(
          'SELECT display_name, phone_e164, email, company_name, has_password FROM auth.password_change_context($1)',
          [tokenHash],
        ),
      )
    )[0];
    // Not a personal session (a face login on the shared device), or no password of his own (only a sheet).
    if (!ctx) throw new ApiError(403, 'forbidden_role');
    if (!ctx.has_password) return reply.code(403).send({ code: 'wrong_password' });
    const next = normalisePassword(b.next);
    const problem = passwordProblem(next, { name: ctx.display_name, phone: ctx.phone_e164, email: ctx.email, company: ctx.company_name });
    if (problem) return reply.code(400).send({ code: 'weak_password', reason: problem });
    // 1. Count the try (committed before any comparison).
    const rows = await authTx(pool, (c) => c.query<{ pw_hash: string; usable: boolean }>('SELECT pw_hash, usable FROM auth.begin_password_change($1)', [tokenHash]));
    const r = rows[0]?.usable ? rows[0] : null;
    // 2. Compare (or the same work, nothing compared).
    let ok = false;
    if (r) ok = await passwords.verify(normalisePassword(b.current), r.pw_hash);
    else await passwords.dummy();
    const newHash = ok ? await passwords.hash(next) : null;
    // 3. Report.
    const done = await authTx(pool, (c) =>
      c.query<{ ok: boolean }>('SELECT auth.change_password($1, $2, $3, $4) AS ok', [tokenHash, ok, r ? r.pw_hash : null, newHash]),
    );
    if (!ok || done[0]?.ok !== true) return reply.code(403).send({ code: 'wrong_password' });
    return { ok: true as const };
  });

  // Whether this server can send e-mail codes. Nothing is read from the request.
  app.post('/v1/web/password/reset/available', { config: authPerIp }, async () => ({ available: sender !== null }));

  app.post('/v1/web/password/reset/start', { config: startPerIp }, async (req, reply) => {
    if (!sender) return reply.code(503).send({ code: 'recovery_unavailable' });
    const hour = await resetPerIpHour(req);
    if (!hour.isAllowed && hour.isExceeded) throw new ApiError(429, 'rate_limited');
    const b = parse(WebPasswordResetStartBody, req.body);
    const token = newToken();
    const code = String(randomInt(0, 1_000_000)).padStart(6, '0');
    const contact = normaliseContact(b.contact);
    // Only an e-mail can ever get a code: a phone is not even looked up (same answer).
    if (contact?.includes('@')) {
      const rows = await authTx(pool, (c) =>
        c.query<{ destination: string }>('SELECT destination FROM auth.start_password_reset($1, $2, $3)', [contact, sha256hex(token), codeHash(token, code)]),
      );
      const r = rows[0];
      if (r) {
        // Not awaited: the answer takes the same time for a known and an unknown contact; a sender that
        // throws at once never becomes a 500 that only known contacts would get.
        const lang = requestMailLang(req);
        void Promise.resolve()
          .then(() => sender.send({ channel: 'email', to: r.destination, code, lang, purpose: 'password_reset' }))
          .catch((err: unknown) => deps.logError(`recovery_send_failed:email${sendStatus(err)}`));
      }
    }
    reply.setCookie(cookies.reset, token, { ...base, maxAge: RECOVERY_CODE_SECONDS });
    return { ok: true };
  });

  app.post('/v1/web/password/reset/finish', { config: pwPerIp }, async (req, reply) => {
    if (!sender) return reply.code(503).send({ code: 'recovery_unavailable' });
    const b = parse(WebPasswordResetFinishBody, req.body);
    const token = cookieValue(req, cookies.reset);
    if (!token) return reply.code(401).send({ code: 'invalid_code' });
    const password = normalisePassword(b.password);
    // The rules that need nobody's details first: nothing counted, nothing told about the person.
    const plain = passwordProblem(password);
    if (plain) return reply.code(400).send({ code: 'weak_password', reason: plain });
    const req1 = sha256hex(token);
    const ch = codeHash(token, b.code);
    // The code: counted, then compared; right -> what the personal rule needs (the holder of the code only).
    const ctx = (
      await authTx(pool, (c) =>
        c.query<{ display_name: string; phone_e164: string | null; email: string | null; company_name: string }>(
          'SELECT display_name, phone_e164, email, company_name FROM auth.check_password_reset($1, $2)',
          [req1, ch],
        ),
      )
    )[0];
    if (!ctx) return reply.code(401).send({ code: 'invalid_code' });
    const problem = passwordProblem(password, { name: ctx.display_name, phone: ctx.phone_e164, email: ctx.email, company: ctx.company_name });
    if (problem) return reply.code(400).send({ code: 'weak_password', reason: problem });
    const hash = await passwords.hash(password);
    const done = await authTx(pool, (c) => c.query<{ ok: boolean }>('SELECT auth.finish_password_reset($1, $2, $3) AS ok', [req1, ch, hash]));
    if (done[0]?.ok !== true) return reply.code(401).send({ code: 'invalid_code' });
    reply.clearCookie(cookies.reset, base);
    return { ok: true };
  });
}
