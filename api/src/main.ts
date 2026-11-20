// Process entry: read config, open the pool, listen. Stops cleanly on SIGINT / SIGTERM.
import { loadConfig, type Config } from './config.js';
import { pgPool } from './db.js';
import { realModelClient } from './ai/anthropic.js';
import { checkMasterKey } from './files/keycheck.js';
import { devLogRecoverySender } from './auth/recovery.js';
import { httpRecoverySender } from './auth/recovery-http.js';
import { diskStore } from './files/store.js';
import { FakeDocReader } from './inbox/reader.js';
import { startInboxWorker } from './inbox/worker.js';
import { buildServer } from './server.js';
import { reportServerFlagsSafely, serverFlagsOf } from './server-flags.js';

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
// 0157: the providers of the env file (RECOVERY_SMS_* / RECOVERY_EMAIL_*); none = the dev server on
// loopback logs the code, any other server answers 503 recovery_unavailable.
const recoverySender = httpRecoverySender(config.recovery ?? { sms: null, email: null }, undefined, config.cookieSecure ? null : devLogRecoverySender());
const app = buildServer({ db, config, aiClient, recoverySender });
// 0206: yes / no flags for the admin dashboard's health page (never a key or a value). Not awaited
// before listening, and a failure only logs its kind: the customer API starts anyway.
void reportServerFlagsSafely(db, serverFlagsOf({ recovery: config.recovery, aiClient, inboxReader: config.inboxReader }), (m) => app.log.warn(m));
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
