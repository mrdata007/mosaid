// Opaque session tokens and the database session check. A token is 32 random bytes (base64url);
// only its SHA-256 is stored. Every request re-checks it in the database (auth.session_context),
// so revoking a phone or a person is immediate.
import { createHash, randomBytes } from 'node:crypto';
import type { DbConn } from '../db.js';
import type { Session, SessionResolver } from '../executor.js';

export const SESSION_SECONDS = 12 * 60 * 60;
const TOKEN_RE = /^[A-Za-z0-9_-]{43}$/;

export const newToken = (): string => randomBytes(32).toString('base64url');
export const sha256hex = (s: string): string => createHash('sha256').update(s, 'utf8').digest('hex');

interface ContextRow {
  user_id: string;
  company_id: string;
  device_id: string;
  pin_verified_at: Date | string | null;
  step_up_renewed_at: Date | string | null;
  is_shop: boolean;
}

/** Inside the request transaction: SET LOCAL ROLE app_auth, then auth.session_context. */
export const dbSessions: SessionResolver = async (conn: DbConn, token: string): Promise<Session | null> => {
  if (!TOKEN_RE.test(token)) return null;
  await conn.query('SET LOCAL ROLE app_auth');
  const rows = await conn.query<ContextRow>(
    `SELECT user_id::text AS user_id, company_id::text AS company_id, device_id::text AS device_id, pin_verified_at, is_shop,
            auth.step_up_renewed_at($1) AS step_up_renewed_at
       FROM auth.session_context($1)`,
    [sha256hex(token)],
  );
  const r = rows[0];
  if (!r) return null;
  const hash = sha256hex(token);
  return {
    // Sliding PIN window (0410): a committed business step-up op moves step_up_renewed_at to now()
    // (pin_verified_at stays the real PIN entry); the database refuses to renew a PIN already older
    // than the window, a shop session, or a revoked one.
    renewStepUp: async (c: DbConn) => {
      await c.query('SELECT auth.renew_step_up($1)', [hash]);
    },
    customerSessionHash: hash,
    userId: r.user_id,
    companyId: r.company_id,
    deviceId: r.device_id,
    pinVerifiedAt: r.pin_verified_at === null ? null : new Date(r.pin_verified_at),
    stepUpRenewedAt: r.step_up_renewed_at === null || r.step_up_renewed_at === undefined ? null : new Date(r.step_up_renewed_at),
    isShop: r.is_shop,
  };
};
