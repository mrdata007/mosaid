// Process entry: read config, open the pool, listen. Stops cleanly on SIGINT / SIGTERM.
import { loadConfig, type Config } from './config.js';
import { pgPool } from './db.js';
import { realModelClient } from './ai/anthropic.js';
import { checkMasterKey } from './files/keycheck.js';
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
// Marchés AI: a real (paid) model client only when the key is set; the log says on / off, never the key.
const aiClient = config.anthropicApiKey ? realModelClient(config.anthropicApiKey) : null;
console.log(`marches_ai_model_client: ${aiClient ? 'on' : 'off'}`);
const app = buildServer({ db, config, aiClient });

const stop = async () => {
  await app.close();
  await db.end();
  process.exit(0);
};
process.on('SIGINT', () => void stop());
process.on('SIGTERM', () => void stop());

await app.listen({ host: config.host, port: config.port });
