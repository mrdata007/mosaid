// Staff login, session, step-up, password, logout; journal and staff list (plan §5, slice A2).
// The database counts each try BEFORE the program compares (staff.begin_login / begin_step_up, own
// committed transaction), then records the result (finish_*). The program compares the passphrase
// (scrypt + STAFF_PEPPER) and the TOTP code (secret decrypted with STAFF_TOTP_KEY, bound to the
// login); the database never sees either. Every login failure answers the same 401 bad_credentials
// after the same scrypt work (dummy() for an unknown, disabled or locked login).
// The session token lives only in the __Host-mo_adm cookie (HttpOnly, Secure, SameSite=Strict, no
// Domain, 8 h); no body ever carries it. Nothing here logs a body.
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
  AdminStepUpBody,
  type z,
} from '@erp/contract';
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import type { DbPool } from '../db.js';
import { newToken, sha256hex } from '../auth/session.js';
import { cookieValue } from '../http.js';
import type { AdminConfig } from './config.js';
import type { StaffHasher } from './secrets.js';
import { decryptTotpSecret } from './secrets.js';
import { matchTotp } from './totp.js';
import { AdminError, staffCall, staffTx } from './tx.js';

export interface AdminAuthDeps {
  pool: DbPool;
  hasher: StaffHasher;
  config: AdminConfig;
  now: () => Date;
}

function parse<S extends z.ZodType>(schema: S, v: unknown): z.output<S> {
  const r = schema.safeParse(v ?? {});
  if (!r.success) throw new AdminError(400, 'invalid_input');
  return r.data;
}

const iso = (v: unknown): string => (v instanceof Date ? v.toISOString() : new Date(String(v)).toISOString());
const isoOrNull = (v: unknown): string | null => (v === null || v === undefined ? null : iso(v));
const badCredentials = (reply: FastifyReply) => reply.code(401).send({ code: 'bad_credentials' });

/** The TOTP step the code matches for this encrypted secret, else null. A secret that will not open = no match. */
function totpStep(key: Buffer, login: string, enc: string | null, code: string, nowMs: number, last: unknown): number | null {
  if (!enc) return null;
  let secret: Buffer;
  try {
    secret = decryptTotpSecret(key, login, enc);
  } catch {
    return null;
  }
  return matchTotp(secret, code, nowMs, last === null || last === undefined ? null : Number(last));
}

