// POST /v1/auth/{enrol,pin,login,shop,step-up,logout,enrolments}.
// Login work runs as app_auth (SET LOCAL ROLE app_auth) and calls only the auth.* functions of 0038.
// Order for every PIN check: the database COUNTS the attempt first (auth.begin_login /
// auth.begin_step_up, committed), only then the API compares, then reports the result
// (auth.finish_login / auth.touch_pin). Unknown phone, locked person and wrong PIN all answer the
// same 401 invalid_login after the same scrypt work.
// Nothing secret is logged: Fastify never logs bodies, Authorization is redacted, and these
// handlers log no values.
// Plan 4b W4: the session token may also come from the browser's session cookie (sessionToken in
// http.ts; step-up, logout and enrolments), after the web guard. The PIN steps are shared with the
// browser routes (web-routes.ts) through choosePin / pinLogin, so both paths count and lock alike.
import { randomBytes, randomInt } from 'node:crypto';
import {
  CreateEnrolmentBody,
  EnrolBody,
  LoginBody,
  SessionAnswerWithWelcome,
  SetPinBody,
  ShopBody,
  StepUpBody,
  type z,
} from '@erp/contract';
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import type { Config } from '../config.js';
import type { DbConn, DbPool } from '../db.js';
import { ApiError } from '../errors.js';
import { inTransaction, runOp, type SessionResolver } from '../executor.js';
import { INTERNAL_REGISTRY, REGISTRY } from '../registry/index.js';
import { bearerToken, cookieValue, sessionToken, type WebCookies } from '../http.js';
import { isWeakPin, type PinHasher } from './pin.js';
import { newToken, SESSION_SECONDS, sha256hex } from './session.js';
import { wantsWelcome, welcomeAuthTx } from './welcome.js';

export interface AuthDeps {
  pool: DbPool;
  pins: PinHasher;
  config: Config;
  sessions: SessionResolver;
  now: () => Date;
  cookies: WebCookies;
}

const ENROL_SECONDS = 10 * 60;

function authTx<T>(pool: DbPool, fn: (conn: DbConn) => Promise<T>): Promise<T> {
  return inTransaction(pool, async (conn) => {
    await conn.query('SET LOCAL ROLE app_auth');
    return fn(conn);
  });
}

const isUniqueViolation = (e: unknown) => (e as { code?: unknown }).code === '23505';

function parse<S extends z.ZodType>(schema: S, body: unknown): z.output<S> {
  const r = schema.safeParse(body ?? {});
  if (!r.success) throw new ApiError(400, 'invalid_input');
  return r.data;
}

const invalidLogin = (reply: FastifyReply) => reply.code(401).send({ code: 'invalid_login' });

export interface Refusal {
  status: 400 | 401;
  code: 'weak_pin' | 'pin_not_allowed' | 'invalid_login' | 'new_pin_required';
}

/** Choose the PIN for the phone / browser with this device secret. null = done. */
export async function choosePin(deps: { pool: DbPool; pins: PinHasher }, deviceSecret: string, pin: string): Promise<Refusal | null> {
  const { pool, pins } = deps;
  const secretHash = sha256hex(deviceSecret);
  const ctx = await authTx(pool, (c) =>
    c.query<{ phone_e164: string | null }>('SELECT phone_e164 FROM auth.pin_context($1)', [secretHash]),
  );
  if (!ctx[0]) return { status: 401, code: 'pin_not_allowed' };
  if (isWeakPin(pin, ctx[0].phone_e164)) return { status: 400, code: 'weak_pin' };
  const { hash, salt } = await pins.hash(pin);
  const ok = await authTx(pool, (c) =>
    c.query<{ ok: boolean }>('SELECT auth.set_pin($1, $2, $3) AS ok', [secretHash, hash, salt]),
  );
  if (ok[0]?.ok !== true) return { status: 401, code: 'pin_not_allowed' };
  return null;
}

