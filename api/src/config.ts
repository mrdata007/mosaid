// Server configuration, read from the environment once at start and validated.
// An error names the variable, never its value (values may be passwords or keys).
import { z } from '@erp/contract';
import type { KeyObject } from 'node:crypto';
import { parseSealPrivateKey } from './auth/activation-seal.js';
import { providerFromEnv, smsNeedsEmail, type RecoveryProviders } from './auth/recovery-http.js';
import { parseMasterKey, type MasterKey } from './files/crypto.js';
import { MIN_INBOX_LINK_SECRET_LENGTH } from './inbox/link-token.js';
import { MIN_SECRET_LENGTH } from './mail/unsub.js';
import { guideSettingsFromEnv, packBtpSettingsFromEnv, type GuideBrevoSettings } from './mail/brevo-guide.js';
import { loadPrices, loadRoutes, type Price } from './ai/router/routes.js';
import { ENDPOINT_KEY_ENV_RE, loadEndpoints } from './ai/router/endpoints.js';
import type { EndpointTable, RouteTable } from './ai/router/types.js';

const LOG_LEVELS = ['fatal', 'error', 'warn', 'info', 'debug', 'trace', 'silent'] as const;

const EnvSchema = z.object({
  DATABASE_URL: z.string().min(1),
  HOST: z.string().min(1).default('0.0.0.0'),
  PORT: z.coerce.number().int().min(0).max(65535).default(8080),
  DB_POOL_MAX: z.coerce.number().int().min(1).max(100).default(10),
  LOG_LEVEL: z.enum(LOG_LEVELS).default('info'),
  // Behind Caddy (Block E) the proxy address is trusted; locally nothing is.
  TRUST_PROXY: z.enum(['true', 'false']).default('false'),
  // Mixed into every PIN hash; kept outside the database. Never logged, never in git.
  PIN_PEPPER: z.string().min(32),
  // Login routes: tries per minute per IP address, and per phone (device secret or session).
  AUTH_IP_MAX_PER_MIN: z.coerce.number().int().min(1).default(30),
  AUTH_DEVICE_MAX_PER_MIN: z.coerce.number().int().min(1).default(10),
  // Phone enrolment (POST /v1/auth/enrol): tries per minute per IP address.
  ENROL_IP_MAX_PER_MIN: z.coerce.number().int().min(1).default(10),
  // 0193: password login and first-login set-up (POST /v1/web/password/login, /v1/web/setup): tries per
  // minute per IP address (each try costs an argon2 hash). Per identifier: 10 a minute, fixed.
  PASSWORD_IP_MAX_PER_MIN: z.coerce.number().int().min(1).default(10),
  RESET_IP_MAX_PER_HOUR: z.coerce.number().int().min(1).default(6),
  // Other routes, per IP address and minute: operations, file uploads, health check.
  // A whole office (or many customers of one mobile operator) shares one address, and opening the app costs up to 36
  // calls, a screen 16: at 600 a minute some fifteen people working at once were refused. One user alone stays far below.
  OP_IP_MAX_PER_MIN: z.coerce.number().int().min(1).default(3000),
  FILES_IP_MAX_PER_MIN: z.coerce.number().int().min(1).default(120),
  HEALTH_IP_MAX_PER_MIN: z.coerce.number().int().min(1).default(60),
  ISSUE_REGISTER_HEALTH_DIR: z.string().min(1).optional(),
  // Photos and documents: <FILES_DIR>/<company_id>/<file_id> (a volume in Docker, Block E).
  FILES_DIR: z.string().min(1).default('./data/files'),
  // Drive encryption at rest (0064): the master key that wraps each company's data key. 32 random
  // bytes, base64 (e.g. `node -e "console.log(require('crypto').randomBytes(32).toString('base64'))"`).
  // Lives only in the server environment and in the owner's two sealed copies: never in git, a log
  // or a chat. LOST KEY = EVERY DRIVE FILE LOST. Required when NODE_ENV=production or COOKIE_SECURE
  // is true (the default); a local dev setup without it starts and Drive answers 500 internal. At
  // start the key must open the oldest stored company key (api/src/files/keycheck.ts). FILES_MASTER_KEY_ID: its short label, stored in front of each wrapped key.
  FILES_MASTER_KEY: z.string().optional(),
  FILES_MASTER_KEY_ID: z.string().optional(),
  // Boîte de réception (0115): who reads uploaded papers. 'off' (default): items wait as 'received'.
  // 'fake': a test reader with no network and no cost (dev / demo only; refused in production).
  // 'claude' (0200): Claude Opus reads every page, a PAID call per item counted against each company's
  // monthly AI budget (0140); needs ANTHROPIC_API_KEY. 'gemini' (0219): Gemini 4 Neon reads first, Claude
  // Opus reads again when Gemini fails (each call paid and counted the same way); needs GEMINI_API_KEY and
  // ANTHROPIC_API_KEY. Production default stays off: on = Ali's call.
  INBOX_READER: z.enum(['off', 'fake', 'claude', 'gemini']).default('off'),
  // Mosaid Capture reader (1579): 'off' (default), 'fake' (dev/tests only, refused in production),
  // 'gemini' (gemini-helium primary + gemini-4-hydrogen low fallback via googleAdapter; needs GEMINI_API_KEY).
  CAPTURE_READER: z.enum(['off', 'fake', 'gemini']).default('off'),
  // Capture Slice 2 (1581/1584): WhatsApp Business Cloud API webhook kill switch ('off' default).
  // When 'on', all 4 Meta env vars AND ClamAV (unless INBOX_PUBLIC_ALLOW_UNSCANNED='on') are required.
  WHATSAPP_WEBHOOK: z.enum(['off', 'on']).default('off'),
  WHATSAPP_VERIFY_TOKEN: z.string().optional(),
  WHATSAPP_APP_SECRET: z.string().optional(),
  WHATSAPP_ACCESS_TOKEN: z.string().optional(),
  WHATSAPP_PHONE_NUMBER_ID: z.string().optional(),
  WHATSAPP_DISPLAY_NUMBER: z.string().optional(),
  WHATSAPP_SALES_BOT: z.enum(['on', 'off']).default('on'),
  WHATSAPP_SALES_BOT_MAX_PER_DAY: z.coerce.number().int().min(1).max(1000).default(30),
  WHATSAPP_IP_MAX_PER_MIN: z.coerce.number().int().min(1).max(1000).default(300),
  // Contacts from Google (1635, docs/contact-sources.md): 'off' (default: only the phone import), 'fake' (invented people, no
  // network; refused in production), 'on' (needs the two keys of MOSAID's own Google project and FILES_MASTER_KEY). The page
  // Google sends people back to is <first of WEB_ORIGINS>/google/retour, declared word for word in that project.
  GOOGLE_CONTACTS: z.enum(['off', 'fake', 'on']).default('off'),
  GOOGLE_CLIENT_ID: z.string().optional(),
  GOOGLE_CLIENT_SECRET: z.string().optional(),
  INBOX_POLL_MS: z.coerce.number().int().min(1000).max(600_000).default(5000),
  // Voice slice 6: the ElevenLabs key for names spoken at run time (POST /v1/voice/name). Optional:
  // without it new names answer 503 voice_off and voice.status says available false; stored clips
  // and the pack still play. Lives only in the server environment: never in git, a log, the web app.
  ELEVENLABS_API_KEY: z.string().optional(),
  // Browser login (Plan 4b W-D3). Comma-separated origins allowed to send cookie-authenticated
  // requests (e.g. https://app.mosaid.ma). Empty = no browser may use the cookie routes.
  WEB_ORIGINS: z.string().default(''),
  // true (default): __Host- cookies with Secure. false: plain cookie names without Secure, for a
  // local http dev setup only; refused unless HOST is a loopback address, NODE_ENV is not
  // production, TRUST_PROXY is off and every WEB_ORIGINS entry is http on loopback.
  COOKIE_SECURE: z.enum(['true', 'false']).default('true'),
  NODE_ENV: z.string().optional(),
  // Marchés AI (0140/0141): the Claude API key. Absent or empty = no model client (the AI routes
  // answer 503 ai_unavailable). Set = calls are possible, but only for a company whose switch is on,
  // inside its budget. Never logged, never in git.
  ANTHROPIC_API_KEY: z.string().optional(),
  // Inbox reader 'gemini' (0219) and VOICE_CHAT=gemini (0225): the Google Gemini API key. Never logged,
  // never in git.
  GEMINI_API_KEY: z.string().optional(),
  // Owner recovery codes (0157): one SMS and one e-mail provider, an HTTPS JSON API each (see
  // api/src/auth/recovery-http.ts for the templates). Empty URL = that channel off. No provider at all
  // = the recovery routes answer 503 recovery_unavailable (the dev server on loopback logs the code).
  // E-mail alone is allowed (SMS is optional); SMS alone is refused.
  RECOVERY_SMS_URL: z.string().optional(),
  RECOVERY_SMS_KEY: z.string().optional(),
  RECOVERY_SMS_AUTH: z.string().optional(),
  RECOVERY_SMS_BODY: z.string().optional(),
  RECOVERY_SMS_FROM: z.string().optional(),
  RECOVERY_SMS_FORMAT: z.string().optional(),
  RECOVERY_EMAIL_FORMAT: z.string().optional(),
  RECOVERY_EMAIL_URL: z.string().optional(),
  RECOVERY_EMAIL_KEY: z.string().optional(),
  RECOVERY_EMAIL_AUTH: z.string().optional(),
  RECOVERY_EMAIL_BODY: z.string().optional(),
  RECOVERY_EMAIL_FROM: z.string().optional(),
  // Brevo HTML template ids of the e-mails (JSON, see mail/brevo.ts). Empty = plain text only.
  MAIL_TEMPLATE_IDS: z.string().optional(),
  // 1380 activation link: the SENDER of the outbox lives here (the admin program has no outbound network). The private
  // key (PEM, RSA 2048+, line breaks may be written as \n) opens the tokens the admin program sealed under the public key;
  // empty = the sender is off (links stay "en attente" then "non envoyé"). ACTIVATION_REPLY_TO = where a reply goes.
  ACTIVATION_OUTBOX_PRIVATE_KEY: z.string().optional(),
  ACTIVATION_REPLY_TO: z.string().optional(),
  // AI connectors (MCP plan M1). MCP_PUBLIC_URL = the issuer origin, e.g. https://mcp.mosaid.ma (the
  // connector URL people paste is <it>/mcp). Empty = no MCP or OAuth route is registered at all.
  MCP_PUBLIC_URL: z.string().default(''),
  // The web app's consent page (enrolled browser + PIN), e.g. https://app.mosaid.ma/connecteurs/autoriser.
  // Its origin must be one of WEB_ORIGINS.
  MCP_CONSENT_URL: z.string().default(''),
  // Redirect URIs a client may use (comma-separated, exact; an entry ending in {id} matches one path
  // segment of letters, digits, '-' and '_'). Default: Claude and ChatGPT only (plan §3.1).
  // Why the ChatGPT {id} entry stays (security review M1): OpenAI's apps-sdk auth page lists two
  // callbacks, connector_platform_oauth_redirect (servers with RFC 9207 `iss`, as here) and
  // connector/oauth/{callback_id}; a ChatGPT DCR may list both, and one off-list URI refuses the whole
  // registration. The pattern is host-fixed to chatgpt.com and one safe path segment, so a code can
  // only ever go back to ChatGPT. Drop it from MCP_REDIRECT_URIS once M4 shows ChatGPT never sends it.
  MCP_REDIRECT_URIS: z
    .string()
    .default('https://claude.ai/api/mcp/auth_callback,https://chatgpt.com/connector_platform_oauth_redirect,https://chatgpt.com/connector/oauth/{id}'),
  // Hosts whose Client ID Metadata Documents (CIMD) the server fetches (no other host, no redirect).
  MCP_CIMD_HOSTS: z.string().default('claude.ai,chatgpt.com'),
  // Dev only: MCP Inspector on loopback (http://localhost / 127.0.0.1 redirects, an http issuer on
  // loopback). Refused unless HOST is loopback, NODE_ENV is not production and TRUST_PROXY is off.
  MCP_DEV_LOOPBACK: z.enum(['true', 'false']).default('false'),
  // Per connection: calls per minute and per day; per company per day; DCR registrations per IP and minute.
  MCP_CALLS_PER_MIN: z.coerce.number().int().min(1).default(60),
  MCP_CALLS_PER_DAY: z.coerce.number().int().min(1).default(2000),
  MCP_COMPANY_CALLS_PER_DAY: z.coerce.number().int().min(1).default(10000),
  // Draft tools (M3), per connection, on top of the limits above.
  MCP_DRAFTS_PER_MIN: z.coerce.number().int().min(1).default(10),
  MCP_DRAFTS_PER_DAY: z.coerce.number().int().min(1).default(100),
  MCP_COMPANY_DRAFTS_PER_MIN: z.coerce.number().int().min(1).default(30),
  MCP_COMPANY_DRAFTS_PER_DAY: z.coerce.number().int().min(1).default(300),
  MCP_REGISTER_IP_MAX_PER_MIN: z.coerce.number().int().min(1).default(10),
  // Public site (mosaid.ma): exact origins allowed to send POST /v1/public/demo-request (CORS on that
  // route only), comma-separated. https, or http on loopback for a local test.
  PUBLIC_SITE_ORIGINS: z.string().default('https://mosaid.ma'),
  // Demo requests: tries per IP address and hour (good, bad and honeypot all count).
  DEMO_IP_MAX_PER_HOUR: z.coerce.number().int().min(1).max(1000).default(10),
  // 1480 Self-service sign-up: OFF by default (Ali's release bar; lead flips it on at go-live).
  SELF_SIGNUP_ENABLED: z.enum(['true', 'false']).default('false'),
  // Global daily cap on verified self-signup companies (Casablanca calendar day). Above it: polite refusal + alert.
  SELF_SIGNUP_DAILY_MAX: z.coerce.number().int().min(1).max(10000).default(20),
  // Separate, higher daily cap on pending sign-up submissions so junk submits cannot exhaust SELF_SIGNUP_DAILY_MAX.
  SELF_SIGNUP_PENDING_MAX: z.coerce.number().int().min(1).max(100000).default(200),
  // 1610 Guide 2027 leads (ad funnel): OFF unless both Brevo ids are set (mail/brevo-guide.ts). The Brevo key is the
  // e-mail one (RECOVERY_EMAIL_KEY). Tries per IP and hour (phones share carrier addresses: higher than the demo form),
  // and Brevo double opt-in calls a day (the free plan sends about 300 e-mails a day in all).
  BREVO_GUIDE_LIST_ID: z.string().optional(),
  BREVO_GUIDE_DOI_TEMPLATE_ID: z.string().optional(),
  // 1619 Pack BTP & Marchés publics ad funnel: independent Brevo list + DOI template (shares GUIDE_BREVO_DAILY_MAX).
  BREVO_PACK_BTP_LIST_ID: z.string().optional(),
  BREVO_PACK_BTP_DOI_TEMPLATE_ID: z.string().optional(),
  GUIDE_IP_MAX_PER_HOUR: z.coerce.number().int().min(1).max(1000).default(30),
  GUIDE_NET_MAX_PER_HOUR: z.coerce.number().int().min(1).max(10000).default(60),
  // Default 100: the free plan's ~300 e-mails a day are shared with recovery, billing and lifecycle mail.
  GUIDE_BREVO_DAILY_MAX: z.coerce.number().int().min(0).max(100000).default(100),
  // Phone alert for a new demo request: an ntfy topic URL (the same ALERT_NTFY_URL as the ops alerts).
  // Empty = no alert. The topic name is the only secret: never logged.
  ALERT_NTFY_URL: z.string().optional(),
  // Automatic e-mails (design 2026-11-20): the key that signs the unsubscribe links. Absent = the
  // unsubscribe route answers 503 (and the send-notifications job only previews). 32 characters at least.
  MAIL_UNSUBSCRIBE_SECRET: z.string().optional(),
  // 1459 « Actualités »: shared key of the n8n workflow 11 (header X-Mosaid-Key on POST /v1/public/site-posts). NOT the lifecycle key. Empty = the route answers 404.
  N8N_SITE_POSTS_KEY: z.string().optional(),
  // 1481 Ops status: shared key of the n8n workflow 16 (header X-Mosaid-Key on GET /v1/public/ops-status). Separate from N8N_LIFECYCLE_KEY and N8N_SITE_POSTS_KEY. Empty = the route answers 404.
  N8N_OPS_STATUS_KEY: z.string().optional(),
  // Optional public API origin for List-Unsubscribe header on collection e-mails (https, or http on loopback).
  MAIL_PUBLIC_URL: z.string().optional(),
  MONEY_EMAIL_SENDERS: z.string().optional(),
  // Parler à Said (0225, plan 2026-11-21-voice-chat-gemini-live.md §3.3): 'off' (default): no
  // /v1/voice-chat route at all and voice_chat.status says available false. 'fake': a scripted Gemini
  // with no network and no cost (dev / demo only; refused in production). 'gemini': spoken conversation on
  // Gemini Live, PAID per minute, counted against each company's monthly AI budget; needs GEMINI_API_KEY.
  VOICE_CHAT: z.enum(['off', 'fake', 'gemini']).default('off'),
  // Caps: seconds per conversation (10..540, under Google's 10-minute connection), minutes a Casablanca
  // day / month per company, conversations live at once on this server.
  VOICE_CHAT_SESSION_SECONDS: z.coerce.number().int().min(10).max(540).default(300),
  VOICE_CHAT_DAY_MINUTES: z.coerce.number().int().min(1).max(1440).default(20),
  VOICE_CHAT_MONTH_MINUTES: z.coerce.number().int().min(1).max(44640).default(60),
  VOICE_CHAT_MAX_LIVE: z.coerce.number().int().min(1).max(1000).default(20),
  // Mosaid IA text chat (0850): 'off' (default), 'fake' (dev / tests only; refused in production),
  // 'gemini' (Gemini generateContent, paid, counted against company monthly AI budget; needs GEMINI_API_KEY).
  TEXT_CHAT: z.enum(['off', 'fake', 'gemini']).default('off'),
  // Finance agent V1 (0706-0710): 'off' (default), 'test' (test companies on rollout list only), 'on'.
  FINANCE_AGENT: z.enum(['off', 'test', 'on']).default('off'),
  // Installable web app / PWA (0790): 'off' (default), 'on', 'kill' (soft rollback: clients unregister worker).
  PWA_MODE: z.enum(['off', 'on', 'kill']).default('off'),
  // W5-5c (1221): public inbox upload link kill switch ('off' default) + HMAC signing secret (min 32 chars).
  INBOX_PUBLIC: z.enum(['off', 'on']).default('off'),
  INBOX_LINK_SECRET: z.string().optional(),
  INBOX_PUBLIC_IP_MAX_PER_MIN: z.coerce.number().int().min(1).max(1000).default(10),
  // Explicit opt-in override allowing INBOX_PUBLIC=on without ClamAV (logged loudly at boot).
  INBOX_PUBLIC_ALLOW_UNSCANNED: z.enum(['off', 'on']).default('off'),
  // W5-5c (Ali decision): ClamAV (clamd INSTREAM) scanner; required when INBOX_PUBLIC=on unless override is set.
  CLAMAV_HOST: z.string().optional(),
  CLAMAV_PORT: z.coerce.number().int().min(1).max(65535).default(3310),
  CLAMAV_SOCKET: z.string().optional(),
  CLAMAV_TIMEOUT_MS: z.coerce.number().int().min(500).max(60_000).default(10_000),
  // W5-7 Customer portal (1250-1255): isolated pool / origin / pepper / limits (defaults keep existing deploys working).
  PORTAL_DATABASE_URL: z.string().optional(),
  PORTAL_DB_POOL_MAX: z.coerce.number().int().min(1).max(50).default(5),
  PORTAL_ORIGINS: z.string().default('https://portail.mosaid.ma'),
  PORTAL_PUBLIC_URL: z.string().default('https://portail.mosaid.ma'),
  PORTAL_PEPPER: z.string().optional(),
  PORTAL_IP_MAX_PER_MIN: z.coerce.number().int().min(1).default(30),
  PORTAL_PDF_MAX_PER_MIN: z.coerce.number().int().min(1).default(15),
  // AI model router (groundwork after launch, api/src/ai/router): a JSON object overriding the route of
  // some workflows ({"text_chat": {"model": "gemini-4-hydrogen", "fallback": null}}; the full Hydrogen rollback lists
  // all five Mosaid IA workflows: deploy/docker-compose.prod.yml). Absent = every workflow keeps the model it uses today.
  // A fallback naming its route's own provider and model is refused (a second identical paid call). Checked at start (a bad entry names the workflow, never a value).
  AI_ENDPOINTS: z.string().optional(),
  AI_ROUTES: z.string().optional(),
  // Extra model prices for the router's cost log (JSON: model -> USD per million tokens). Absent = the
  // prices the database already knows.
  AI_PRICES: z.string().optional(),
});

