// `npm run migrate` — applies db/migrations with db/src/migrate.ts as the migration login
// (DATABASE_ADMIN_URL, e.g. erp_migrator). Prints only the versions applied.
import { fileURLToPath } from 'node:url';
import { migrate } from '../../../db/src/migrate.js';
import { openAdminDb, requireEnv } from './pg-db.js';

const dir = fileURLToPath(new URL('../../../db/migrations/', import.meta.url));
const db = await openAdminDb(requireEnv('DATABASE_ADMIN_URL'));
try {
  const done = await migrate(db, dir);
  console.log(done.length ? `applied: ${done.join(', ')}` : 'up to date');
} finally {
  await db.close();
}
