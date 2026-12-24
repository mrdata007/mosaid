// Browser login (Plan 4b W-D3): POST /v1/web/{enrol,pin,login,logout}, GET /v1/web/session.
// Thin wrappers over the same database functions as the phone routes (routes.ts: choosePin,
// pinLogin), so lockout, the 24 h PIN right, new_pin_required and the counted-before-compared order
// are the same. Differences from the phone routes:
//   - the SERVER makes the 32-byte device secret at enrolment and keeps it only in an httpOnly
//     cookie; the session token too. No secret or token is ever in a body, so page script never
//     sees one;
//   - personal codes, and (0155) shop codes: that browser becomes the company's shared device, where
//     a person taps his face and types his own PIN (/v1/web/shared/*, shared.ts);
//   - every request here passed the web guard first (web-guard.ts: X-Mosaid-Web + Origin).
// Cookies: HttpOnly; SameSite=Strict; Path=/; no Domain; `__Host-` names + Secure unless the dev
// mode of config.ts (COOKIE_SECURE=false, loopback only). Device cookie: 400 days (the longest a
// browser keeps a cookie under RFC 6265bis), renewed at each login. Session cookie: 12 hours.
import {
  SHARED_SESSION_SECONDS,
  STANDALONE_HEADER,
  WebEnrolBody,
  WebEnrolShortBody,
  WebFaceLoginBody,
  WebFacesAnswer,
  WebLoginBody,
  WebPinBody,
  WebSessionAnswerWithSetup,
  WebSessionAnswerWithWelcome,
  WelcomeRole,
} from '@erp/contract';
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import type { Config } from '../config.js';
import type { DbConn, DbPool } from '../db.js';
import { ApiError } from '../errors.js';
import { inTransaction } from '../executor.js';
import { cookieValue, type WebCookies } from '../http.js';
import type { PinHasher } from './pin.js';
import { choosePin, pinLogin } from './routes.js';
import { newToken, SESSION_SECONDS, sha256hex } from './session.js';
import { makePersonKey, makeSessionProof, PERSON_KEY_HEADER, SESSION_PROOF_HEADER } from './session-proof.js';
import { faceLogin, sharedTiles } from './shared.js';
import { wantsWelcome, welcomeAuthTx } from './welcome.js';

export interface WebDeps {
  pool: DbPool;
  pins: PinHasher;
  config: Config;
  cookies: WebCookies;
  now?: () => Date;
}

const SHORT_ENROL_WINDOW_MS = 10 * 60_000;
const SHORT_BREAKER_THRESHOLD = 60;
const SHORT_BREAKER_PAUSE_MS = 10 * 60_000;

const isStandalone = (req: FastifyRequest): boolean => req.headers[STANDALONE_HEADER] === 'standalone';

/** 400 days: browsers cap cookie lifetimes there (RFC 6265bis); each login renews it. */
export const DEVICE_COOKIE_SECONDS = 400 * 24 * 60 * 60;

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