const LOOPBACK_HOSTS = new Set(['127.0.0.1', '::1', 'localhost']);

/** 'https://app.example.ma' -> itself; anything that is not exactly an origin -> null. http only on loopback. */
const isHttpLoopback = (o: string): boolean => {
  const u = new URL(o);
  return u.protocol === 'http:' && LOOPBACK_HOSTS.has(u.hostname.replace(/^\[|\]$/g, ''));
};

function parseOrigin(s: string): string | null {
  let u: URL;
  try {
    u = new URL(s);
  } catch {
    return null;
  }
  if (u.origin !== s) return null; // a path, a trailing slash, user info, ... is not an origin
  if (u.protocol === 'https:') return s;
  if (u.protocol === 'http:' && LOOPBACK_HOSTS.has(u.hostname.replace(/^\[|\]$/g, ''))) return s;
  return null;
}

/** AI connectors (MCP plan M1). Absent / null = off: no /mcp, /oauth or /.well-known route. */
export interface McpConfig {
  /** Issuer = this origin (https; http only on loopback with devLoopback). */
  issuer: string;
  /** The protected resource (the connector URL): issuer + '/mcp'. */
  resource: string;
  /** The web app's consent page. */
  consentUrl: string;
  /** Allowed redirect URIs: exact, or a prefix ending in '{id}' (one safe path segment). */
  redirectUris: readonly string[];
  /** Hosts a CIMD document may be fetched from. */
  cimdHosts: readonly string[];
  /** MCP Inspector on loopback (dev only). */
  devLoopback: boolean;
  callsPerMinute: number;
  callsPerDay: number;
  companyCallsPerDay: number;
  /** Draft tools per connection (M3), counted on top of the general limits. */
  draftsPerMinute: number;
  draftsPerDay: number;
  /** Draft tools of the whole company, every connection (0223). */
  companyDraftsPerMinute: number;
  companyDraftsPerDay: number;
  registerIpMax: number;
}