/** Device secret + PIN -> a new 12-hour session token, or a refusal. Counts the attempt first. */
export async function pinLogin(
  deps: { pool: DbPool; pins: PinHasher },
  deviceSecret: string,
  pin: string,
  requestWelcome = false,
): Promise<{ token: string; welcomePending?: true } | Refusal> {
  const { pool, pins } = deps;
  const secretHash = sha256hex(deviceSecret);
  // 1. Count the attempt (committed before any comparison).
  const rows = await authTx(pool, (c) =>
    c.query<{ pin_hash: string; pin_salt: string; locked: boolean }>(
      'SELECT pin_hash, pin_salt, locked FROM auth.begin_login($1)',
      [secretHash],
    ),
  );
  const r = rows[0];
  if (!r || r.locked) {
    await pins.dummy();
    // 0039: after a PIN reset this phone may choose a new PIN. Only the holder of this phone's
    // secret learns it (the same answer /v1/auth/pin would give him); no attempt was counted.
    if (!r) {
      const fresh = await authTx(pool, (c) => c.query('SELECT 1 FROM auth.pin_context($1)', [secretHash]));
      if (fresh.length > 0) return { status: 401, code: 'new_pin_required' };
    }
    return { status: 401, code: 'invalid_login' };
  }
  // 2. Compare. 3. Report; a session only when the database accepts.
  const ok = await pins.verify(pin, r.pin_hash, r.pin_salt);
  const token = newToken();
  const tokenHash = sha256hex(token);
  return welcomeAuthTx(pool, requestWelcome && ok ? 'auth.finish_login_with_welcome(text,boolean,text)' : undefined, async (c, welcome) => {
    const [done] = await c.query<{ id: string | null; welcome_pending?: boolean }>(
      welcome
        ? 'SELECT id::text, welcome_pending FROM auth.finish_login_with_welcome($1, $2, $3)'
        : 'SELECT auth.finish_login($1, $2, $3)::text AS id',
      [secretHash, ok, tokenHash],
    );
    if (!ok || !done?.id) return { status: 401, code: 'invalid_login' };
    return done.welcome_pending ? { token, welcomePending: true } : { token };
  });
}

