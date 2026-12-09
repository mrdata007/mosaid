// Staff PIN: status, verify, set / change (migration 1494; rule: PIN only for rare high-stakes actions, one
// PIN lasts 60 minutes, sliding). The PIN is hashed here (scrypt over a domain tag + PIN + STAFF_PEPPER, like
// the password) and compared here; the database counts every try BEFORE the comparison, locks after five
// wrong tries (15 minutes, doubling, at most 1 hour) and journals each try (staff.pin_events, never the PIN).
//   GET  /admin/v1/pin/status   lecture   { hasPin, verifiedUntil, lockedUntil, attemptsLeft }
//   POST /admin/v1/pin/verify   lecture   { pin }            -> { ok: true } | 403 bad_pin { attemptsLeft } | 429 pin_locked | 403 pin_not_set
//   POST /admin/v1/pin/set      lecture   { pin, password }  -> { ok: true } | 401 bad_credentials | 400 weak_pin
// Answers are { code } (plus the few numbers the page needs). No body is ever logged.
import type { z } from '@erp/contract';
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { AdminPinSetBody, AdminPinStatusAnswer, AdminPinVerifyBody } from '../../../contract/src/admin-flags.js';
import { isWeakPin } from '../auth/pin.js';
import type { DbPool } from '../db.js';
import type { AdminConfig } from './config.js';
import { pinRefusalReply, sessionTokenHash } from './pin-gate.js';
import { normalizePassword, type StaffHasher } from './secrets.js';
import { AdminError, staffTx } from './tx.js';

export interface AdminPinDeps {
  pool: DbPool;
  hasher: StaffHasher;
  config: AdminConfig;
}

function parse<S extends z.ZodType>(schema: S, v: unknown): z.output<S> {
  const r = schema.safeParse(v ?? {});
  if (!r.success) throw new AdminError(400, 'invalid_input');
  return r.data;
}

const iso = (v: unknown): string | null => (v === null || v === undefined ? null : v instanceof Date ? v.toISOString() : new Date(String(v)).toISOString());

/** The text hashed for a PIN: a domain tag keeps a PIN hash from ever matching a password hash. */
export const pinInput = (pin: string): string => `mosaid-staff-pin:${pin}`;

interface Begin {
  state: string;
  pin_hash: string | null;
  pin_salt: string | null;
  pw_hash: string | null;
  pw_salt: string | null;
  attempts_left: number;
  locked_until: unknown;
}
interface Finish {
  ok: boolean;
  attempts_left: number;
  locked_until: unknown;
}

export function registerAdminPinRoutes(app: FastifyInstance, deps: AdminPinDeps): void {
  const { pool, hasher, config } = deps;
  const limit = { rateLimit: { max: config.loginIpMax, timeWindow: 60_000 } };
  const readLimit = { rateLimit: { max: config.ipMax, timeWindow: 60_000 } };

  const begin = (th: string, purpose: 'verify' | 'setup') =>
    staffTx(pool, (c) =>
      c.query<Begin>('SELECT state, pin_hash, pin_salt, pw_hash, pw_salt, attempts_left, locked_until FROM staff.begin_pin_check($1, $2)', [th, purpose]),
    ).then((r) => r[0]);
  const finish = (th: string, purpose: 'verify' | 'setup', ok: boolean, nh: string | null, ns: string | null) =>
    staffTx(pool, (c) => c.query<Finish>('SELECT ok, attempts_left, locked_until FROM staff.finish_pin_check($1, $2, $3, $4, $5)', [th, purpose, ok, nh, ns])).then(
      (r) => r[0],
    );

  const refuseAttempt = (reply: FastifyReply, f: Finish | undefined, code: 'bad_pin' | 'bad_credentials') => {
    if (f?.locked_until) return reply.code(429).send({ code: 'pin_locked', lockedUntil: iso(f.locked_until) });
    return reply.code(code === 'bad_pin' ? 403 : 401).send({ code, attemptsLeft: f?.attempts_left ?? 0 });
  };

  app.get('/admin/v1/pin/status', { config: readLimit }, async (req: FastifyRequest) => {
    const th = sessionTokenHash(req);
    const rows = await staffTx(pool, (c) =>
      c.query<{ has_pin: boolean; verified_until: unknown; locked_until: unknown; attempts_left: number }>(
        'SELECT has_pin, verified_until, locked_until, attempts_left FROM staff.pin_status($1)',
        [th],
      ),
    );
    const s = rows[0];
    if (!s) throw new AdminError(401, 'no_session');
    return AdminPinStatusAnswer.parse({ hasPin: s.has_pin, verifiedUntil: iso(s.verified_until), lockedUntil: iso(s.locked_until), attemptsLeft: s.attempts_left });
  });

  app.post('/admin/v1/pin/verify', { config: limit }, async (req: FastifyRequest, reply: FastifyReply) => {
    const th = sessionTokenHash(req);
    const b = parse(AdminPinVerifyBody, req.body);
    const r = await begin(th, 'verify');
    if (!r) throw new AdminError(401, 'no_session');
    if (r.state === 'locked') return pinRefusalReply(pool, th, reply, 'pin_locked');
    if (r.state === 'no_pin' || !r.pin_hash || !r.pin_salt) {
      await hasher.dummy();
      return reply.code(403).send({ code: 'pin_not_set' });
    }
    const ok = await hasher.verify(pinInput(b.pin), r.pin_hash, r.pin_salt);
    const f = await finish(th, 'verify', ok, null, null);
    if (f?.ok !== true) return refuseAttempt(reply, f, 'bad_pin');
    return { ok: true };
  });

  // Setting or changing the PIN: the current PASSWORD is compared (counted on the same lock as the PIN tries).
  app.post('/admin/v1/pin/set', { config: limit }, async (req: FastifyRequest, reply: FastifyReply) => {
    const th = sessionTokenHash(req);
    const b = parse(AdminPinSetBody, req.body);
    if (isWeakPin(b.pin)) return reply.code(400).send({ code: 'weak_pin' });
    const r = await begin(th, 'setup');
    if (!r) throw new AdminError(401, 'no_session');
    if (r.state === 'locked') return pinRefusalReply(pool, th, reply, 'pin_locked');
    if (!r.pw_hash || !r.pw_salt) {
      await hasher.dummy();
      return reply.code(401).send({ code: 'bad_credentials', attemptsLeft: 0 });
    }
    const ok = await hasher.verify(normalizePassword(b.password), r.pw_hash, r.pw_salt);
    const made = ok ? await hasher.hash(pinInput(b.pin)) : null;
    const f = await finish(th, 'setup', ok, made?.hash ?? null, made?.salt ?? null);
    if (f?.ok !== true) return refuseAttempt(reply, f, 'bad_credentials');
    return { ok: true };
  });
}
