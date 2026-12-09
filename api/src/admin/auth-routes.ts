// Staff login, session, password change, logout; journal and staff list (plan §5, D1-bis: e-mail +
// password only, no authenticator code, no step-up).
// The database counts each try BEFORE the program compares (staff.begin_login /
// begin_password_change, own committed transaction), then records the result (finish_*). The
// program compares the password (NFKC, scrypt + STAFF_PEPPER); the database never sees it. Every
// login failure answers the same 401 bad_credentials after exactly one scrypt run (dummy() for an
// unknown, disabled or locked e-mail). Rate limits: per IP (route) AND per e-mail (hashed key).
// The session token lives only in the __Host-mo_adm cookie (HttpOnly, Secure, SameSite=Strict, no
// Domain, 7 days; 12 hours idle in the database); no body ever carries it. Nothing here logs a body.
import {
  ADMIN_COOKIE,
  ADMIN_SESSION_SECONDS,
  AdminAuditAnswer,
  AdminAuditQuery,
  AdminLoginBody,
  AdminPasswordBody,
  AdminSessionAnswer,
  AdminStaffAnswer,
  AdminStaffDisableBody,
  type z,
} from '@erp/contract';
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import type { DbPool } from '../db.js';
import { newToken, sha256hex } from '../auth/session.js';
import { cookieValue } from '../http.js';
import type { AdminConfig } from './config.js';
import { newPasswordOk, normalizePassword, type StaffHasher } from './secrets.js';
import { requireStaffPin } from './pin-gate.js';
import { AdminError, staffCall, staffTx } from './tx.js';

export interface AdminAuthDeps {
  pool: DbPool;
  hasher: StaffHasher;
  config: AdminConfig;
  now: () => Date;
  /** The program can make access sheets (slice A8: PIN_PEPPER set). */
  onboarding: boolean;
  /** 1380: the program can send the activation link (a mail provider is configured). */
  activationMail?: boolean;
}

function parse<S extends z.ZodType>(schema: S, v: unknown): z.output<S> {
  const r = schema.safeParse(v ?? {});
  if (!r.success) throw new AdminError(400, 'invalid_input');
  return r.data;
}

const iso = (v: unknown): string => (v instanceof Date ? v.toISOString() : new Date(String(v)).toISOString());
const isoOrNull = (v: unknown): string | null => (v === null || v === undefined ? null : iso(v));
const badCredentials = (reply: FastifyReply) => reply.code(401).send({ code: 'bad_credentials' });