export function registerAuthRoutes(app: FastifyInstance, deps: AuthDeps): void {
  const { pool, pins, config } = deps;
  const perIp = { rateLimit: { max: config.authIpMax, timeWindow: 60_000 } };
  // Second limit per phone on the routes that need an EXISTING phone secret or session token (pin,
  // login, shop, step-up): key = its hash. A made-up value only lands on a phone that does not
  // exist, so rotating values gains nothing there. /enrol takes a NEW secret, so it is limited by
  // IP only (its own, lower limit). No global failure counter: anyone could use it to block every
  // company's enrolment, and a QR code (256 bits) cannot be guessed anyway.
  const perDevice = app.createRateLimit({
    max: config.authDeviceMax,
    timeWindow: 60_000,
    keyGenerator: (req: FastifyRequest) => {
      const b = req.body as { deviceSecret?: unknown } | undefined;
      // Phones: the body's secret, else the Bearer token. Browsers (step-up / logout / enrolments
      // with a cookie): the session cookie. A made-up cookie value lands on no session, as above.
      const s =
        typeof b?.deviceSecret === 'string'
          ? b.deviceSecret
          : (bearerToken(req.headers.authorization) ?? cookieValue(req, deps.cookies.session) ?? 'none');
      return `dev:${sha256hex(s)}`;
    },
  });
  const limitDevice = async (req: FastifyRequest) => {
    const r = await perDevice(req);
    if (!r.isAllowed && r.isExceeded) throw new ApiError(429, 'rate_limited');
  };

  const enrolPerIp = { rateLimit: { max: config.enrolIpMax, timeWindow: 60_000 } };

  // A new phone redeems a one-time code (the QR payload) with the secret it just made.
  app.post('/v1/auth/enrol', { config: enrolPerIp }, async (req, reply) => {
    const b = parse(EnrolBody, req.body);
    let rows: { device_id: string; needs_pin: boolean }[];
    try {
      rows = await authTx(pool, (c) =>
        c.query('SELECT device_id::text AS device_id, needs_pin FROM auth.redeem_enrolment($1, $2)', [
          sha256hex(b.code),
          sha256hex(b.deviceSecret),
        ]),
      );
    } catch (e) {
      if (isUniqueViolation(e)) return reply.code(401).send({ code: 'invalid_code' }); // secret already used
      throw e;
    }
    const r = rows[0];
    if (!r) return reply.code(401).send({ code: 'invalid_code' });
    return { deviceId: r.device_id, needsPin: r.needs_pin };
  });

  // Choose the PIN, once, right after an enrolment.
  app.post('/v1/auth/pin', { config: perIp }, async (req, reply) => {
    const b = parse(SetPinBody, req.body);
    await limitDevice(req);
    const refused = await choosePin(deps, b.deviceSecret, b.pin);
    if (refused) return reply.code(refused.status).send({ code: refused.code });
    return { ok: true };
  });

  // Personal phone: device secret + PIN -> 12-hour session.
  app.post('/v1/auth/login', { config: perIp }, async (req, reply) => {
    const b = parse(LoginBody, req.body);
    await limitDevice(req);
    const requestWelcome = wantsWelcome(req.query);
    const r = await pinLogin(deps, b.deviceSecret, b.pin, requestWelcome);
    if (!('token' in r)) return reply.code(r.status).send({ code: r.code });
    const answer = { token: r.token, expiresInSeconds: SESSION_SECONDS };
    if (!requestWelcome) return answer;
    return SessionAnswerWithWelcome.parse(r.welcomePending ? { ...answer, welcomePending: true } : answer);
  });

  // Shop phone: device secret only -> session for the shop account (draft-only role).
  app.post('/v1/auth/shop', { config: perIp }, async (req, reply) => {
    const b = parse(ShopBody, req.body);
    await limitDevice(req);
    const token = newToken();
    const rows = await authTx(pool, (c) =>
      c.query<{ id: string | null }>('SELECT auth.shop_session($1, $2)::text AS id', [sha256hex(b.deviceSecret), sha256hex(token)]),
    );
    if (!rows[0]?.id) return invalidLogin(reply);
    return { token, expiresInSeconds: SESSION_SECONDS };
  });

  // PIN again on the current session (valid STEP_UP_MS = 60 minutes for step-up operations, renewed by each one).
  app.post('/v1/auth/step-up', { config: perIp }, async (req, reply) => {
    const token = sessionToken(req, deps.cookies);
    if (!token) return reply.code(401).send({ code: 'no_session' });
    const b = parse(StepUpBody, req.body);
    await limitDevice(req);
    const tokenHash = sha256hex(token);
    const rows = await authTx(pool, (c) =>
      c.query<{ pin_hash: string; pin_salt: string; locked: boolean }>(
        'SELECT pin_hash, pin_salt, locked FROM auth.begin_step_up($1)',
        [tokenHash],
      ),
    );
    const r = rows[0];
    if (!r || r.locked) {
      await pins.dummy();
      return invalidLogin(reply);
    }
    const ok = await pins.verify(b.pin, r.pin_hash, r.pin_salt);
    const done = await authTx(pool, (c) => c.query<{ ok: boolean }>('SELECT auth.touch_pin($1, $2) AS ok', [tokenHash, ok]));
    if (!ok || done[0]?.ok !== true) return invalidLogin(reply);
    return { ok: true };
  });

  app.post('/v1/auth/logout', { config: perIp }, async (req, reply) => {
    const token = sessionToken(req, deps.cookies);
    if (!token) return reply.code(401).send({ code: 'no_session' });
    await authTx(pool, (c) => c.query('SELECT auth.revoke_session($1)', [sha256hex(token)]));
    return { ok: true };
  });

  // Owner / users.manage: a one-time enrolment code for a person's phone or the shop phone
  // (step-up). 32 random bytes; optional 12-digit typed code when requested and companies.install_app is on.
  // The database keeps only their hashes; neither code is ever logged.
  const createEntry = INTERNAL_REGISTRY.get('enrolments.create');
  if (!createEntry) throw new Error('enrolments.create missing');
  const installAppStatusEntry = REGISTRY.get('install_app.status');
  if (!installAppStatusEntry) throw new Error('install_app.status missing');
  app.post('/v1/auth/enrolments', { config: perIp }, async (req, reply) => {
    const token = sessionToken(req, deps.cookies);
    if (!token) return reply.code(401).send({ code: 'no_session' });
    const b = parse(CreateEnrolmentBody, req.body);
    const code = randomBytes(32).toString('base64url');
    const candidateShortCode = b.withShortCode === true && config.pwaMode === 'on'
      ? randomInt(0, 1_000_000_000_000).toString().padStart(12, '0')
      : undefined;
    // Enforce stepUp and users_admin first via enrolments.create; 0791 stores short_code_hash
    // only when companies.install_app is true.
    const id = await runOp({ pool, sessions: deps.sessions, now: deps.now }, createEntry, token, {
      forUserId: b.forUserId,
      isShop: b.isShop,
      label: b.label,
      codeHash: sha256hex(code),
      ...(candidateShortCode !== undefined ? { shortCodeHash: sha256hex(candidateShortCode) } : {}),
    });
    let shortCode: string | undefined;
    if (candidateShortCode !== undefined) {
      const status = (await runOp({ pool, sessions: deps.sessions, now: deps.now }, installAppStatusEntry, token, {})) as { on: boolean };
      if (status.on === true) shortCode = candidateShortCode;
    }
    return shortCode !== undefined
      ? { enrolmentId: String(id), code, expiresInSeconds: ENROL_SECONDS, shortCode }
      : { enrolmentId: String(id), code, expiresInSeconds: ENROL_SECONDS };
  });
}
