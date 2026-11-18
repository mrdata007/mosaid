// Start-up check of the Drive master key (verdict D1 F3b). When at least one company key exists, the
// configured master key must open the oldest one, else the server refuses to start: with a mistyped
// or new key under the same label, old companies would fail closed, but a NEW company would get its
// key wrapped by the wrong master key and its files would be lost the day the right key returns.
// Runs as app_auth (no user): auth.file_key_probe (0064) returns one wrapped key, useless without
// the master key.
import type { DbPool } from '../db.js';
import { inTransaction } from '../executor.js';
import { unwrapKey, type MasterKey } from './crypto.js';

/** Throws Error('config_invalid: FILES_MASTER_KEY') when the key does not open the stored one. */
export async function checkMasterKey(pool: DbPool, master: MasterKey | null): Promise<'no_key' | 'no_rows' | 'ok'> {
  if (!master) return 'no_key';
  const rows = await inTransaction(pool, async (conn) => {
    await conn.query('SET LOCAL ROLE app_auth');
    return conn.query<{ company_id: string; key_id: string; wrapped_key: string }>(
      'SELECT company_id::text AS company_id, key_id::text AS key_id, wrapped_key FROM auth.file_key_probe()',
    );
  });
  const r = rows[0];
  if (!r) return 'no_rows';
  try {
    unwrapKey(master, r.company_id, r.key_id, r.wrapped_key);
  } catch {
    throw new Error('config_invalid: FILES_MASTER_KEY');
  }
  return 'ok';
}
