// Password login, first-login set-up and access sheets (0193; plan docs/superpowers/plans/
// 2026-11-20-credential-onboarding.md §3-§5).
//   POST /v1/web/password/login { login, password } -> { next: 'setup' | 'pin' | 'setup_pin' }
//        A right password does NOT open a session: this browser becomes a device of the person (the
//        server makes the device secret, httpOnly cookie, as /v1/web/enrol); the PIN then opens the
//        session (POST /v1/web/login, unchanged). Counted before compared (auth.begin_password_login
//        under a row lock, then argon2 here, then auth.finish_password_login with the hash compared).
//        Unknown login, locked, used / expired sheet, wrong password, person of two companies, shop
//        account: the same 401 invalid_login after the same hashing work (dummy()).
//        A browser that is the company's shared device: 403 shared_device before anything is counted
//        (a re-enrolment would revoke the tablet). Session fixation: the previous device and session of
//        this browser are revoked and the session cookie cleared, only after a right password.
//        Limits: per IP (PASSWORD_IP_MAX_PER_MIN, default 10) and per identifier (10 a minute, key =
//        SHA-256 of the normalised identifier).
//        GA-02 (0691): 'setup_pin' = a first activation whose browser was lost after the password (step 2)
//        and before the PIN (step 3). Same checks as any right password; the new device may only choose
//        the PIN (15 minutes, no session until the PIN is set and typed); the person, the owner and the
//        admins get a notice. A PIN removed by an admin still answers 401 pin_not_allowed (ask the admin);
//        for an owner of the company 401 pin_not_allowed_owner (he has no admin: Mosaid support).
//   POST /v1/web/setup { email, password } -> { needsPin }
//        Only from the browser an access sheet made (device cookie, must_setup). The new password must
//        pass the rules (common-passwords.ts) and must not be the sheet's password; 400 weak_password +
//        reason otherwise. E-mail recorded, not verified.
//   POST /v1/auth/credentials { userId } -> { login, temporaryPassword, expiresAt }
//        Owner / users.manage with a fresh PIN (op people.issue_credentials, internal). The server makes
//        the 12-character password; only its argon2id hash goes into the op input; the password is in
//        this answer only (shown once on the access sheet).
// Nothing secret is logged: Fastify logs no bodies; these handlers log no values.
import {
  IssueCredentialsBody,
  STANDALONE_HEADER,
  TEMP_PASSWORD_DAYS,
  WebPasswordLoginBody,
  WebActivateBody,
  WebSetupBody,
  type z,
} from '@erp/contract';
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import type { Config } from '../config.js';
import type { DbConn, DbPool } from '../db.js';
import { ApiError } from '../errors.js';
import { inTransaction, runOp, setUserContext, accountStepUpFresh, type SessionResolver } from '../executor.js';
import { cookieValue, sessionToken, type WebCookies } from '../http.js';
import { INTERNAL_REGISTRY } from '../registry/index.js';
import { passwordProblem } from './common-passwords.js';
import { newTemporaryPassword, normalisePassword, normaliseTemporary, type PasswordHasher } from './password.js';
import { normaliseContact } from './recovery.js';
import { newToken, sha256hex } from './session.js';
import { DEVICE_COOKIE_SECONDS } from './web-routes.js';

export interface PasswordDeps {
  pool: DbPool;
  passwords: PasswordHasher;
  config: Config;
  cookies: WebCookies;
  sessions: SessionResolver;
  now: () => Date;
}

/** Default per-IP limit of the password routes (PASSWORD_IP_MAX_PER_MIN). */
export const PASSWORD_IP_MAX_DEFAULT = 10;
/** Tries per identifier and minute. */
export const PASSWORD_LOGIN_MAX_PER_MIN = 10;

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

/** The identifier as the database knows it, else a stable key for the limit (never stored). */
const identifierKey = (raw: unknown): string => {
  const s = typeof raw === 'string' ? raw : '';
  return normaliseContact(s) ?? s.trim().toLowerCase();
};

