// The staff PIN step-up on the API side (migration 1494). The PIN itself is checked by the database
// (staff._pin_gate: a PIN typed in this session less than 60 minutes ago, renewed by each gated action);
// this file turns the database's refusals into clean answers and offers one reusable gate for any route:
//
//   app.post(url, { config, preHandler: requireStaffPin(pool, { minRole: 'admin' }) }, handler)
//
// Answers (always { code }, nothing else but what the page needs to explain itself):
//   401 no_session | 403 forbidden_role | 403 pin_required | 403 pin_not_set | 429 pin_locked { lockedUntil }
// A route whose own database function asks the PIN (set_plan_pin_once, set_company_module_once) uses
// guardPin() around its call, so the answers are the same.
import { ADMIN_COOKIE } from '@erp/contract';
import type { FastifyReply, FastifyRequest } from 'fastify';
import { sha256hex } from '../auth/session.js';
import type { DbPool } from '../db.js';
import { cookieValue } from '../http.js';
import { AdminError, staffCall, staffTx } from './tx.js';

export type PinRefusal = 'pin_required' | 'pin_not_set' | 'pin_locked';
const PIN_CODES: ReadonlySet<string> = new Set<PinRefusal>(['pin_required', 'pin_not_set', 'pin_locked']);

/** The PIN refusal a database error carries, or null. */
export function pinRefusalOf(err: unknown): PinRefusal | null {
  const e = err as { code?: unknown; message?: unknown };
  if (e.code === 'P0001' && typeof e.message === 'string' && PIN_CODES.has(e.message)) return e.message as PinRefusal;
  return null;
}

export function sessionTokenHash(req: FastifyRequest): string {
  const token = cookieValue(req, ADMIN_COOKIE);
  if (!token) throw new AdminError(401, 'no_session');
  return sha256hex(token);
}

/** The reply for a PIN refusal; for a lock it adds the time it ends (read from the database). */
export async function pinRefusalReply(pool: DbPool, tokenHash: string, reply: FastifyReply, refusal: PinRefusal): Promise<FastifyReply> {
  if (refusal === 'pin_locked') {
    let lockedUntil: string | null = null;
    try {
      const rows = await staffTx(pool, (c) => c.query<{ locked_until: unknown }>('SELECT locked_until FROM staff.pin_status($1)', [tokenHash]));
      const v = rows[0]?.locked_until;
      lockedUntil = v instanceof Date ? v.toISOString() : v ? new Date(String(v)).toISOString() : null;
    } catch {
      lockedUntil = null;
    }
    return reply.code(429).send({ code: 'pin_locked', lockedUntil });
  }
  return reply.code(403).send({ code: refusal });
}

/**
 * Runs `fn` (a database call that may ask the PIN). A PIN refusal becomes its answer (sent on `reply`);
 * everything else is thrown on to the server's error handler.
 */
export async function guardPin<T>(pool: DbPool, tokenHash: string, reply: FastifyReply, fn: () => Promise<T>): Promise<T | FastifyReply> {
  try {
    return await fn();
  } catch (err) {
    const refusal = pinRefusalOf(err);
    if (refusal) return pinRefusalReply(pool, tokenHash, reply, refusal);
    throw err;
  }
}

export interface RequirePinOptions {
  /** The role the route needs (checked first: a role too low is forbidden_role, not a PIN question). */
  minRole: 'lecture' | 'exploitation' | 'admin';
  /** Ask the PIN only for some calls of the route (e.g. only when a company is suspended). Default: always. */
  when?: (req: FastifyRequest) => boolean;
}

/** A Fastify preHandler: session, role, then the PIN step-up, before the route's own handler runs. */
export function requireStaffPin(pool: DbPool, o: RequirePinOptions) {
  return async (req: FastifyRequest, reply: FastifyReply): Promise<FastifyReply | void> => {
    if (o.when && !o.when(req)) return;
    const th = sessionTokenHash(req);
    try {
      await staffCall(pool, th, (c) => c.query('SELECT staff.require_pin($1, $2)', [th, o.minRole]));
    } catch (err) {
      const refusal = pinRefusalOf(err);
      if (refusal) return pinRefusalReply(pool, th, reply, refusal);
      throw err;
    }
  };
}
