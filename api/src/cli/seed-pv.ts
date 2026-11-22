import { seedMarketArchives } from '../marches/seed.js';
import { openAdminDb, requireEnv } from './pg-db.js';
const manifest = process.argv[2];
if (!manifest || process.argv.length !== 3) throw new Error('usage: seed-pv <official-archive-manifest.json>');
const db = await openAdminDb(requireEnv('DATABASE_NOTICE_URL'));
try {
  console.info('Verified public consultations', await seedMarketArchives(db, manifest));
} finally {
  await db.close();
}