export interface Config {
  databaseUrl: string;
  procurement?: { url: string; key: string };
  host: string;
  port: number;
  dbPoolMax: number;
  logLevel: (typeof LOG_LEVELS)[number];
  trustProxy: boolean;
  pinPepper: string;
  authIpMax: number;
  authDeviceMax: number;
  enrolIpMax: number;
  /** 0193: password routes per IP and minute; absent = 10. */
  passwordIpMax?: number;
  /** Password reset requests per IP and hour (RESET_IP_MAX_PER_HOUR); absent = 6. */
  resetIpMaxPerHour?: number;
  opIpMax: number;
  filesIpMax: number;
  healthIpMax: number;
  /** Read-only operations status volume. Contains neither series nor backup credentials. */
  issueRegisterHealthDir?: string;
  filesDir: string;
  /** Drive master key (FILES_MASTER_KEY); null or absent = Drive off. */
  filesMasterKey?: MasterKey | null;
  /** ElevenLabs key (ELEVENLABS_API_KEY); null or absent = no new name clips. Never logged. */
  elevenLabsApiKey?: string | null;
  /** Exact origins allowed for cookie-authenticated (browser) requests. */
  webOrigins: readonly string[];
  /** true: __Host- cookie names + Secure. false: dev on loopback only. */
  cookieSecure: boolean;
  /** AI connectors; absent or null = off. */
  mcp?: McpConfig | null;
  /** 0157: the owner-recovery code providers (RECOVERY_SMS_* / RECOVERY_EMAIL_*); absent = none. */
  recovery?: RecoveryProviders;
  /** 1380: the activation outbox sender (private key + reply-to); absent or null = off. Needs recovery.email too. */
  activationSender?: { key: KeyObject; replyTo?: string } | null;
  /** Marchés AI: Claude API key (ANTHROPIC_API_KEY); null or absent = no model client. */
  anthropicApiKey?: string | null;
  /** Inbox reader (0115); absent = off. */
  inboxReader?: 'off' | 'fake' | 'claude' | 'gemini';
  /** Mosaid Capture reader (1579); absent = off. */
  captureReader?: 'off' | 'fake' | 'gemini';
  /** Capture Slice 2 (1581/1584): WhatsApp webhook switch ('off' default) and Meta credentials by name only. */
  whatsappWebhook?: 'off' | 'on';
  whatsappVerifyToken?: string;
  whatsappAppSecret?: string;
  whatsappAccessToken?: string;
  whatsappPhoneNumberId?: string;
  whatsappDisplayNumber?: string;
  whatsappSalesBot?: 'on' | 'off';
  whatsappSalesBotMaxPerDay?: number;
  whatsappIpMaxPerMin?: number;
  /** Contacts from Google (1635); absent or null = off. The secret is never logged. */
  googleContacts?: 'fake' | { clientId: string; clientSecret: string } | null;
  /** Inbox reader 'gemini' (GEMINI_API_KEY); null or absent = none. */
  geminiApiKey?: string | null;
  inboxPollMs?: number;
  /** Origins of the public site allowed to post a demo request; absent = ['https://mosaid.ma']. */
  publicSiteOrigins?: readonly string[];
  /** Demo requests per IP and hour; absent = 10. */
  demoIpMaxPerHour?: number;
  /** 1480 Self-service sign-up switch (SELF_SIGNUP_ENABLED); default false (API returns 404). */
  selfSignupEnabled?: boolean;
  /** 1480 Global daily cap on verified self-signup companies (SELF_SIGNUP_DAILY_MAX); default 20. */
  selfSignupDailyMax?: number;
  /** 1480 Separate daily cap on pending self-signup submissions (SELF_SIGNUP_PENDING_MAX); default 200. */
  selfSignupPendingMax?: number;
  /** 1610 Guide 2027 leads: the Brevo list and double opt-in template ids; absent / null = the form answers 404. */
  guideBrevo?: GuideBrevoSettings | null;
  /** 1619 Pack BTP & Marchés publics leads: the Brevo list and DOI template ids; absent / null = pack-btp answers 404. */
  packBtpBrevo?: GuideBrevoSettings | null;
  /** 1610 Guide 2027 leads: tries per IP and hour; absent = 30. */
  guideIpMaxPerHour?: number;
  /** 1610 Guide 2027 leads: tries per network (/24 IPv4, /48 IPv6) and hour; absent = 60. */
  guideNetMaxPerHour?: number;
  /** 1610 Guide 2027 leads: Brevo double opt-in calls a day; absent = 100. */
  guideBrevoDailyMax?: number;
  /** ntfy topic URL for lead alerts; absent = no alert. */
  alertNtfyUrl?: string;
  /** Signs the automatic e-mails' unsubscribe links; absent = /v1/public/mail-unsubscribe answers 503. */
  mailUnsubscribeSecret?: string;
  /** Operator-verified company UUID → Brevo sender. Empty or absent disables Finance e-mail. */
  moneyEmailSenders?: Readonly<Record<string, string>>;
  /** 1459 Key of the n8n site-posts workflow (N8N_SITE_POSTS_KEY); absent = POST /v1/public/site-posts answers 404. */
  siteWriteKey?: string;
  /** 1481 Key of the n8n ops-status monitor (N8N_OPS_STATUS_KEY); absent = GET /v1/public/ops-status answers 404. */
  opsStatusKey?: string;
  /** Public API origin for List-Unsubscribe header on collection e-mails; absent = header omitted. */
  mailPublicUrl?: string;
  /** Parler à Said (VOICE_CHAT); absent = off. */
  voiceChat?: 'off' | 'fake' | 'gemini';
  /** Seconds per conversation; absent = 300. */
  voiceChatSessionSeconds?: number;
  /** Minutes a Casablanca day / month per company; absent = 20 / 60. */
  voiceChatDayMinutes?: number;
  voiceChatMonthMinutes?: number;
  /** Conversations live at once on this server; absent = 20. */
  voiceChatMaxLive?: number;
  /** Mosaid IA text chat (TEXT_CHAT); absent = off. */
  textChat?: 'off' | 'fake' | 'gemini';
  /** Finance agent V1 (FINANCE_AGENT); absent = off. */
  financeAgent?: 'off' | 'test' | 'on';
  /** Installable web app / PWA (PWA_MODE); absent = off. */
  pwaMode?: 'off' | 'on' | 'kill';
  /** W5-5c public inbox upload links server switch (INBOX_PUBLIC); absent = off. */
  inboxPublic?: 'off' | 'on';
  /** Explicit override allowing INBOX_PUBLIC=on without ClamAV (logged at boot); absent = off. */
  inboxPublicAllowUnscanned?: 'off' | 'on';
  /** W5-5c HMAC secret signing per-company upload link tokens (INBOX_LINK_SECRET). */
  inboxLinkSecret?: string;
  /** W5-5c public upload per-IP rate limit per minute (default 10). */
  inboxPublicIpMaxPerMin?: number;
  /** W5-5c ClamAV clamd INSTREAM settings; absent = scanner disabled. */
  clamav?: { host?: string; port?: number; socketPath?: string; timeoutMs?: number };
  /** W5-7 Customer portal: dedicated DB URL for erp_portal (optional; falls back to separate pool on databaseUrl). */
  portalDatabaseUrl?: string;
  /** W5-7 Customer portal: pool size for the portal pool; absent = 5. */
  portalDbPoolMax?: number;
  /** W5-7 Customer portal: allowed browser origins; absent = ['https://portail.mosaid.ma']. */
  portalOrigins?: readonly string[];
  /** W5-7 Customer portal: public base URL for invite and sign-in links; absent = 'https://portail.mosaid.ma'. */
  portalPublicUrl?: string;
  /** W5-7 Customer portal: HMAC pepper for login codes & session tokens; absent = derived from pinPepper. */
  portalPepper?: string;
  /** W5-7 Customer portal: per-IP auth requests per minute; absent = 30. */
  portalIpMax?: number;
  /** W5-7 Customer portal: per-session PDF/file downloads per minute; absent = 15. */
  portalPdfMaxPerMin?: number;
  /** AI model router routes (AI_ROUTES over the defaults); absent = the defaults. */
  aiRoutes?: RouteTable;
  aiEndpoints?: EndpointTable;
  aiProduction?: boolean;
  aiEndpointKey?: (name: string) => string | undefined;
  /** AI model router price table (AI_PRICES over the defaults). */
  aiPrices?: Record<string, Price>;
}

