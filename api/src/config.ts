// Server configuration, read from the environment once at start and validated.
// An error names the variable, never its value (values may be passwords or keys).
import { z } from '@erp/contract';
import { parseMasterKey, type MasterKey } from './files/crypto.js';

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
  // Other routes, per IP address and minute: operations, file uploads, health check.
  OP_IP_MAX_PER_MIN: z.coerce.number().int().min(1).default(600),
  FILES_IP_MAX_PER_MIN: z.coerce.number().int().min(1).default(120),
  HEALTH_IP_MAX_PER_MIN: z.coerce.number().int().min(1).default(60),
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

export interface Config {
  databaseUrl: string;
  host: string;
  port: number;
  dbPoolMax: number;
  logLevel: (typeof LOG_LEVELS)[number];
  trustProxy: boolean;
  pinPepper: string;
  authIpMax: number;
  authDeviceMax: number;
  enrolIpMax: number;
  opIpMax: number;
  filesIpMax: number;
  healthIpMax: number;
  filesDir: string;
  /** Drive master key (FILES_MASTER_KEY); null or absent = Drive off. */
  filesMasterKey?: MasterKey | null;
  /** ElevenLabs key (ELEVENLABS_API_KEY); null or absent = no new name clips. Never logged. */
  elevenLabsApiKey?: string | null;
  /** Exact origins allowed for cookie-authenticated (browser) requests. */
  webOrigins: readonly string[];
  /** true: __Host- cookie names + Secure. false: dev on loopback only. */
  cookieSecure: boolean;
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
  if (bad.length > 0) throw new Error(`config_invalid: ${bad.join(', ')}`);
  return {
    databaseUrl: e.DATABASE_URL,
    host: e.HOST,
    port: e.PORT,
    dbPoolMax: e.DB_POOL_MAX,
    logLevel: e.LOG_LEVEL,
    trustProxy: e.TRUST_PROXY === 'true',
    pinPepper: e.PIN_PEPPER,
    authIpMax: e.AUTH_IP_MAX_PER_MIN,
    authDeviceMax: e.AUTH_DEVICE_MAX_PER_MIN,
    enrolIpMax: e.ENROL_IP_MAX_PER_MIN,
    opIpMax: e.OP_IP_MAX_PER_MIN,
    filesIpMax: e.FILES_IP_MAX_PER_MIN,
    healthIpMax: e.HEALTH_IP_MAX_PER_MIN,
    filesDir: e.FILES_DIR,
    filesMasterKey,
    elevenLabsApiKey: e.ELEVENLABS_API_KEY ? e.ELEVENLABS_API_KEY : null,
    webOrigins,
    cookieSecure,
  };
}