export function registerAdminAuthRoutes(app: FastifyInstance, deps: AdminAuthDeps): void {
  const { pool, hasher, config, now } = deps;
  const loginLimit = { rateLimit: { max: config.loginIpMax, timeWindow: 60_000 } };
  const readLimit = { rateLimit: { max: config.ipMax, timeWindow: 60_000 } };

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
    const ip = req.ip;
    const rows = await staffTx(pool, (c) =>
      c.query<{ login: string; pw_hash: string | null; pw_salt: string | null; totp_enc: string | null; totp_last_step: string | null; state: string }>(
        'SELECT login, pw_hash, pw_salt, totp_enc, totp_last_step::text AS totp_last_step, state FROM staff.begin_login($1, $2)',
        [b.login, ip],
      ),
    );
    const r = rows[0];
    if (!r || r.state !== 'ok' || !r.pw_hash || !r.pw_salt) {
      // unknown, disabled or locked: the same scrypt work, nothing compared
      await hasher.dummy();
      return badCredentials(reply);
    }
    const pwOk = await hasher.verify(b.password, r.pw_hash, r.pw_salt);
    const step = totpStep(config.totpKey, r.login, r.totp_enc, b.code, now().getTime(), r.totp_last_step);
    const ok = pwOk && step !== null;
    const token = newToken();
    const fin = await staffTx(pool, (c) =>
      c.query<{ must_change_password: boolean }>('SELECT must_change_password FROM staff.finish_login($1, $2, $3, $4, $5)', [
        b.login,
        ok,
        ok ? step : null,
        sha256hex(token),
        ip,
      ]),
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
      c.query<{ staff_id: string; login: string; display_name: string; role: string; must_change_password: boolean; step_up_fresh: boolean; expires_at: unknown }>(
        'SELECT staff_id::text AS staff_id, login, display_name, role, must_change_password, step_up_fresh, expires_at FROM staff.session($1)',
        [th],
      ),
    );
    const s = rows[0];
    if (!s) throw new AdminError(401, 'no_session');
    return AdminSessionAnswer.parse({
      staffId: s.staff_id,
      login: s.login,
      displayName: s.display_name,
      role: s.role,
      mustChangePassword: s.must_change_password,
      stepUpFresh: s.step_up_fresh,
      expiresAt: iso(s.expires_at),
    });
  });

  /**
   * One step-up: count the try (committed), compare the code (and the passphrase when asked), record
   * the result. true = accepted.
   */
  const stepUp = async (th: string, code: string, single: boolean, passphrase: string | null): Promise<boolean> => {
    const rows = await staffTx(pool, (c) =>
      c.query<{ login: string; totp_enc: string | null; totp_last_step: string | null; pw_hash: string | null; pw_salt: string | null; state: string }>(
        'SELECT login, totp_enc, totp_last_step::text AS totp_last_step, pw_hash, pw_salt, state FROM staff.begin_step_up($1)',
        [th],
      ),
    );
    const r = rows[0];
    if (!r || r.state !== 'ok') {
      if (passphrase !== null) await hasher.dummy();
      return false;
    }
    const pwOk = passphrase === null ? true : await hasher.verify(passphrase, r.pw_hash ?? '', r.pw_salt ?? '');
    const step = totpStep(config.totpKey, r.login, r.totp_enc, code, now().getTime(), r.totp_last_step);
    const ok = pwOk && step !== null;
    const fin = await staffTx(pool, (c) =>
      c.query<{ ok: boolean }>('SELECT staff.finish_step_up($1, $2, $3, $4) AS ok', [th, ok, ok ? step : null, single]),
    );
    return fin[0]?.ok === true;
  };

  app.post('/admin/v1/step-up', { config: loginLimit }, async (req, reply) => {
    const th = tokenHashOf(req);
    const b = parse(AdminStepUpBody, req.body);
    if (!(await stepUp(th, b.code, b.single === true, null))) return badCredentials(reply);
    return { ok: true };
  });

  // Current passphrase + a code -> a single step-up, consumed by staff.change_password.
  app.post('/admin/v1/password', { config: loginLimit }, async (req, reply) => {
    const th = tokenHashOf(req);
    const b = parse(AdminPasswordBody, req.body);
    if (!(await stepUp(th, b.code, true, b.current))) return badCredentials(reply);
    const pw = await hasher.hash(b.next);
    await staffCall(pool, th, (c) => c.query('SELECT staff.change_password($1, $2, $3)', [th, pw.hash, pw.salt]));
    return { ok: true };
  });

  app.get('/admin/v1/audit', { config: readLimit }, async (req) => {
    const th = tokenHashOf(req);
    const q = parse(AdminAuditQuery, req.query);
    const { page, ...filters } = q;
    const rows = await staffCall(pool, th, (c) =>
      c.query<Record<string, unknown>>(
        `SELECT id::text AS id, at, actor, staff_id::text AS staff_id, staff_login, action, company_id::text AS company_id, target, reason,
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
        staffLogin: r.staff_login ?? null,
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
        'SELECT id::text AS id, login, display_name, role, active, locked, must_change_password, created_at, last_login_at FROM staff.staff_list($1)',
        [th],
      ),
    );
    return AdminStaffAnswer.parse({
      rows: rows.map((r) => ({
        id: r.id,
        login: r.login,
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

  app.post<{ Params: { id: string } }>('/admin/v1/staff/:id/disable', { config: readLimit }, async (req) => {
    const th = tokenHashOf(req);
    const b = parse(AdminStaffDisableBody, req.body);
    if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(req.params.id)) throw new AdminError(404, 'not_found');
    const rows = await staffCall(pool, th, (c) =>
      c.query<{ r: unknown }>('SELECT staff.staff_disable_once($1, $2, $3, $4) AS r', [th, b.clientEventId, req.params.id, b.reason]),
    );
    return { data: rows[0]?.r ?? null };
  });
}