/** MCP settings from the environment (null = off). Pushes the names of bad variables onto `bad`. */
function mcpConfig(
  e: { MCP_PUBLIC_URL: string; MCP_CONSENT_URL: string; MCP_REDIRECT_URIS: string; MCP_CIMD_HOSTS: string; MCP_DEV_LOOPBACK: string; MCP_CALLS_PER_MIN: number; MCP_CALLS_PER_DAY: number; MCP_COMPANY_CALLS_PER_DAY: number; MCP_DRAFTS_PER_MIN: number; MCP_DRAFTS_PER_DAY: number; MCP_COMPANY_DRAFTS_PER_MIN: number; MCP_COMPANY_DRAFTS_PER_DAY: number; MCP_REGISTER_IP_MAX_PER_MIN: number; HOST: string; NODE_ENV?: string | undefined; TRUST_PROXY: string },
  webOrigins: readonly string[],
  bad: string[],
): McpConfig | null {
  const devLoopback = e.MCP_DEV_LOOPBACK === 'true';
  if (devLoopback && (!LOOPBACK_HOSTS.has(e.HOST) || e.NODE_ENV === 'production' || e.TRUST_PROXY === 'true')) bad.push('MCP_DEV_LOOPBACK');
  if (e.MCP_PUBLIC_URL.trim() === '') return null;
  const issuer = parseOrigin(e.MCP_PUBLIC_URL.trim());
  if (!issuer || (issuer.startsWith('http:') && !devLoopback)) {
    bad.push('MCP_PUBLIC_URL');
    return null;
  }
  let consentOk = false;
  try {
    const c = new URL(e.MCP_CONSENT_URL.trim());
    consentOk = c.search === '' && c.hash === '' && webOrigins.includes(c.origin);
  } catch {
    consentOk = false;
  }
  if (!consentOk) bad.push('MCP_CONSENT_URL');
  const redirectUris = e.MCP_REDIRECT_URIS.split(',').map((x) => x.trim()).filter((x) => x !== '');
  const redirectOk = redirectUris.length > 0 && redirectUris.every((r) => {
    try {
      const base = r.endsWith('{id}') ? r.slice(0, -4) : r;
      if (/[{}]/.test(base) || (r.endsWith('{id}') && !base.endsWith('/'))) return false;
      const u = new URL(`${base}x`);
      return u.protocol === 'https:' && u.search === '' && u.hash === '' && u.username === '' && u.password === '';
    } catch {
      return false;
    }
  });
  if (!redirectOk) bad.push('MCP_REDIRECT_URIS');
  const cimdHosts = e.MCP_CIMD_HOSTS.split(',').map((x) => x.trim().toLowerCase()).filter((x) => x !== '');
  if (cimdHosts.some((h) => !/^[a-z0-9.-]+$/.test(h))) bad.push('MCP_CIMD_HOSTS');
  return {
    issuer,
    resource: `${issuer}/mcp`,
    consentUrl: e.MCP_CONSENT_URL.trim(),
    redirectUris,
    cimdHosts,
    devLoopback,
    callsPerMinute: e.MCP_CALLS_PER_MIN,
    callsPerDay: e.MCP_CALLS_PER_DAY,
    companyCallsPerDay: e.MCP_COMPANY_CALLS_PER_DAY,
    draftsPerMinute: e.MCP_DRAFTS_PER_MIN,
    draftsPerDay: e.MCP_DRAFTS_PER_DAY,
    companyDraftsPerMinute: e.MCP_COMPANY_DRAFTS_PER_MIN,
    companyDraftsPerDay: e.MCP_COMPANY_DRAFTS_PER_DAY,
    registerIpMax: e.MCP_REGISTER_IP_MAX_PER_MIN,
  };
}