export function registerWebRoutes(app: FastifyInstance, deps: WebDeps): void {
  const { pool, config, cookies } = deps;
  const now = deps.now ?? (() => new Date());
  const perIp = { rateLimit: { max: config.authIpMax, timeWindow: 60_000 } };
  const enrolPerIp = { rateLimit: { max: config.enrolIpMax, timeWindow: 60_000 } };
  const shortEnrolPerIp = { rateLimit: { max: 5, timeWindow: SHORT_ENROL_WINDOW_MS } };
  const readPerIp = { rateLimit: { max: config.opIpMax, timeWindow: 60_000 } };

  // Server-wide circuit breaker for typed 12-digit enrolment codes (0791): 60 wrong codes within
  // 10 minutes pauses typed codes for 10 minutes. QR and password routes stay unaffected.
  const wrongShortCodes: number[] = [];
  let shortPausedUntil = 0;

  const base = { httpOnly: true, secure: cookies.secure, sameSite: 'strict' as const, path: '/' };
  const setDevice = (reply: FastifyReply, secret: string) => reply.setCookie(cookies.device, secret, { ...base, maxAge: DEVICE_COOKIE_SECONDS });
  const setSession = (reply: FastifyReply, token: string, maxAge = SESSION_SECONDS) => reply.setCookie(cookies.session, token, { ...base, maxAge });
  // The clearing Set-Cookie must carry the same Secure / Path, or a browser refuses it for __Host-.
  const clearSession = (reply: FastifyReply) => reply.clearCookie(cookies.session, base);

  // Per browser (device cookie) on pin / login, like the per-phone limit of the phone routes.
  // Called only when the cookie is present; a made-up value lands on no device.
  const perDevice = app.createRateLimit({
    max: config.authDeviceMax,
    timeWindow: 60_000,
    keyGenerator: (req: FastifyRequest) => `webdev:${sha256hex(cookieValue(req, cookies.device) ?? 'none')}`,
  });
  const limitDevice = async (req: FastifyRequest) => {
    const r = await perDevice(req);
    if (!r.isAllowed && r.isExceeded) throw new ApiError(429, 'rate_limited');
  };

  const revokeSessionCookie = async (req: FastifyRequest) => {
    const old = cookieValue(req, cookies.session);
    if (old) await authTx(pool, (c) => c.query('SELECT auth.revoke_session($1)', [sha256hex(old)]));
  };

  const markInstalledApp = async (req: FastifyRequest, secret: string) => {
    if (!isStandalone(req)) return;
    try {
      await authTx(pool, (c) => c.query('SELECT auth.mark_installed_app($1)', [sha256hex(secret)]));
    } catch {
      // This display-only stamp must not prevent an issued session from reaching the browser.
    }
  };

  // The browser redeems the one-time code from the link; the server makes the device secret.
  app.post('/v1/web/enrol', { config: enrolPerIp }, async (req, reply) => {
    const b = parseBody(WebEnrolBody, req.body);
    const secret = newToken();
    const secretHash = sha256hex(secret);
    const old = cookieValue(req, cookies.device);
    const standalone = isStandalone(req);
    // Redeem, and in the same transaction revoke the device this browser held before (0044), so a
    // re-enrolled browser leaves no live device behind. Only after a valid code: a junk code
    // revokes nothing.
    const rows = await authTx(pool, async (c) => {
      const r = await c.query<{ needs_pin: boolean }>('SELECT needs_pin FROM auth.redeem_web_enrolment($1, $2)', [
        sha256hex(b.code),
        secretHash,
      ]);
      if (r[0] && old) await c.query('SELECT auth.revoke_web_device($1)', [sha256hex(old)]);
      if (r[0] && standalone) await c.query('SELECT auth.mark_installed_app($1)', [secretHash]);
      return r;
    });
    const r = rows[0];
    if (!r) return reply.code(401).send({ code: 'invalid_code' });
    // A session of whoever used this browser before ends here.
    await revokeSessionCookie(req);
    setDevice(reply, secret);
    clearSession(reply);
    return { needsPin: r.needs_pin };
  });

  // 0791: the browser/PWA redeems a typed 12-digit enrolment code. Same origin checks and transaction
  // as /v1/web/enrol, plus per-IP (5 / 10 min) and server-wide (60 wrong / 10 min -> 10 min pause).
  app.post('/v1/web/enrol/short', { config: shortEnrolPerIp }, async (req, reply) => {
    if ((config.pwaMode ?? 'off') !== 'on') return reply.code(401).send({ code: 'invalid_code' });
    if (now().getTime() < shortPausedUntil) return reply.code(429).send({ code: 'short_code_paused' });
    const b = parseBody(WebEnrolShortBody, req.body);
    const secret = newToken();
    const secretHash = sha256hex(secret);
    const old = cookieValue(req, cookies.device);
    const standalone = isStandalone(req);
    const rows = await authTx(pool, async (c) => {
      const r = await c.query<{ needs_pin: boolean }>('SELECT needs_pin FROM auth.redeem_web_enrolment_short($1, $2)', [
        sha256hex(b.code),
        secretHash,
      ]);
      if (r[0] && old) await c.query('SELECT auth.revoke_web_device($1)', [sha256hex(old)]);
      if (r[0] && standalone) await c.query('SELECT auth.mark_installed_app($1)', [secretHash]);
      return r;
    });
    const r = rows[0];
    if (!r) {
      const t = now().getTime();
      const cutoff = t - SHORT_ENROL_WINDOW_MS;
      while (wrongShortCodes.length > 0 && wrongShortCodes[0]! <= cutoff) {
        wrongShortCodes.shift();
      }
      wrongShortCodes.push(t);
      if (wrongShortCodes.length >= SHORT_BREAKER_THRESHOLD) {
        shortPausedUntil = t + SHORT_BREAKER_PAUSE_MS;
        wrongShortCodes.length = 0;
        req.log.warn(
          { failures: SHORT_BREAKER_THRESHOLD, windowMs: SHORT_ENROL_WINDOW_MS, pauseMs: SHORT_BREAKER_PAUSE_MS },
          'short_code_enrolment_paused',
        );
      }
      return reply.code(401).send({ code: 'invalid_code' });
    }
    await revokeSessionCookie(req);
    setDevice(reply, secret);
    clearSession(reply);
    return { needsPin: r.needs_pin };
  });

  app.post('/v1/web/pin', { config: perIp }, async (req, reply) => {
    const b = parseBody(WebPinBody, req.body);
    const secret = cookieValue(req, cookies.device);
    if (!secret) return reply.code(401).send({ code: 'pin_not_allowed' });
    await limitDevice(req);
    const refused = await choosePin(deps, secret, b.pin);
    if (refused) return reply.code(refused.status).send({ code: refused.code });
    return { ok: true };
  });

  app.post('/v1/web/login', { config: perIp }, async (req, reply) => {
    const b = parseBody(WebLoginBody, req.body);
    const secret = cookieValue(req, cookies.device);
    if (!secret) {
      await deps.pins.dummy();
      return reply.code(401).send({ code: 'invalid_login' });
    }
    await limitDevice(req);
    const r = await pinLogin(deps, secret, b.pin);
    if (!('token' in r)) return reply.code(r.status).send({ code: r.code });
    await markInstalledApp(req, secret);
    await revokeSessionCookie(req);
    setSession(reply, r.token);
    setDevice(reply, secret); // renew the 400 days
    return { expiresInSeconds: SESSION_SECONDS };
  });

  // 0155: the shared device's tiles. Only a browser enrolled as the company's shop device gets any:
  // no cookie, or any other cookie -> 401 no_device and nothing else.
  app.get('/v1/web/shared/faces', { config: readPerIp }, async (req, reply) => {
    const secret = cookieValue(req, cookies.device);
    const got = secret ? await sharedTiles(pool, secret) : null;
    if (!got) return reply.code(401).send({ code: 'no_device' });
    return WebFacesAnswer.parse({ faces: got.tiles });
  });

  // 0155: tap a face, type that person's PIN -> a 30-minute session cookie on the shared device.
  app.post('/v1/web/shared/login', { config: perIp }, async (req, reply) => {
    const b = parseBody(WebFaceLoginBody, req.body);
    const secret = cookieValue(req, cookies.device);
    if (!secret) {
      await deps.pins.dummy();
      return reply.code(401).send({ code: 'invalid_login' });
    }
    await limitDevice(req);
    const r = await faceLogin(deps, secret, b.userId, b.pin);
    if (!('token' in r)) return reply.code(r.status).send({ code: r.code });
    await markInstalledApp(req, secret);
    await revokeSessionCookie(req);
    setSession(reply, r.token, SHARED_SESSION_SECONDS);
    return { expiresInSeconds: SHARED_SESSION_SECONDS };
  });

  // Ends the session and clears its cookie. The device cookie stays: the admin revokes a browser
  // like a phone (devices.revoke).
  app.post('/v1/web/logout', { config: perIp }, async (req, reply) => {
    await revokeSessionCookie(req);
    clearSession(reply);
    return { ok: true };
  });

  app.get('/v1/web/session', { config: readPerIp }, async (req, reply) => {
    const wantsApp = (req.query as { app?: unknown } | undefined)?.app === '1';
    const pwaMode = config.pwaMode ?? 'off';
    const noDevice = () => ({ state: 'no_device' as const, ...(wantsApp ? { pwa: pwaMode } : {}) });

    const secret = cookieValue(req, cookies.device);
    if (!secret) return noDevice();
    const secretHash = sha256hex(secret);
    const token = cookieValue(req, cookies.session);
    const tokenHash = token ? sha256hex(token) : null;
    const negotiated = wantsWelcome(req.query);
    const { row: r, deviceInstallApp, personKey } = await welcomeAuthTx(pool, negotiated ? 'auth.web_session(text,text)' : undefined, async (c, welcome) => {
      const rows = await c.query<{ state: string; display_name: string; shared: boolean; company_id: string | null; welcome_role?: string | null }>(
        welcome
          ? `SELECT state, display_name, shared, company_id::text, welcome_role
               FROM auth.web_session($1, $2)`
          : `SELECT state, display_name,
                CASE WHEN state = 'signed_in' THEN EXISTS (SELECT 1 FROM auth.shared_device($1)) ELSE false END AS shared,
                CASE WHEN $3::boolean AND state = 'signed_in' THEN
                  (SELECT company_id::text FROM auth.session_context($2))
                END AS company_id
           FROM auth.web_state($1, $2)`,
        welcome ? [secretHash, tokenHash] : [secretHash, tokenHash, negotiated],
      );
      const first = rows[0];
      if (!first) return { row: undefined, deviceInstallApp: false, personKey: null };
      let personKey: string | null = null;
      let isOwner: boolean | undefined;
      if (first.state === 'signed_out') {
        const own = await c.query<{ is_owner: boolean }>('SELECT auth.web_device_is_owner($1) AS is_owner', [secretHash]);
        isOwner = own[0]?.is_owner === true;
      }
      let installApp = false;
      if (wantsApp && pwaMode === 'on') {
        const [flag] = await c.query<{ on: boolean }>('SELECT auth.device_install_app($1) AS on', [secretHash]);
        installApp = flag?.on === true;
      }
      // 1618: whose offline copies and unsent work this is (also with the switch off: what still waits must leave)
      if (wantsApp && tokenHash && first.state === 'signed_in') {
        const [who] = await c.query<{ user_id: string; company_id: string }>(
          'SELECT user_id::text AS user_id, company_id::text AS company_id FROM auth.session_context($1)', [tokenHash]);
        if (who) personKey = makePersonKey(config.pinPepper, who.company_id, who.user_id);
      }
      return { row: { ...first, is_owner: isOwner }, deviceInstallApp: installApp, personKey };
    });
    if (!r) return noDevice();
    // 0193: + needs_setup (a browser made by an access sheet, set-up not done).
    const answer = WebSessionAnswerWithSetup.parse({
      state: r.state,
      displayName: r.display_name,
      ...(r.shared ? { shared: true } : {}),
      ...(r.is_owner !== undefined ? { isOwner: r.is_owner } : {}),
    });
    if (tokenHash && r.company_id) reply.header(SESSION_PROOF_HEADER, makeSessionProof(config.pinPepper, tokenHash, r.company_id));
    if (personKey) reply.header(PERSON_KEY_HEADER, personKey);
    const role = r.welcome_role != null ? WelcomeRole.safeParse(r.welcome_role) : null;
    const pwa: 'on' | 'off' | 'kill' | undefined = wantsApp
      ? (pwaMode === 'kill' ? 'kill' : pwaMode === 'on' && deviceInstallApp ? 'on' : 'off')
      : undefined;
    if (!role?.success && pwa === undefined) return answer;
    return WebSessionAnswerWithWelcome.parse({
      ...answer,
      ...(role?.success ? { welcomePending: true, welcomeRole: role.data } : {}),
      ...(pwa !== undefined ? { pwa } : {}),
    });
  });
}
