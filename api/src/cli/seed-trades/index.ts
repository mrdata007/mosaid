import { pathToFileURL } from 'node:url';
import type { Db } from '../../../../db/src/db.js';
import { openAdminDb, requireEnv } from '../pg-db.js';
import { seedActivities } from './activities.js';
import { seedCatalog } from './catalog.js';
import { bootstrap } from './company.js';
import { currentSales, seedHistory } from './documents.js';
import { parseArgs } from './profiles.js';

export async function seedTrade(db: Db, args: readonly string[]) {
  const { trade, name, base } = parseArgs(args);
  await db.exec('BEGIN');
  try {
    const team = await bootstrap(db, trade, base, name);
    const catalog = await seedCatalog(db, team, trade);
    const days = await seedHistory(db, trade, catalog);
    const { projects, sellable } = await seedActivities(db, team, trade, catalog, days);
    const posted = await currentSales(db, team, trade, catalog, projects, sellable);
    await db.exec('COMMIT');
    return { name, companyId: team.companyId, customers: catalog.customerIds.length, items: catalog.items.length,
      historyFrom: days[0]!, historyTo: days.at(-1)!, posted };
  } catch (error) {
    await db.exec('ROLLBACK');
    throw error;
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    const args = process.argv.slice(2);
    parseArgs(args);
    const db = await openAdminDb(requireEnv('DATABASE_ADMIN_URL'));
    try {
      const result = await seedTrade(db, args);
      console.log(`${result.name} — ${result.companyId}`);
      console.log(`${result.items} articles, ${result.customers} clients. Historique du ${result.historyFrom} au ${result.historyTo}.`);
      console.log(result.posted ? 'Factures courantes validées et numérotées.' : 'Factures courantes en brouillon (mentions de facturation à vérifier).');
    } finally {
      await db.close();
    }
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error));
    process.exitCode = 1;
  }
}