export function registerAdminAuthRoutes(app: FastifyInstance, deps: AdminAuthDeps): void {
  const { pool, hasher, config } = deps;
  const loginLimit = { rateLimit: { max: config.loginIpMax, timeWindow: 60_000 } };
  const readLimit = { rateLimit: { max: config.ipMax, timeWindow: 60_000 } };

  // Per e-mail, whatever the IP: the key is the SHA-256 of the normalised e-mail (never the e-mail).
  const perEmail = app.createRateLimit({ max: config.loginEmailMax, timeWindow: 60_000, keyGenerator: (req: FastifyRequest) => `admemail:${String((req as FastifyRequest & { emailKey?: string }).emailKey ?? 'none')}` });
  const limitEmail = async (req: FastifyRequest, email: string) => {
    (req as FastifyRequest & { emailKey?: string }).emailKey = sha256hex(`mosaid-admin-email:${email}`);
    const r = await perEmail(req);
    if (!r.isAllowed && r.isExceeded) throw new AdminError(429, 'rate_limited');
  };

  const cookieBase = { httpOnly: true, secure: true, sameSite: 'strict' as const, path: '/' };
  const setSession = (reply: FastifyReply, token: string) => reply.setCookie(ADMIN_COOKIE, token, { ...cookieBase, maxAge: ADMIN_SESSION_SECONDS });
  const clearSession = (reply: FastifyReply) => reply.clearCookie(ADMIN_COOKIE, cookieBase);

  /** The session token hash of the request, or 401 no_session. */
  const tokenHashOf = (req: FastifyRequest): string => {
    const token = cookieValue(req, ADMIN_COOKIE);
    if (!token) throw new AdminError(401, 'no_session');
    return sha256hex(token);
  };

  app.post('/admin/v1/login', { config: loginLimit }, async (req, reply) => {
    const b = parse(AdminLoginBody, req.body);
    await limitEmail(req, b.email);
    const ip = req.ip;
    const rows = await staffTx(pool, (c) =>
      c.query<{ email: string; pw_hash: string | null; pw_salt: string | null; state: string }>('SELECT email, pw_hash, pw_salt, state FROM staff.begin_login($1, $2)', [b.email, ip]),
    );
    const r = rows[0];
    if (!r || r.state !== 'ok' || !r.pw_hash || !r.pw_salt) {
      // unknown, disabled or locked: the same scrypt work, nothing compared
      await hasher.dummy();
      return badCredentials(reply);
    }
    const ok = await hasher.verify(normalizePassword(b.password), r.pw_hash, r.pw_salt);
    const token = newToken();
    const fin = await staffTx(pool, (c) =>
      c.query<{ must_change_password: boolean }>('SELECT must_change_password FROM staff.finish_login($1, $2, $3, $4)', [b.email, ok, sha256hex(token), ip]),
    );
    const f = fin[0];
    if (!f) return badCredentials(reply);
    setSession(reply, token);
    return { mustChangePassword: f.must_change_password, expiresInSeconds: ADMIN_SESSION_SECONDS };
  });

  app.post('/admin/v1/logout', { config: loginLimit }, async (req, reply) => {
    const token = cookieValue(req, ADMIN_COOKIE);
    if (token) {
      try {
        await staffTx(pool, (c) => c.query('SELECT staff.logout($1)', [sha256hex(token)]));
      } catch (err) {
        if (!(err as { message?: string }).message?.includes('no_session')) throw err;
      }
    }
    clearSession(reply);
    return { ok: true };
  });

  app.get('/admin/v1/session', { config: readLimit }, async (req) => {
    const th = tokenHashOf(req);
    const rows = await staffTx(pool, (c) =>
      c.query<{ staff_id: string; email: string; display_name: string; role: string; must_change_password: boolean; expires_at: unknown }>(
        'SELECT staff_id::text AS staff_id, email, display_name, role, must_change_password, expires_at FROM staff.session($1)',
        [th],
      ),
    );
    const s = rows[0];
    if (!s) throw new AdminError(401, 'no_session');
    return AdminSessionAnswer.parse({
      staffId: s.staff_id,
      email: s.email,
      displayName: s.display_name,
      role: s.role,
      mustChangePassword: s.must_change_password,
      expiresAt: iso(s.expires_at),
      onboarding: deps.onboarding,
      activationMail: deps.activationMail === true,
    });
  });

  // Current password + a new one (12-128 characters after NFKC). The try is counted on the session
  // before the comparison; 5 wrong current passwords lock the account and end its sessions.
  app.post('/admin/v1/password', { config: loginLimit }, async (req, reply) => {
    const th = tokenHashOf(req);
    const b = parse(AdminPasswordBody, req.body);
    const next = normalizePassword(b.next);
    if (!newPasswordOk(next) || next === normalizePassword(b.current)) throw new AdminError(400, 'invalid_input');
    const rows = await staffTx(pool, (c) =>
      c.query<{ pw_hash: string | null; pw_salt: string | null; state: string }>('SELECT pw_hash, pw_salt, state FROM staff.begin_password_change($1)', [th]),
    );
    const r = rows[0];
    if (!r || r.state !== 'ok' || !r.pw_hash || !r.pw_salt) {
      await hasher.dummy();
      return badCredentials(reply);
    }
    const ok = await hasher.verify(normalizePassword(b.current), r.pw_hash, r.pw_salt);
    const pw = ok ? await hasher.hash(next) : null;
    const fin = await staffTx(pool, (c) =>
      c.query<{ ok: boolean }>('SELECT staff.finish_password_change($1, $2, $3, $4) AS ok', [th, ok, pw?.hash ?? null, pw?.salt ?? null]),
    );
    if (fin[0]?.ok !== true) return badCredentials(reply);
    return { ok: true };
  });

  app.get('/admin/v1/audit', { config: readLimit }, async (req) => {
    const th = tokenHashOf(req);
    const q = parse(AdminAuditQuery, req.query);
    const { page, ...filters } = q;
    const rows = await staffCall(pool, th, (c) =>
      c.query<Record<string, unknown>>(
        `SELECT id::text AS id, at, actor, staff_id::text AS staff_id, staff_email, action, company_id::text AS company_id, target, reason,
                before, after, client_event_id::text AS client_event_id, ip, result, total::int AS total
           FROM staff.audit_list($1, $2, $3)`,
        [th, filters, page],
      ),
    );
    return AdminAuditAnswer.parse({
      total: Number(rows[0]?.total ?? 0),
      rows: rows.map((r) => ({
        id: r.id,
        at: iso(r.at),
        actor: r.actor,
        staffId: r.staff_id ?? null,
        staffEmail: r.staff_email ?? null,
        action: r.action,
        companyId: r.company_id ?? null,
        target: r.target ?? null,
        reason: r.reason,
        before: r.before ?? null,
        after: r.after ?? null,
        clientEventId: r.client_event_id ?? null,
        ip: r.ip ?? null,
        result: r.result,
      })),
    });
  });

  app.get('/admin/v1/staff', { config: readLimit }, async (req) => {
    const th = tokenHashOf(req);
    const rows = await staffCall(pool, th, (c) =>
      c.query<Record<string, unknown>>(
        'SELECT id::text AS id, email, display_name, role, active, locked, must_change_password, created_at, last_login_at FROM staff.staff_list($1)',
        [th],
      ),
    );
    return AdminStaffAnswer.parse({
      rows: rows.map((r) => ({
        id: r.id,
        email: r.email,
        displayName: r.display_name,
        role: r.role,
        active: r.active,
        locked: r.locked,
        mustChangePassword: r.must_change_password,
        createdAt: iso(r.created_at),
        lastLoginAt: isoOrNull(r.last_login_at),
      })),
    });
  });

  app.post<{ Params: { id: string } }>('/admin/v1/staff/:id/disable', { config: loginLimit, preHandler: requireStaffPin(pool, { minRole: 'admin' }) }, async (req) => {
    const th = tokenHashOf(req);
    const b = parse(AdminStaffDisableBody, req.body);
    if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(req.params.id)) throw new AdminError(404, 'not_found');
    const rows = await staffCall(pool, th, (c) =>
      c.query<{ r: unknown }>('SELECT staff.staff_disable_once($1, $2, $3, $4) AS r', [th, b.clientEventId, req.params.id, b.reason]),
    );
    return { data: rows[0]?.r ?? null };
  });
}
