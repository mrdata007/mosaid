// Helpers for the staff PIN / module switch / route audit tests (migration 1494). server.ts now registers the
// PIN routes, the module routes and the central role gate itself.
import { Writable } from 'node:stream';
import { sha256hex } from '../src/auth/session.js';
import type { DbPool } from '../src/db.js';
import { pinInput } from '../src/admin/pin-routes.js';
import { buildAdminServer, type AdminServerDeps } from '../src/admin/server.js';
import type { TestDb } from '../../db/src/testing.js';
import { adminTestConfig, fastHasher, testHasher, type AdminApp, type Staff } from './admin-helpers.js';

export const PIN = '583920';

/** The admin server (PIN routes, module routes and the central role gate come from server.ts). */
export async function secApp(pool: DbPool, over: Parameters<typeof adminTestConfig>[0] = {}, extra: Partial<AdminServerDeps> = {}): Promise<AdminApp> {
  const logs: string[] = [];
  const hasher = fastHasher();
  const config = adminTestConfig(over);
  const app = buildAdminServer({
    db: pool,
    config,
    hasher,
    ...extra,
    logStream: new Writable({
      write(chunk, _enc, cb) {
        logs.push(String(chunk));
        cb();
      },
    }),
  });
  await app.ready();
  return { app, hasher, logs };
}

/** Gives a staff member a PIN and marks this session's PIN as typed now (straight in the database: no route needed). */
export async function grantPin(t: TestDb, s: Staff, cookie: string, pin = PIN): Promise<void> {
  const made = await testHasher().hash(pinInput(pin));
  await t.db.query(
    `INSERT INTO staff.pin_state (staff_id, pin_hash, pin_salt, pin_set_at) VALUES ($1, $2, $3, now())
       ON CONFLICT (staff_id) DO UPDATE SET pin_hash = EXCLUDED.pin_hash, pin_salt = EXCLUDED.pin_salt, pin_set_at = now(), failed_count = 0, locked_until = NULL, lock_count = 0`,
    [s.id, made.hash, made.salt],
  );
  await markPinTyped(t, s, cookie);
}

/** The PIN was typed in this session now. */
export async function markPinTyped(t: TestDb, s: Staff, cookie: string, agoMinutes = 0): Promise<void> {
  const token = cookie.split('=')[1] ?? '';
  await t.db.query(
    `INSERT INTO staff.pin_sessions (token_hash, staff_id, verified_at) VALUES ($1, $2, now() - ($3 || ' minutes')::interval)
       ON CONFLICT (token_hash) DO UPDATE SET verified_at = EXCLUDED.verified_at`,
    [sha256hex(token), s.id, String(agoMinutes)],
  );
}
