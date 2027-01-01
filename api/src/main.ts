// Process entry: read config, open the pool, listen. Stops cleanly on SIGINT / SIGTERM.
import { loadConfig, type Config } from './config.js';
import { pgPool } from './db.js';
import { realModelClient } from './ai/anthropic.js';
import { aiChannel } from './ai/channel.js';
import { realGeminiClient } from './ai/gemini.js';
import { realGoogleAdapter } from './ai/router/adapters/google.js';
import { checkMasterKey } from './files/keycheck.js';
import { assertPasswordHashingWorks } from './auth/password.js';
import { devLogRecoverySender } from './auth/recovery.js';
import { httpRecoverySender } from './auth/recovery-http.js';
import { diskStore } from './files/store.js';
import { ModelDocReader, READER_GEMINI_MODEL } from './inbox/model-reader.js';
import { CAPTURE_FALLBACK_MODEL, CAPTURE_PRIMARY_MODEL, FakeCaptureReader, ModelCaptureReader } from './inbox/capture-reader.js';
import { FakeDocReader } from './inbox/reader.js';
import { startInboxGateWorker } from './inbox/gate-worker.js';
import { startInboxWorker } from './inbox/worker.js';
import { buildServer } from './server.js';
import { startAssistantAlerts } from './assistant-alerts/worker.js';
import { alertKeys } from './team-chat/alerts.js';
import { googleFromConfig } from './contacts/from-config.js';
import { startContactSync } from './contacts/worker.js';
import { startActivationSender } from './auth/activation-sender.js';
import { reportServerFlagsSafely, serverFlagsOf } from './server-flags.js';
import { fakeTextChatClient, realGeminiTextChatClient } from './text-chat/client.js';
import { fakeLiveClient, realLiveClient } from './voice-chat/live.js';

let config: Config;
try {
  config = loadConfig(process.env);
} catch (e) {
  // The message names variables only (config.ts), never values.
  console.error((e as Error).message);
  process.exit(1);
}

// 0193: passwords are argon2id (node:crypto, Node >= 24.7). A Node without a working argon2 never serves.
try {
  await assertPasswordHashingWorks();
} catch (e) {
  console.error((e as Error).message);
  process.exit(1);
}

const db = pgPool(config.databaseUrl, config.dbPoolMax);
// W5-7 Customer portal: dedicated DB pool (connected as erp_portal when PORTAL_DATABASE_URL is set).
const portalDb = pgPool(config.portalDatabaseUrl ?? config.databaseUrl, config.portalDbPoolMax ?? 5);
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
// Parler à Said (0225): the real Gemini Live client (PAID per minute) only when VOICE_CHAT=gemini (config.ts
// refuses it without GEMINI_API_KEY); the fake only when VOICE_CHAT=fake (refused in production). The
// log says which, never the key. Not reported to the admin flags: auth.report_server_flags (0206 / 0219)
// takes a fixed list, a new flag needs a migration.
const voiceChat = config.voiceChat ?? 'off';
const liveClient = voiceChat === 'gemini' && config.geminiApiKey ? realLiveClient(config.geminiApiKey) : voiceChat === 'fake' ? fakeLiveClient() : null;
console.log(`voice_chat: ${liveClient ? voiceChat : 'off'}`);
// Mosaid IA text chat (0850): reuses GEMINI_API_KEY; fake refused in production (config.ts).
const textChat = config.textChat ?? 'off';
const textChatClient = textChat === 'gemini' && config.geminiApiKey ? realGeminiTextChatClient(config.geminiApiKey) : textChat === 'fake' ? fakeTextChatClient() : null;
console.log(`text_chat: ${textChatClient ? textChat : 'off'}`);
const app = buildServer({
  db,
  portalDb,
  config: {
    ...config,
    voiceChat: liveClient ? config.voiceChat : 'off',
    textChat: textChatClient ? config.textChat : 'off',
  },
  aiClient,
  recoverySender,
  liveClient,
  textChatClient,
});
// Inbox reader (0115 / 0200): off unless INBOX_READER says otherwise ('off': no worker at all, so no
// model call); 'fake' is refused in production; 'claude' (paid, per-company budget) needs the key;
// 'gemini' (0219) = Gemini first, Opus as backup, needs both keys (config.ts). The log says which
// reader, never a key.
const inboxReader =
  config.inboxReader === 'fake'
    ? new FakeDocReader()
    : config.inboxReader === 'claude' && config.anthropicApiKey
      ? new ModelDocReader(realModelClient(config.anthropicApiKey))
      : config.inboxReader === 'gemini' && config.geminiApiKey && config.anthropicApiKey
        ? new ModelDocReader(realGeminiClient(config.geminiApiKey), {
            model: READER_GEMINI_MODEL,
            backup: new ModelDocReader(realModelClient(config.anthropicApiKey)),
          })
        : null;
