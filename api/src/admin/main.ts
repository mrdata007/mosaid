// Admin program entry (`npm run start:admin`): read its config, open its pool (erp_admin), listen.
// Its own process and port (8081); only Caddy's admin site reaches it. Stops cleanly on SIGINT / SIGTERM.
import { pgPool } from '../db.js';
import { loadAdminConfig, type AdminConfig } from './config.js';
import { buildAdminServer } from './server.js';

let config: AdminConfig;
try {
  config = loadAdminConfig(process.env);
} catch (e) {
  // Names variables only (config.ts), never values.
  console.error((e as Error).message);
  process.exit(1);
}

const db = pgPool(config.databaseUrl, config.dbPoolMax);
const app = buildAdminServer({ db, config });
console.log(`admin_ip_allow_list: ${config.allowIps ? 'on' : 'off'}`);

const stop = async () => {
  await app.close();
  await db.end();
  process.exit(0);
};
process.on('SIGINT', () => void stop());
process.on('SIGTERM', () => void stop());

await app.listen({ host: config.host, port: config.port });
