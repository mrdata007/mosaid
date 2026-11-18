// `npm run reset-owner -- --company <uuid> --user <uuid> [--revoke-devices]`
// For a locked-out owner, AFTER calling him back on his known number (never by a link or SMS).
// Prints a new one-time enrolment code; when his new phone sets a PIN the lock is cleared (0038).
// --revoke-devices: his other phones stop at once (lost or stolen phone).
import { pathToFileURL } from 'node:url';
import type { Db } from '../../../db/src/db.js';
import { adminEnrolment, enrolLink } from './create-company.js';
import { openAdminDb, requireEnv } from './pg-db.js';

export async function resetOwner(db: Db, o: { companyId: string; userId: string; revokeDevices: boolean }): Promise<string> {
  const r = await db.query<{ ok: boolean }>(
    `SELECT EXISTS (SELECT 1 FROM memberships m JOIN company_roles r ON r.company_id = m.company_id AND r.id = m.role_id
                     WHERE m.company_id = $1 AND m.user_id = $2 AND m.active AND r.is_owner) AS ok`,
    [o.companyId, o.userId],
  );
  if (!r[0]?.ok) throw new Error('not_an_owner');
  if (o.revokeDevices) {
    await db.exec('BEGIN');
    try {
      const devs = await db.query<{ id: string }>(
        `UPDATE enrolled_devices SET revoked_at = now() WHERE company_id = $1 AND user_id = $2 AND revoked_at IS NULL RETURNING id::text AS id`,
        [o.companyId, o.userId],
      );
      for (const d of devs) {
        await db.query('UPDATE auth.sessions SET revoked_at = now() WHERE device_id = $1 AND revoked_at IS NULL', [d.id]);
        await db.query(`INSERT INTO auth.events (company_id, user_id, device_id, kind) VALUES ($1, $2, $3, 'device_revoked')`, [
          o.companyId,
          o.userId,
          d.id,
        ]);
      }
      await db.exec('COMMIT');
    } catch (e) {
      await db.exec('ROLLBACK');
      throw e;
    }
  }
  return adminEnrolment(db, { companyId: o.companyId, userId: o.userId, isShop: false, label: 'owner phone (reset)' });
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const get = (n: string) => {
    const i = process.argv.indexOf(`--${n}`);
    return i >= 0 ? process.argv[i + 1] : undefined;
  };
  const companyId = get('company');
  const userId = get('user');
  if (!companyId || !userId) {
    console.error('usage: reset-owner --company <uuid> --user <uuid> [--revoke-devices]');
    process.exit(1);
  }
  const db = await openAdminDb(requireEnv('DATABASE_ADMIN_URL'));
  try {
    const code = await resetOwner(db, { companyId, userId, revokeDevices: process.argv.includes('--revoke-devices') });
    console.log('enrolment code (10 minutes, single use; show as QR):');
    console.log(`erp-enrol:${code}`);
    console.log('or, on a computer, open once (same code, same 10 minutes):');
    console.log(enrolLink(code));
  } finally {
    await db.close();
  }
}
