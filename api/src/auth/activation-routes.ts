// The activation link, the person's side (1380; contract/src/activation.ts, migration 1380).
//   POST /v1/web/activate/peek { token } -> { live, company }
//        The page asks whether the link is alive. Marks "opened" and consumes NOTHING (mail scanners pre-open links;
//        the token is after the # of the address, so it reaches no server log). A malformed token and an unknown one
//        answer exactly as an expired one: { live: false, company: null }.
//   POST /v1/web/activate { token, phone } -> { email, name }
//        The person types the phone number the account was made for. Counted BEFORE compared (auth.redeem_activation, the
//        counter commits); the fifth wrong number kills the link. A right number makes THIS browser the person's device
//        (device cookie, must_setup, the 24 h set-up right), exactly what a right access sheet does, and the existing
//        POST /v1/web/setup / PIN screens walk on. Answers:
//          401 activation_invalid  unknown / used / revoked / expired / five wrong numbers / seat already set up: ONE
//                                  answer, after the same hashing work as a right try (no timing or content oracle)
//          401 wrong_phone         the number is not the seat's (a person of the same company's other seat included)
//          403 shared_device       a company's shared device never becomes a person's browser (nothing counted)
//        Session fixation: the browser's previous device and session end, only after a right number, as the password
//        login does. Limits: per IP (PASSWORD_IP_MAX_PER_MIN), per token (10 a minute) and per device cookie.
// The token is never logged and never stored (the database keeps its SHA-256); bodies are not logged.
import { STANDALONE_HEADER, WebActivationBody, WebActivationPeekBody, ActivationToken, type z } from '@erp/contract';
import type { FastifyInstance, FastifyRequest } from 'fastify';
import type { Config } from '../config.js';
import type { DbConn, DbPool } from '../db.js';
import { ApiError } from '../errors.js';
import { inTransaction } from '../executor.js';
import { cookieValue, type WebCookies } from '../http.js';
import { PASSWORD_IP_MAX_DEFAULT } from './password-routes.js';
import type { PasswordHasher } from './password.js';
import { newToken, sha256hex } from './session.js';
import { DEVICE_COOKIE_SECONDS } from './web-routes.js';

export interface ActivationDeps {
  pool: DbPool;
  passwords: PasswordHasher;
  config: Config;
  cookies: WebCookies;
}

/** Tries per token and minute (the database's own five-wrong-numbers rule comes on top). */
export const ACTIVATION_TOKEN_MAX_PER_MIN = 10;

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

/** The token as typed, else a stable key for the limit (never stored, never logged). */
const tokenKey = (req: FastifyRequest): string => {
  const t = (req.body as { token?: unknown } | undefined)?.token;
  return sha256hex(typeof t === 'string' ? t : '');
};

export function registerActivationRoutes(app: FastifyInstance, deps: ActivationDeps): void {
  const { pool, passwords, config, cookies } = deps;
  const perIp = { rateLimit: { max: config.passwordIpMax ?? PASSWORD_IP_MAX_DEFAULT, timeWindow: 60_000 } };
  const base = { httpOnly: true, secure: cookies.secure, sameSite: 'strict' as const, path: '/' };

  // two budgets per token: page loads (peek) never eat the person's phone tries (activate)
  const perToken = app.createRateLimit({
    max: ACTIVATION_TOKEN_MAX_PER_MIN,
    timeWindow: 60_000,
    keyGenerator: (req: FastifyRequest) => `acttok:${tokenKey(req)}`,
  });
  const perTokenPeek = app.createRateLimit({
    max: ACTIVATION_TOKEN_MAX_PER_MIN,
    timeWindow: 60_000,
    keyGenerator: (req: FastifyRequest) => `actpeek:${tokenKey(req)}`,
  });
  const perDevice = app.createRateLimit({
    max: config.authDeviceMax,
    timeWindow: 60_000,
    keyGenerator: (req: FastifyRequest) => `actdev:${sha256hex(cookieValue(req, cookies.device) ?? 'none')}`,
  });
  const limit = async (limiter: typeof perToken, req: FastifyRequest) => {
    const r = await limiter(req);
    if (!r.isAllowed && r.isExceeded) throw new ApiError(429, 'rate_limited');
  };

  app.post('/v1/web/activate/peek', { config: perIp }, async (req) => {
    const b = WebActivationPeekBody.safeParse(req.body ?? {});
    await limit(perTokenPeek, req);
    if (!b.success) return { live: false, company: null };
    const rows = await authTx(pool, (c) =>
      c.query<{ live: boolean; company_name: string | null }>('SELECT live, company_name FROM auth.activation_peek($1)', [sha256hex(b.data.token)]),
    );
    const r = rows[0];
    return r?.live === true ? { live: true, company: r.company_name } : { live: false, company: null };
  });

  app.post('/v1/web/activate', { config: perIp }, async (req, reply) => {
    const raw = req.body as { token?: unknown } | undefined;
    // a token that cannot be one (wrong length or characters) is dead at once: it matches no link, nothing to count
    if (!ActivationToken.safeParse(raw?.token).success) {
      await limit(perToken, req);
      return reply.code(401).send({ code: 'activation_invalid' });
    }
    const b = parse(WebActivationBody, req.body);
    await limit(perToken, req);
    await limit(perDevice, req);
    const old = cookieValue(req, cookies.device);
    const oldSession = cookieValue(req, cookies.session);
    // a shared device never becomes a person's browser (nothing counted, nothing hashed)
    if (old) {
      const shared = await authTx(pool, (c) => c.query('SELECT 1 FROM auth.shared_device($1)', [sha256hex(old)]));
      if (shared.length > 0) return reply.code(403).send({ code: 'shared_device' });
    }
    // The same hashing work for every outcome: the throw-away temporary password the database stores on a right
    // number (random, never shown, consumed at once; the set-up replaces it with the person's own).
    const tempHash = await passwords.hash(newToken());
    const secret = newToken();
    const done = await authTx(pool, async (c) => {
      const rows = await c.query<{ outcome: string; email: string | null; person_name: string | null }>('SELECT outcome, email, person_name FROM auth.redeem_activation($1, $2, $3, $4)', [
        sha256hex(b.token),
        b.phone,
        sha256hex(secret),
        tempHash,
      ]);
      const r = rows[0];
      if (r?.outcome !== 'ok') return r;
      // as /v1/web/password/login: the device and session this browser held before end (only after a right number)
      if (old) await c.query('SELECT auth.revoke_web_device($1)', [sha256hex(old)]);
      if (oldSession) await c.query('SELECT auth.revoke_session($1)', [sha256hex(oldSession)]);
      if (req.headers[STANDALONE_HEADER] === 'standalone') await c.query('SELECT auth.mark_installed_app($1)', [sha256hex(secret)]);
      return r;
    });
    if (done?.outcome === 'wrong_phone') return reply.code(401).send({ code: 'wrong_phone' });
    if (done?.outcome !== 'ok' || done.email === null) return reply.code(401).send({ code: 'activation_invalid' });
    reply.setCookie(cookies.device, secret, { ...base, maxAge: DEVICE_COOKIE_SECONDS });
    reply.clearCookie(cookies.session, base);
    return { email: done.email, name: done.person_name ?? '' };
  });
}