export function registerPasswordRoutes(app: FastifyInstance, deps: PasswordDeps): void {
  const { pool, passwords, config, cookies } = deps;
  const perIp = { rateLimit: { max: config.passwordIpMax ?? PASSWORD_IP_MAX_DEFAULT, timeWindow: 60_000 } };
  const base = { httpOnly: true, secure: cookies.secure, sameSite: 'strict' as const, path: '/' };

  const perLogin = app.createRateLimit({
    max: PASSWORD_LOGIN_MAX_PER_MIN,
    timeWindow: 60_000,
    keyGenerator: (req: FastifyRequest) => `pwlogin:${sha256hex(identifierKey((req.body as { login?: unknown } | undefined)?.login))}`,
  });
  const perDevice = app.createRateLimit({
    max: config.authDeviceMax,
    timeWindow: 60_000,
    keyGenerator: (req: FastifyRequest) => `pwdev:${sha256hex(cookieValue(req, cookies.device) ?? 'none')}`,
  });
  const limit = async (limiter: typeof perLogin, req: FastifyRequest) => {
    const r = await limiter(req);
    if (!r.isAllowed && r.isExceeded) throw new ApiError(429, 'rate_limited');
  };
  const invalidLogin = async (reply: FastifyReply) => reply.code(401).send({ code: 'invalid_login' });

  app.post('/v1/web/password/login', { config: perIp }, async (req, reply) => {
    const completing = req.headers['x-mosaid-setup'] === 'complete';
    const activate = completing ? parse(WebActivateBody, req.body) : null;
    const b = activate ?? parse(WebPasswordLoginBody, req.body);
    await limit(perLogin, req);
    const old = cookieValue(req, cookies.device);
    const oldSession = cookieValue(req, cookies.session);
    // A shared device never becomes a person's browser (nothing counted, nothing hashed).
    if (old) {
      const shared = await authTx(pool, (c) => c.query('SELECT 1 FROM auth.shared_device($1)', [sha256hex(old)]));
      if (shared.length > 0) return reply.code(403).send({ code: 'shared_device' });
    }
    // Every refusal (not an identifier, unknown, locked, used / expired sheet, wrong) takes the same
    // steps as a counted try: the begin transaction, one argon2 run, the finish transaction. Only the
    // outcome differs (STOP 1). An identifier that is not one is looked up as '' (matches nobody).
    const login = normaliseContact(b.login) ?? '';
    // 1. Count the try (committed before any comparison).
    const rows = await authTx(pool, (c) =>
      c.query<{ pw_hash: string; temporary: boolean; usable: boolean }>('SELECT pw_hash, temporary, usable FROM auth.begin_password_login($1)', [login]),
    );
    const r = rows[0]?.usable ? rows[0] : null;
    // 2. Compare (or the same work, nothing compared). A sheet is read in its canonical form.
    let ok = false;
    if (r) {
      const typed = r.temporary ? (normaliseTemporary(b.password) ?? normalisePassword(b.password)) : normalisePassword(b.password);
      ok = await passwords.verify(typed, r.pw_hash);
    } else {
      await passwords.dummy();
    }
    // 3. Report. The device secret is made here, now (never taken from the request). A refused try
    // reports ok = false with no hash: the database records nothing more than a wrong password would.
    let newHash: string | null = null;
    if (ok && r?.temporary && (activate || req.headers['x-mosaid-setup'] === 'prepare')) {
      const [person] = await authTx(pool, (c) =>
        c.query<{ display_name: string; phone_e164: string; company_name: string }>(
          'SELECT * FROM auth.access_sheet_context($1,$2)', [login, r.pw_hash]));
      if (!person) return invalidLogin(reply);
      if (!activate) return { next: 'prepare' };
      const password = normalisePassword(activate.setup.password);
      const problem = passwordProblem(password, { name: person.display_name, phone: person.phone_e164, email: activate.setup.email, company: person.company_name });
      if (problem) return reply.code(400).send({ code: 'weak_password', reason: problem });
      if (await passwords.verify(normaliseTemporary(password) ?? password, r.pw_hash)) {
        return reply.code(400).send({ code: 'weak_password', reason: 'temporary' });
      }
      newHash = await passwords.hash(password);
    } else if (ok && activate) {
      return invalidLogin(reply);
    }
    const secret = newToken();
    const done = await authTx(pool, async (c) => {
      const d = await c.query<{ next_step: string; device_id: string | null }>(
        'SELECT next_step, device_id::text AS device_id FROM auth.finish_password_login($1, $2, $3, $4)',
        [login, ok, r ? r.pw_hash : null, sha256hex(secret)],
      );
      let needsPin: boolean | undefined;
      if (activate && d[0]?.device_id) {
        if (d[0].next_step !== 'setup' || !newHash) throw new ApiError(401, 'invalid_login');
        const [completed] = await c.query<{ needs_pin: boolean }>('SELECT needs_pin FROM auth.finish_setup($1,$2,$3)',
          [sha256hex(secret), activate.setup.email, newHash]);
        if (!completed) throw new ApiError(401, 'setup_not_allowed');
        needsPin = completed.needs_pin;
      }
      // As /v1/web/enrol: the device and session this browser held before end (only after a right password).
      if (d[0]?.device_id && old) await c.query('SELECT auth.revoke_web_device($1)', [sha256hex(old)]);
      if (d[0]?.device_id && oldSession) await c.query('SELECT auth.revoke_session($1)', [sha256hex(oldSession)]);
      if (
        d[0]?.device_id &&
        (d[0].next_step === 'setup' || d[0].next_step === 'pin' || d[0].next_step === 'setup_pin') &&
        req.headers[STANDALONE_HEADER] === 'standalone'
      ) {
        await c.query('SELECT auth.mark_installed_app($1)', [sha256hex(secret)]);
      }
      return d[0] ? { ...d[0], needsPin } : undefined;
    });
    if (!ok || !done) return invalidLogin(reply);
    if (done.next_step === 'too_many') return reply.code(409).send({ code: 'too_many' });
    // A permanent password and no PIN, outside a first activation (0691): the password never sets a PIN
    // (the admin gives a new sheet).
    if (done.next_step === 'no_pin') return reply.code(401).send({ code: 'pin_not_allowed' });
    if (done.next_step === 'no_pin_owner') return reply.code(401).send({ code: 'pin_not_allowed_owner' });
    if (!done.device_id || (done.next_step !== 'setup' && done.next_step !== 'pin' && done.next_step !== 'setup_pin')) return invalidLogin(reply);
    reply.setCookie(cookies.device, secret, { ...base, maxAge: DEVICE_COOKIE_SECONDS });
    reply.clearCookie(cookies.session, base);
    return activate ? { needsPin: done.needsPin } : { next: done.next_step };
  });

  app.post('/v1/web/setup', { config: perIp }, async (req, reply) => {
    const b = parse(WebSetupBody, req.body);
    const secret = cookieValue(req, cookies.device);
    if (!secret) return reply.code(401).send({ code: 'setup_not_allowed' });
    await limit(perDevice, req);
    const secretHash = sha256hex(secret);
    const ctx = await authTx(pool, (c) =>
      c.query<{ display_name: string; phone_e164: string | null; email: string | null; company_name: string; temp_hash: string | null }>(
        'SELECT display_name, phone_e164, email, company_name, temp_hash FROM auth.setup_context($1)',
        [secretHash],
      ),
    );
    const s = ctx[0];
    if (!s) return reply.code(401).send({ code: 'setup_not_allowed' });
    const password = normalisePassword(b.password);
    const problem = passwordProblem(password, { name: s.display_name, phone: s.phone_e164, email: b.email, company: s.company_name });
    if (problem) return reply.code(400).send({ code: 'weak_password', reason: problem });
    // Not the sheet's own password (typed in any of its forms).
    if (s.temp_hash && (await passwords.verify(normaliseTemporary(password) ?? password, s.temp_hash))) {
      return reply.code(400).send({ code: 'weak_password', reason: 'temporary' });
    }
    const hash = await passwords.hash(password);
    const rows = await authTx(pool, (c) =>
      c.query<{ needs_pin: boolean }>('SELECT needs_pin FROM auth.finish_setup($1, $2, $3)', [secretHash, b.email, hash]),
    );
    if (!rows[0]) return reply.code(401).send({ code: 'setup_not_allowed' });
    return { needsPin: rows[0].needs_pin === true };
  });

  // Owner / users.manage (step-up): an access sheet for a person. Only the hash enters the op.
  const issueEntry = INTERNAL_REGISTRY.get('people.issue_credentials');
  if (!issueEntry) throw new Error('people.issue_credentials missing');
  const authPerIp = { rateLimit: { max: config.authIpMax, timeWindow: 60_000 } };
  app.post('/v1/auth/credentials', { config: authPerIp }, async (req, reply) => {
    const token = sessionToken(req, cookies);
    if (!token) return reply.code(401).send({ code: 'no_session' });
    const b = parse(IssueCredentialsBody, req.body);
    // Cheap checks first (STOP 1): a live session, not a shop phone, a fresh PIN, owner or users.manage.
    // Only then the argon2 run; runOp checks all of it again and the database the person's limits.
    await inTransaction(pool, async (conn) => {
      const s = await deps.sessions(conn, token);
      if (!s) throw new ApiError(401, 'no_session');
      if (s.isShop) throw new ApiError(403, 'forbidden_role');
      if (!accountStepUpFresh(s, deps.now())) throw new ApiError(401, 'pin_required');
      await setUserContext(conn, s);
      const may = await conn.query<{ ok: boolean }>(`SELECT app.is_owner() OR app.has_permission('users.manage') AS ok`);
      if (may[0]?.ok !== true) throw new ApiError(403, 'forbidden_role');
    });
    const shown = newTemporaryPassword();
    // Hashed in the canonical form the login reads back (normaliseTemporary).
    const canonical = normaliseTemporary(shown);
    if (!canonical) throw new Error('temporary_password_format');
    const pwHash = await passwords.hash(canonical);
    const r = (await runOp({ pool, sessions: deps.sessions, now: deps.now }, issueEntry, token, {
      userId: b.userId,
      pwHash,
      days: TEMP_PASSWORD_DAYS,
    })) as { login: string; expiresAt: string };
    return { login: r.login, temporaryPassword: shown, expiresAt: r.expiresAt };
  });
}
