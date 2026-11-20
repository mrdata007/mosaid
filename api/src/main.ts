// Process entry: read config, open the pool, listen. Stops cleanly on SIGINT / SIGTERM.
import { loadConfig, type Config } from './config.js';
import { pgPool } from './db.js';
import { realModelClient } from './ai/anthropic.js';
import { routedModelClient } from './ai/client.js';
import { realGeminiClient } from './ai/gemini.js';
import { checkMasterKey } from './files/keycheck.js';
import { devLogRecoverySender } from './auth/recovery.js';
import { diskStore } from './files/store.js';
import { FakeDocReader } from './inbox/reader.js';
import { startInboxWorker } from './inbox/worker.js';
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
// AI: one real (paid) client per provider whose key is set; the switch's model picks the provider.
// The log says on / off per provider, never a key.
const anthropic = config.anthropicApiKey ? realModelClient(config.anthropicApiKey) : undefined;
const gemini = config.geminiApiKey ? realGeminiClient(config.geminiApiKey) : undefined;
const aiClient = anthropic || gemini ? routedModelClient({ anthropic, gemini }) : null;
console.log(`marches_ai_model_client: anthropic ${anthropic ? 'on' : 'off'}, gemini ${gemini ? 'on' : 'off'}`);
// 0156: no SMS / e-mail provider yet. The dev server (loopback, insecure cookies only: config.ts) logs
// the owner's recovery code; any other server answers 503 recovery_unavailable.
const app = buildServer({ db, config, aiClient, recoverySender: config.cookieSecure ? null : devLogRecoverySender() });
// Inbox reader (0115): off unless INBOX_READER says otherwise; 'fake' is refused in production.
const stopInbox =
  config.inboxReader === 'fake'
    ? startInboxWorker(
        { pool: db, files: diskStore(config.filesDir), masterKey: config.filesMasterKey ?? null, reader: new FakeDocReader(), log: app.log },
        config.inboxPollMs ?? 5000,
      )
    : null;

const stop = async () => {
  if (stopInbox) await stopInbox();
  await app.close();
  await db.end();
  process.exit(0);
};
process.on('SIGINT', () => void stop());
process.on('SIGTERM', () => void stop());

await app.listen({ host: config.host, port: config.port });