console.log(`inbox_reader: ${inboxReader ? config.inboxReader : 'off'}`);
// Capture reader (1579): default off; 'fake' refused in production; 'gemini' = Helium primary + Hydrogen low fallback.
const captureAdapter = config.captureReader === 'gemini' && config.geminiApiKey ? realGoogleAdapter(config.geminiApiKey) : null;
const captureReader =
  config.captureReader === 'fake'
    ? new FakeCaptureReader()
    : captureAdapter
      ? new ModelCaptureReader(captureAdapter, {
          model: CAPTURE_PRIMARY_MODEL,
          backup: new ModelCaptureReader(captureAdapter, { model: CAPTURE_FALLBACK_MODEL, isFallback: true }),
        })
      : null;
console.log(`capture_reader: ${captureReader ? config.captureReader : 'off'}`);
console.log(`whatsapp_webhook: ${config.whatsappWebhook ?? 'off'}`);
// 0206: yes / no flags for the admin dashboard's health page (never a key or a value). Not awaited
// before listening, and a failure only logs its kind: the customer API starts anyway. The inbox
// flag is the reader actually running ('claude' without a key runs no reader -> 'off').
void reportServerFlagsSafely(db, serverFlagsOf({ recovery: config.recovery, aiClient, inboxReader: inboxReader ? config.inboxReader : 'off' }), (m) => app.log.warn(m));
const stopInbox =
  inboxReader || captureReader
    ? aiChannel(startInboxWorker)(
        { pool: db, files: diskStore(config.filesDir), masterKey: config.filesMasterKey ?? null, reader: inboxReader, captureReader, log: app.log },
        config.inboxPollMs ?? 5000,
      )
    : null;
// W5-5b (1222): the local RH gatekeeper (no AI model) on its own timer, reader on or off, and OUTSIDE
// aiChannel: filing an RH document is refused on the AI channel. Needs the files key to read pages.
const stopInboxGate = config.filesMasterKey
  ? startInboxGateWorker(
      { pool: db, files: diskStore(config.filesDir), masterKey: config.filesMasterKey, log: app.log },
      config.inboxPollMs ?? 5000,
    )
  : null;

// 1380: the activation outbox sender (needs the private key and the e-mail provider; both empty = off, logged on / off only).
const stopActivationSender =
  config.activationSender && config.recovery?.email && config.webOrigins[0]
    ? startActivationSender({ pool: db, key: config.activationSender.key, provider: config.recovery.email, ...(config.activationSender.replyTo ? { replyTo: config.activationSender.replyTo } : {}), appUrl: config.webOrigins[0], log: app.log })
    : null;
console.log(`activation_sender: ${stopActivationSender ? 'on' : 'off'}`);

// 1634: the assistant's alerts on the phones that asked for them (no key pair without the files master key: off).
const assistantKeys = alertKeys(config.filesMasterKey ?? null);
const stopAssistantAlerts = assistantKeys ? startAssistantAlerts({ pool: db, keys: assistantKeys, financeAgent: config.financeAgent ?? 'off', contact: 'https://mosaid.ma', log: app.log }) : null;
console.log(`assistant_alerts: ${stopAssistantAlerts ? 'on' : 'off'}`);

// 1635: the Google contacts of the people who connected them (GOOGLE_CONTACTS; needs the files master key), and, always, the
// hourly clean-up of the contacts to sort: the phone's too, with Google off.
const googleContacts = googleFromConfig(config);
const googleSide = googleContacts && config.filesMasterKey ? { google: googleContacts, masterKey: config.filesMasterKey } : null;
const stopContactSync = startContactSync({ pool: db, side: googleSide, log: app.log });
console.log(`google_contacts: ${googleSide ? 'on' : 'off'}`);

const stop = async () => {
  await stopContactSync();
  await stopAssistantAlerts?.();
  stopActivationSender?.();
  if (stopInboxGate) await stopInboxGate();
  if (stopInbox) await stopInbox();
  await app.close();
  await portalDb.end();
  await db.end();
  process.exit(0);
};
process.on('SIGINT', () => void stop());
process.on('SIGTERM', () => void stop());

await app.listen({ host: config.host, port: config.port });