export function loadConfig(env: Record<string, string | undefined>): Config {
  const res = EnvSchema.safeParse(env);
  if (!res.success) {
    const names = [...new Set(res.error.issues.map((i) => String(i.path[0] ?? '?')))].sort();
    throw new Error(`config_invalid: ${names.join(', ')}`);
  }
  const e = res.data;
  const webOrigins = e.WEB_ORIGINS.split(',').map((x) => x.trim()).filter((x) => x !== '');
  const bad: string[] = [];
  if (webOrigins.some((o) => parseOrigin(o) === null)) bad.push('WEB_ORIGINS');
  const cookieSecure = e.COOKIE_SECURE === 'true';
  if (
    !cookieSecure &&
    (!LOOPBACK_HOSTS.has(e.HOST) ||
      e.NODE_ENV === 'production' ||
      e.TRUST_PROXY === 'true' ||
      (!bad.includes('WEB_ORIGINS') && !webOrigins.every(isHttpLoopback)))
  ) {
    bad.push('COOKIE_SECURE');
  }
  let filesMasterKey: MasterKey | null = null;
  try {
    filesMasterKey = parseMasterKey(e.FILES_MASTER_KEY, e.FILES_MASTER_KEY_ID);
  } catch (err) {
    bad.push(String((err as Error).message).replace('config_invalid: ', ''));
  }
  // Verdict D1 F3a: a production server (NODE_ENV=production or Secure cookies) never runs without
  // the Drive key; dev / tests on loopback keep "starts, Drive answers 500".
  if (!filesMasterKey && !bad.includes('FILES_MASTER_KEY') && (e.NODE_ENV === 'production' || cookieSecure)) bad.push('FILES_MASTER_KEY');
  const mcp = mcpConfig(e, webOrigins, bad);
  const recovery: RecoveryProviders = { sms: null, email: null };
  for (const [k, prefix] of [['sms', 'RECOVERY_SMS'], ['email', 'RECOVERY_EMAIL']] as const) {
    try {
      const vars = Object.fromEntries(
        Object.entries(e)
          .filter(([n]) => n.startsWith(`${prefix}_`) || (prefix === 'RECOVERY_EMAIL' && n === 'MAIL_TEMPLATE_IDS'))
          .map(([n, v]) => [n, typeof v === 'string' ? v : undefined]),
      );
      recovery[k] = providerFromEnv(prefix, vars, !cookieSecure);
    } catch (err) {
      bad.push((err as Error).message);
    }
  }
  let guideBrevo: GuideBrevoSettings | null = null;
  try {
    guideBrevo = guideSettingsFromEnv({ BREVO_GUIDE_LIST_ID: e.BREVO_GUIDE_LIST_ID, BREVO_GUIDE_DOI_TEMPLATE_ID: e.BREVO_GUIDE_DOI_TEMPLATE_ID });
  } catch (err) {
    bad.push((err as Error).message);
  }
  let packBtpBrevo: GuideBrevoSettings | null = null;
  try {
    packBtpBrevo = packBtpSettingsFromEnv({ BREVO_PACK_BTP_LIST_ID: e.BREVO_PACK_BTP_LIST_ID, BREVO_PACK_BTP_DOI_TEMPLATE_ID: e.BREVO_PACK_BTP_DOI_TEMPLATE_ID });
  } catch (err) {
    bad.push((err as Error).message);
  }
  // E-mail alone, both, or neither (SMS alone is refused: the e-mail routes would have no sender).
  const half = smsNeedsEmail(recovery);
  if (half && !bad.includes(half)) bad.push(half);
  // 1380: the activation outbox sender's private key (a public key or a bad text is refused by name, never by value)
  let activationSender: Config['activationSender'] = null;
  const sealText = (e.ACTIVATION_OUTBOX_PRIVATE_KEY ?? '').trim();
  const replyTo = (e.ACTIVATION_REPLY_TO ?? '').trim();
  if (replyTo !== '' && !/^[^\s@<>"',;]+@[^\s@<>"',;]+\.[^\s@<>"',;]+$/.test(replyTo)) bad.push('ACTIVATION_REPLY_TO');
  if (sealText !== '') {
    const key = parseSealPrivateKey(sealText);
    if (!key) bad.push('ACTIVATION_OUTBOX_PRIVATE_KEY');
    else activationSender = { key, ...(replyTo !== '' ? { replyTo } : {}) };
  }
  const publicSiteOrigins = e.PUBLIC_SITE_ORIGINS.split(',').map((x) => x.trim()).filter((x) => x !== '');
  // https only in production (the 303 of a no-JS post goes there); http on loopback for a local test.
  if (publicSiteOrigins.some((o) => parseOrigin(o) === null || (o.startsWith('http:') && (e.NODE_ENV === 'production' || cookieSecure)))) bad.push('PUBLIC_SITE_ORIGINS');
  if (e.INBOX_READER === 'fake' && (e.NODE_ENV === 'production' || cookieSecure)) bad.push('INBOX_READER');
  // A paid reader without a key could never read: refused at start (the variable is named, never the key).
  if (e.INBOX_READER === 'claude' && !e.ANTHROPIC_API_KEY?.trim()) bad.push('INBOX_READER');
  // 'gemini' needs both keys: Gemini reads, Opus is the backup.
  if (e.INBOX_READER === 'gemini' && (!e.GEMINI_API_KEY?.trim() || !e.ANTHROPIC_API_KEY?.trim())) bad.push('INBOX_READER');
  // Same rules for Capture reader (1579): default off; fake refused in production; gemini needs GEMINI_API_KEY.
  if (e.CAPTURE_READER === 'fake' && (e.NODE_ENV === 'production' || cookieSecure)) bad.push('CAPTURE_READER');
  if (e.CAPTURE_READER === 'gemini' && !e.GEMINI_API_KEY?.trim()) {
    bad.push('CAPTURE_READER');
    if (!bad.includes('GEMINI_API_KEY')) bad.push('GEMINI_API_KEY');
  }
  // Same rules for Parler à Said: the fake never on a production server; the paid one needs its key.
  if (e.VOICE_CHAT === 'fake' && (e.NODE_ENV === 'production' || cookieSecure)) bad.push('VOICE_CHAT');
  if (e.VOICE_CHAT === 'gemini' && !e.GEMINI_API_KEY?.trim()) bad.push('VOICE_CHAT', 'GEMINI_API_KEY');
  // Same rules for Mosaid IA text chat (0850): fake never in production; gemini needs GEMINI_API_KEY.
  if (e.TEXT_CHAT === 'fake' && (e.NODE_ENV === 'production' || cookieSecure)) bad.push('TEXT_CHAT');
  if (e.TEXT_CHAT === 'gemini' && !e.GEMINI_API_KEY?.trim()) {
    bad.push('TEXT_CHAT');
    if (!bad.includes('GEMINI_API_KEY')) bad.push('GEMINI_API_KEY');
  }
  const mailUnsubscribeSecret = e.MAIL_UNSUBSCRIBE_SECRET?.trim() ? e.MAIL_UNSUBSCRIBE_SECRET.trim() : undefined;
  let moneyEmailSenders: Record<string, string> | undefined;
  if (e.MONEY_EMAIL_SENDERS?.trim()) {
    try {
      moneyEmailSenders = z.record(z.uuid(), z.email()).parse(JSON.parse(e.MONEY_EMAIL_SENDERS));
    } catch {
      bad.push('MONEY_EMAIL_SENDERS');
    }
  }
  if (mailUnsubscribeSecret !== undefined && mailUnsubscribeSecret.length < MIN_SECRET_LENGTH) bad.push('MAIL_UNSUBSCRIBE_SECRET');
  const siteWriteKey = e.N8N_SITE_POSTS_KEY?.trim() ? e.N8N_SITE_POSTS_KEY.trim() : undefined;
  if (siteWriteKey !== undefined && siteWriteKey.length < MIN_SECRET_LENGTH) bad.push('N8N_SITE_POSTS_KEY');
  const opsStatusKey = e.N8N_OPS_STATUS_KEY?.trim() ? e.N8N_OPS_STATUS_KEY.trim() : undefined;
  if (opsStatusKey !== undefined && (opsStatusKey.length < MIN_SECRET_LENGTH || opsStatusKey === siteWriteKey)) bad.push('N8N_OPS_STATUS_KEY');
  const inboxLinkSecret = e.INBOX_LINK_SECRET?.trim() ? e.INBOX_LINK_SECRET.trim() : undefined;
  if (inboxLinkSecret !== undefined && inboxLinkSecret.length < MIN_INBOX_LINK_SECRET_LENGTH) bad.push('INBOX_LINK_SECRET');
  if (e.INBOX_PUBLIC === 'on' && !inboxLinkSecret) bad.push('INBOX_LINK_SECRET');
  const clamavHost = e.CLAMAV_HOST?.trim() || undefined;
  const clamavSocket = e.CLAMAV_SOCKET?.trim() || undefined;
  const clamav = clamavHost || clamavSocket
    ? { ...(clamavHost ? { host: clamavHost, port: e.CLAMAV_PORT } : {}), ...(clamavSocket ? { socketPath: clamavSocket } : {}), timeoutMs: e.CLAMAV_TIMEOUT_MS }
    : undefined;
  if (e.INBOX_PUBLIC === 'on' && !clamav && e.INBOX_PUBLIC_ALLOW_UNSCANNED !== 'on') bad.push('CLAMAV_HOST');
  const whatsappVerifyToken = e.WHATSAPP_VERIFY_TOKEN?.trim() || undefined;
  const whatsappAppSecret = e.WHATSAPP_APP_SECRET?.trim() || undefined;
  const whatsappAccessToken = e.WHATSAPP_ACCESS_TOKEN?.trim() || undefined;
  const whatsappPhoneNumberId = e.WHATSAPP_PHONE_NUMBER_ID?.trim() || undefined;
  if (whatsappPhoneNumberId !== undefined && !/^[0-9]{1,32}$/.test(whatsappPhoneNumberId)) {
    bad.push('WHATSAPP_PHONE_NUMBER_ID');
  }
  const whatsappDisplayNumberRaw = e.WHATSAPP_DISPLAY_NUMBER?.trim().replace(/\s+/g, ' ') || undefined;
  let whatsappDisplayNumber: string | undefined;
  if (whatsappDisplayNumberRaw !== undefined) {
    const normalizedDisplay = whatsappDisplayNumberRaw.replace(/[\s\-().]/g, '');
    if (
      whatsappDisplayNumberRaw.length > 32 ||
      !/^[+0-9 ()-]+$/.test(whatsappDisplayNumberRaw) ||
      !/^\+[1-9][0-9]{7,14}$/.test(normalizedDisplay)
    ) {
      bad.push('WHATSAPP_DISPLAY_NUMBER');
    } else {
      whatsappDisplayNumber = whatsappDisplayNumberRaw;
    }
  }
  if (e.WHATSAPP_WEBHOOK === 'on') {
    if (!whatsappVerifyToken) bad.push('WHATSAPP_VERIFY_TOKEN');
    if (!whatsappAppSecret) bad.push('WHATSAPP_APP_SECRET');
    if (!whatsappAccessToken) bad.push('WHATSAPP_ACCESS_TOKEN');
    if (!whatsappPhoneNumberId && !bad.includes('WHATSAPP_PHONE_NUMBER_ID')) bad.push('WHATSAPP_PHONE_NUMBER_ID');
    if (!clamav && e.INBOX_PUBLIC_ALLOW_UNSCANNED !== 'on' && !bad.includes('CLAMAV_HOST')) bad.push('CLAMAV_HOST');
  }
  const googleClientId = e.GOOGLE_CLIENT_ID?.trim() || '';
  const googleClientSecret = e.GOOGLE_CLIENT_SECRET?.trim() || '';
  if (e.GOOGLE_CONTACTS === 'fake' && e.NODE_ENV === 'production') bad.push('GOOGLE_CONTACTS');
  if (e.GOOGLE_CONTACTS !== 'off' && webOrigins.length === 0) bad.push('WEB_ORIGINS');
  if (e.GOOGLE_CONTACTS === 'on') {
    if (!/^[a-z0-9-]+\.apps\.googleusercontent\.com$/.test(googleClientId)) bad.push('GOOGLE_CLIENT_ID');
    if (googleClientSecret.length < 10) bad.push('GOOGLE_CLIENT_SECRET');
  }
  const portalOrigins = e.PORTAL_ORIGINS.split(',').map((x) => x.trim()).filter((x) => x !== '');
  if (portalOrigins.some((o) => parseOrigin(o) === null || (o.startsWith('http:') && (e.NODE_ENV === 'production' || cookieSecure)))) {
    bad.push('PORTAL_ORIGINS');
  }
  const portalPublicUrl = parseOrigin(e.PORTAL_PUBLIC_URL.trim());
  if (!portalPublicUrl || (portalPublicUrl.startsWith('http:') && (e.NODE_ENV === 'production' || cookieSecure))) {
    bad.push('PORTAL_PUBLIC_URL');
  }
  const portalPepper = e.PORTAL_PEPPER?.trim() ? e.PORTAL_PEPPER.trim() : undefined;
  if (portalPepper !== undefined && portalPepper.length < 32) bad.push('PORTAL_PEPPER');
  // Production must never share the erp_api pool for portal routes: require dedicated erp_portal URL.
  if (e.NODE_ENV === 'production' && !e.PORTAL_DATABASE_URL?.trim()) bad.push('PORTAL_DATABASE_URL');
  const mailPublicUrlRaw = e.MAIL_PUBLIC_URL?.trim() ? e.MAIL_PUBLIC_URL.trim().replace(/\/+$/, '') : undefined;
  const mailPublicUrl = mailPublicUrlRaw !== undefined ? (parseOrigin(mailPublicUrlRaw) ?? undefined) : undefined;
  if (mailPublicUrlRaw !== undefined && (!mailPublicUrl || (mailPublicUrl.startsWith('http:') && (e.NODE_ENV === 'production' || cookieSecure)))) {
    bad.push('MAIL_PUBLIC_URL');
  }
  let aiRoutes: RouteTable | undefined;
  let aiPrices: Record<string, Price> | undefined;
  const production = e.NODE_ENV === 'production';
  let aiEndpoints: EndpointTable = new Map();
  try {
    aiEndpoints = loadEndpoints(e.AI_ENDPOINTS, { production });
  } catch {
    bad.push('AI_ENDPOINTS');
  }
  try {
    aiPrices = loadPrices(e.AI_PRICES);
  } catch {
    bad.push('AI_PRICES');
  }
  try {
    aiRoutes = loadRoutes(e.AI_ROUTES, { production, endpoints: aiEndpoints, ...(aiPrices ? { prices: aiPrices } : {}) });
  } catch {
    bad.push('AI_ROUTES');
  }
  if (bad.length > 0) throw new Error(`config_invalid: ${bad.join(', ')}`);
  return {
    databaseUrl: e.DATABASE_URL,
    ...(env.PROCUREMENT_INTERNAL_URL && env.PROCUREMENT_INTERNAL_KEY ? { procurement: { url: new URL(env.PROCUREMENT_INTERNAL_URL).href, key: env.PROCUREMENT_INTERNAL_KEY } } : {}),
    host: e.HOST,
    port: e.PORT,
    dbPoolMax: e.DB_POOL_MAX,
    logLevel: e.LOG_LEVEL,
    trustProxy: e.TRUST_PROXY === 'true',
    pinPepper: e.PIN_PEPPER,
    authIpMax: e.AUTH_IP_MAX_PER_MIN,
    authDeviceMax: e.AUTH_DEVICE_MAX_PER_MIN,
    enrolIpMax: e.ENROL_IP_MAX_PER_MIN,
    passwordIpMax: e.PASSWORD_IP_MAX_PER_MIN,
    resetIpMaxPerHour: e.RESET_IP_MAX_PER_HOUR,
    opIpMax: e.OP_IP_MAX_PER_MIN,
    filesIpMax: e.FILES_IP_MAX_PER_MIN,
    healthIpMax: e.HEALTH_IP_MAX_PER_MIN,
    issueRegisterHealthDir: e.ISSUE_REGISTER_HEALTH_DIR,
    filesDir: e.FILES_DIR,
    filesMasterKey,
    elevenLabsApiKey: e.ELEVENLABS_API_KEY ? e.ELEVENLABS_API_KEY : null,
    webOrigins,
    cookieSecure,
    mcp,
    recovery,
    activationSender,
    anthropicApiKey: e.ANTHROPIC_API_KEY?.trim() ? e.ANTHROPIC_API_KEY.trim() : null,
    geminiApiKey: e.GEMINI_API_KEY?.trim() ? e.GEMINI_API_KEY.trim() : null,
    inboxReader: e.INBOX_READER,
    captureReader: e.CAPTURE_READER,
    whatsappWebhook: e.WHATSAPP_WEBHOOK,
    ...(whatsappVerifyToken !== undefined ? { whatsappVerifyToken } : {}),
    ...(whatsappAppSecret !== undefined ? { whatsappAppSecret } : {}),
    ...(whatsappAccessToken !== undefined ? { whatsappAccessToken } : {}),
    ...(whatsappPhoneNumberId !== undefined ? { whatsappPhoneNumberId } : {}),
    ...(whatsappDisplayNumber !== undefined ? { whatsappDisplayNumber } : {}),
    whatsappSalesBot: e.WHATSAPP_SALES_BOT,
    whatsappSalesBotMaxPerDay: e.WHATSAPP_SALES_BOT_MAX_PER_DAY,
    whatsappIpMaxPerMin: e.WHATSAPP_IP_MAX_PER_MIN,
    googleContacts: e.GOOGLE_CONTACTS === 'on' ? { clientId: googleClientId, clientSecret: googleClientSecret } : e.GOOGLE_CONTACTS === 'fake' ? 'fake' : null,
    inboxPollMs: e.INBOX_POLL_MS,
    publicSiteOrigins,
    demoIpMaxPerHour: e.DEMO_IP_MAX_PER_HOUR,
    selfSignupEnabled: e.SELF_SIGNUP_ENABLED === 'true',
    selfSignupDailyMax: e.SELF_SIGNUP_DAILY_MAX,
    selfSignupPendingMax: e.SELF_SIGNUP_PENDING_MAX,
    guideBrevo,
    packBtpBrevo,
    guideIpMaxPerHour: e.GUIDE_IP_MAX_PER_HOUR,
    guideNetMaxPerHour: e.GUIDE_NET_MAX_PER_HOUR,
    guideBrevoDailyMax: e.GUIDE_BREVO_DAILY_MAX,
    ...(e.ALERT_NTFY_URL?.trim() ? { alertNtfyUrl: e.ALERT_NTFY_URL.trim() } : {}),
    voiceChat: e.VOICE_CHAT,
    voiceChatSessionSeconds: e.VOICE_CHAT_SESSION_SECONDS,
    voiceChatDayMinutes: e.VOICE_CHAT_DAY_MINUTES,
    voiceChatMonthMinutes: e.VOICE_CHAT_MONTH_MINUTES,
    voiceChatMaxLive: e.VOICE_CHAT_MAX_LIVE,
    textChat: e.TEXT_CHAT,
    financeAgent: e.FINANCE_AGENT,
    pwaMode: e.PWA_MODE,
    inboxPublic: e.INBOX_PUBLIC,
    inboxPublicAllowUnscanned: e.INBOX_PUBLIC_ALLOW_UNSCANNED,
    inboxPublicIpMaxPerMin: e.INBOX_PUBLIC_IP_MAX_PER_MIN,
    ...(inboxLinkSecret !== undefined ? { inboxLinkSecret } : {}),
    ...(clamav !== undefined ? { clamav } : {}),
    ...(e.PORTAL_DATABASE_URL?.trim() ? { portalDatabaseUrl: e.PORTAL_DATABASE_URL.trim() } : {}),
    portalDbPoolMax: e.PORTAL_DB_POOL_MAX,
    portalOrigins,
    portalPublicUrl: portalPublicUrl ?? 'https://portail.mosaid.ma',
    ...(portalPepper !== undefined ? { portalPepper } : {}),
    portalIpMax: e.PORTAL_IP_MAX_PER_MIN,
    portalPdfMaxPerMin: e.PORTAL_PDF_MAX_PER_MIN,
    aiEndpoints,
    aiProduction: production,
    ...(aiEndpoints.size ? {
      aiEndpointKey: (name: string) => ENDPOINT_KEY_ENV_RE.test(name) && Object.hasOwn(env, name) ? env[name] : undefined,
    } : {}),
    ...(aiRoutes !== undefined ? { aiRoutes } : {}),
    ...(aiPrices !== undefined ? { aiPrices } : {}),
    ...(mailUnsubscribeSecret !== undefined ? { mailUnsubscribeSecret } : {}),
    ...(moneyEmailSenders ? { moneyEmailSenders } : {}),
    ...(siteWriteKey !== undefined ? { siteWriteKey } : {}),
    ...(opsStatusKey !== undefined ? { opsStatusKey } : {}),
    ...(mailPublicUrl !== undefined ? { mailPublicUrl } : {}),
  };
}
