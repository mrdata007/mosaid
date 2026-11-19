// Process entry: read config, open the pool, listen. Stops cleanly on SIGINT / SIGTERM.
import { loadConfig, type Config } from './config.js';
import { pgPool } from './db.js';
import { checkMasterKey } from './files/keycheck.js';
import { devLogRecoverySender } from './auth/recovery.js';
import { buildServer } from './server.js';

let config: Config;
try {
  config = loadConfig(process.env);
} catch (e) {
  // The message names variables only (config.ts), never values.
  console.error((e as Error).message);
  process.exit(1);
}

const db = pgPool(config.databaseUrl, config.dbPoolMax);
try {
  // Verdict D1 F3b: the Drive master key must open a stored company key before anything is served.
  await checkMasterKey(db, config.filesMasterKey ?? null);
} catch (e) {
  console.error((e as Error).message);
  await db.end();
  process.exit(1);
}
// 0156: no SMS / e-mail provider yet. The dev server (loopback, insecure cookies only: config.ts) logs
// the owner's recovery code; any other server answers 503 recovery_unavailable.
const app = buildServer({ db, config, recoverySender: config.cookieSecure ? null : devLogRecoverySender() });

const stop = async () => {
  await app.close();
  await db.end();
  process.exit(0);
};
process.on('SIGINT', () => void stop());
process.on('SIGTERM', () => void stop());

await app.listen({ host: config.host, port: config.port });
