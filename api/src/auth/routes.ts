// POST /v1/auth/{enrol,pin,login,shop,step-up,logout,enrolments}.
// Login work runs as app_auth (SET LOCAL ROLE app_auth) and calls only the auth.* functions of 0038.
// Order for every PIN check: the database COUNTS the attempt first (auth.begin_login /
// auth.begin_step_up, committed), only then the API compares, then reports the result
// (auth.finish_login / auth.touch_pin). Unknown phone, locked person and wrong PIN all answer the
// same 401 invalid_login after the same scrypt work.
// Nothing secret is logged: Fastify never logs bodies, Authorization is redacted, and these
// handlers log no values.
import { randomBytes } from 'node:crypto';
import {
  CreateEnrolmentBody,
  EnrolBody,
  LoginBody,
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
import { INTERNAL_REGISTRY } from '../registry/index.js';
import { bearerToken } from '../http.js';
import { isWeakPin, type PinHasher } from './pin.js';
import { newToken, SESSION_SECONDS, sha256hex } from './session.js';

export interface AuthDeps {
  pool: DbPool;
  pins: PinHasher;
  config: Config;
  sessions: SessionResolver;
  now: () => Date;
}

const ENROL_SECONDS = 10 * 60;
const ENROL_FAIL_WINDOW_MS = 10 * 60 * 1000;

/**
 * Wrong enrolment codes from every caller together, over a sliding window. Past `max` failures
 * every redeem is refused (429) until old failures leave the window: guessing codes from many
 * addresses gets nowhere. In memory, per API process (one process for the pilot).
 */
export function failureWindow(max: number, windowMs: number) {
  const times: number[] = [];
  const prune = (now: number) => {
    while (times.length > 0 && (times[0] ?? 0) <= now - windowMs) times.shift();
  };
  return {
    blocked(now: number): boolean {
      prune(now);
      return times.length >= max;
    },
    fail(now: number): void {
      prune(now);
      times.push(now);
    },
  };
}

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

export function registerAuthRoutes(app: FastifyInstance, deps: AuthDeps): void {
  const { pool, pins, config } = deps;
  const perIp = { rateLimit: { max: config.authIpMax, timeWindow: 60_000 } };
  // Second limit per phone on the routes that need an EXISTING phone secret or session token (pin,
  // login, shop, step-up): key = its hash. A made-up value only lands on a phone that does not
  // exist, so rotating values gains nothing there. /enrol takes a NEW secret, so it is limited by
  // IP and by the global failure window instead.
  const perDevice = app.createRateLimit({
    max: config.authDeviceMax,
    timeWindow: 60_000,
    keyGenerator: (req: FastifyRequest) => {
      const b = req.body as { deviceSecret?: unknown } | undefined;
      const s = typeof b?.deviceSecret === 'string' ? b.deviceSecret : (bearerToken(req.headers.authorization) ?? 'none');
      return `dev:${sha256hex(s)}`;
    },
  });
  const limitDevice = async (req: FastifyRequest) => {
    const r = await perDevice(req);
    if (!r.isAllowed && r.isExceeded) throw new ApiError(429, 'rate_limited');
  };

  const enrolFailures = failureWindow(config.enrolFailMax, ENROL_FAIL_WINDOW_MS);
  const nowMs = () => deps.now().getTime();

  // A new phone redeems a one-time code (the QR payload) with the secret it just made.
  app.post('/v1/auth/enrol', { config: perIp }, async (req, reply) => {
    const b = parse(EnrolBody, req.body);
    if (enrolFailures.blocked(nowMs())) throw new ApiError(429, 'rate_limited');
    let rows: { device_id: string; needs_pin: boolean }[];
    try {
      rows = await authTx(pool, (c) =>
        c.query('SELECT device_id::text AS device_id, needs_pin FROM auth.redeem_enrolment($1, $2)', [
          sha256hex(b.code),
          sha256hex(b.deviceSecret),
        ]),
      );
    } catch (e) {
      if (isUniqueViolation(e)) {
        enrolFailures.fail(nowMs());
        return reply.code(401).send({ code: 'invalid_code' }); // secret already used
      }
      throw e;
    }
    const r = rows[0];
    if (!r) {
      enrolFailures.fail(nowMs());
      return reply.code(401).send({ code: 'invalid_code' });
    }
    return { deviceId: r.device_id, needsPin: r.needs_pin };
  });

  // Choose the PIN, once, right after an enrolment.
  app.post('/v1/auth/pin', { config: perIp }, async (req, reply) => {
    const b = parse(SetPinBody, req.body);
    await limitDevice(req);
    const secretHash = sha256hex(b.deviceSecret);
    const ctx = await authTx(pool, (c) =>
      c.query<{ phone_e164: string | null }>('SELECT phone_e164 FROM auth.pin_context($1)', [secretHash]),
    );
    if (!ctx[0]) return reply.code(401).send({ code: 'pin_not_allowed' });
    if (isWeakPin(b.pin, ctx[0].phone_e164)) return reply.code(400).send({ code: 'weak_pin' });
    const { hash, salt } = await pins.hash(b.pin);
    const ok = await authTx(pool, (c) =>
      c.query<{ ok: boolean }>('SELECT auth.set_pin($1, $2, $3) AS ok', [secretHash, hash, salt]),
    );
    if (ok[0]?.ok !== true) return reply.code(401).send({ code: 'pin_not_allowed' });
    return { ok: true };
  });

  // Personal phone: device secret + PIN -> 12-hour session.
  app.post('/v1/auth/login', { config: perIp }, async (req, reply) => {
    const b = parse(LoginBody, req.body);
    await limitDevice(req);
    const secretHash = sha256hex(b.deviceSecret);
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
        if (fresh.length > 0) return reply.code(401).send({ code: 'new_pin_required' });
      }
      return invalidLogin(reply);
    }
    // 2. Compare. 3. Report; a session only when the database accepts.
    const ok = await pins.verify(b.pin, r.pin_hash, r.pin_salt);
    const token = newToken();
    const done = await authTx(pool, (c) =>
      c.query<{ id: string | null }>('SELECT auth.finish_login($1, $2, $3)::text AS id', [secretHash, ok, sha256hex(token)]),
    );
    if (!ok || !done[0]?.id) return invalidLogin(reply);
    return { token, expiresInSeconds: SESSION_SECONDS };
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

  // PIN again on the current session (valid 5 minutes for step-up operations).
  app.post('/v1/auth/step-up', { config: perIp }, async (req, reply) => {
    const token = bearerToken(req.headers.authorization);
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
    const token = bearerToken(req.headers.authorization);
    if (!token) return reply.code(401).send({ code: 'no_session' });
    await authTx(pool, (c) => c.query('SELECT auth.revoke_session($1)', [sha256hex(token)]));
    return { ok: true };
  });

  // Owner / users.manage: a one-time enrolment code for a person's phone or the shop phone
  // (step-up). QR only: 32 random bytes; the database keeps only its hash.
  const createEntry = INTERNAL_REGISTRY.get('enrolments.create');
  if (!createEntry) throw new Error('enrolments.create missing');
  app.post('/v1/auth/enrolments', async (req, reply) => {
    const token = bearerToken(req.headers.authorization);
    if (!token) return reply.code(401).send({ code: 'no_session' });
    const b = parse(CreateEnrolmentBody, req.body);
    const code = randomBytes(32).toString('base64url');
    const id = await runOp({ pool, sessions: deps.sessions, now: deps.now }, createEntry, token, {
      forUserId: b.forUserId,
      isShop: b.isShop,
      label: b.label,
      codeHash: sha256hex(code),
    });
    return { enrolmentId: String(id), code, expiresInSeconds: ENROL_SECONDS };
  });
}
