// `npm run calc-market -- [--days 90]`
// Calculateur de devis « Repère Mosaid » (1407): recomputes the anonymised market references (only aggregates; a key is
// written only with at least 5 contributing companies; test companies and companies that opted out are left out). Run
// nightly as the migration login (DATABASE_ADMIN_URL). Prints the number of keys written. The timer is installed by the
// lead (nothing is scheduled by this repository).
import { pathToFileURL } from 'node:url';
import type { Db } from '../../../db/src/db.js';
import { openAdminDb, requireEnv } from './pg-db.js';

export async function refreshCalcMarket(db: Db, days = 90): Promise<number> {
  if (!Number.isInteger(days) || days < 30) throw new Error('invalid_input');
  const r = await db.query<{ n: number }>('SELECT app.calc_market_refresh($1, 5) AS n', [days]);
  return Number(r[0]?.n ?? 0);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const i = process.argv.indexOf('--days');
  const days = i >= 0 ? Number(process.argv[i + 1]) : 90;
  const db = await openAdminDb(requireEnv('DATABASE_ADMIN_URL'));
  try {
    console.log(`Repère Mosaid: ${await refreshCalcMarket(db, days)} keys written (last ${days} days, 5 companies at least)`);
  } finally {
    await db.close();
  }
}
