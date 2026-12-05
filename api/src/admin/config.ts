// Admin program configuration (plan D2/D3), read from the environment once at start and validated.
// It refuses to start without its own secrets, and refuses a database URL that logs in as the
// migration login (erp_migrator, BYPASSRLS) or the customer API's (erp_api): its login is erp_admin,
// member of app_staff only (deploy/admin-login.sql). An error names variables, never values.
import { BlockList, isIP } from 'node:net';
import { z } from '@erp/contract';
import { providerFromEnv, type ProviderConfig } from '../auth/recovery-http.js';

const LOG_LEVELS = ['fatal', 'error', 'warn', 'info', 'debug', 'trace', 'silent'] as const;
const LOOPBACK_HOSTS = new Set(['127.0.0.1', '::1', 'localhost']);
/** Logins the admin program must never use (plan D3). */
export const REFUSED_DB_USERS = ['erp_migrator', 'erp_api', 'postgres'] as const;

const EnvSchema = z.object({
  DATABASE_ADMIN_API_URL: z.string().min(1),
  // Loopback by default (QA STOP 1 F2): compose sets the internal address explicitly. Port 8081 is
  // never published; only Caddy's admin site reaches it.
  HOST: z.string().min(1).default('127.0.0.1'),
  PORT: z.coerce.number().int().min(0).max(65535).default(8081),
  DB_POOL_MAX: z.coerce.number().int().min(1).max(20).default(4),
  LOG_LEVEL: z.enum(LOG_LEVELS).default('info'),
  // The proxy (Caddy) addresses whose X-Forwarded-For is believed, comma-separated address / CIDR
  // (e.g. 172.18.0.0/16). Empty (default) = X-Forwarded-For is ignored: req.ip is the socket address.
  // The client IP feeds the rate limits, the allow-list and the IP written to sessions / journal.
  ADMIN_TRUSTED_PROXY: z.string().default(''),
  // Mixed into every staff password hash; never in the database, a log or git.
  STAFF_PEPPER: z.string().min(32),
  // Slice A8 (create a company, access sheets): the customer API's PIN_PEPPER, the SAME value, or a sheet
  // made here would not log in. Optional: without it the onboarding routes answer 404 and the screens hide
  // their buttons. Never in the database, a log or git.
  PIN_PEPPER: z.string().optional(),
  // The customer app's address printed on an access sheet (as the create-company CLI).
  WEB_APP_URL: z.string().default('https://app.mosaid.ma'),
  // The dashboard's exact origin, e.g. https://admin.mosaid.ma. Its host is the only Host accepted.
  ADMIN_ORIGIN: z.string().min(1),
  // Optional IP allow-list (comma-separated CIDR or addresses). Empty = off.
  ADMIN_ALLOW_IPS: z.string().default(''),
  // Login / password tries per IP and minute, and login tries per e-mail and minute (whatever the
  // IP); other routes per IP and minute. The database lock-out (5 wrong -> 15 min) comes on top.
  ADMIN_LOGIN_IP_MAX_PER_MIN: z.coerce.number().int().min(1).max(1000).default(10),
  ADMIN_LOGIN_EMAIL_MAX_PER_MIN: z.coerce.number().int().min(1).max(1000).default(5),
  ADMIN_IP_MAX_PER_MIN: z.coerce.number().int().min(1).max(100_000).default(300),
  // Phone alert for a new company (ntfy topic URL, as the ops alerts). Empty = no alert. Never logged.
  ALERT_NTFY_URL: z.string().optional(),
  // 1380 (activation link by e-mail): the Brevo settings are the customer API's own RECOVERY_EMAIL_* (same names, same
  // values; secret change on the server, Ali's yes). URL empty = no mail: the link mode is off, the access sheet stays.
  RECOVERY_EMAIL_URL: z.string().optional(),
  RECOVERY_EMAIL_KEY: z.string().optional(),
  RECOVERY_EMAIL_AUTH: z.string().optional(),
  RECOVERY_EMAIL_BODY: z.string().optional(),
  RECOVERY_EMAIL_FORMAT: z.string().optional(),
  RECOVERY_EMAIL_FROM: z.string().optional(),
  // Where a reply goes (the support address); empty = the sender.
  ACTIVATION_REPLY_TO: z.string().optional(),
  // 'off' stops the reminder job (48 h and 24 h before expiry, the expired mail); anything else = on when mail is set.
  ACTIVATION_JOB: z.string().optional(),
  NODE_ENV: z.string().optional(),
  // Read only to refuse it: the admin program must not run with the migration login's URL.
  DATABASE_ADMIN_URL: z.string().optional(),
  DATABASE_URL: z.string().optional(),
});

/** 1380: the e-mail provider of the activation mails and the Brevo template id per mail and language. */
export interface ActivationMailConfig {
  /** The API's own e-mail provider settings (RECOVERY_EMAIL_*, and MAIL_TEMPLATE_IDS in `provider.templates`). */
  provider: ProviderConfig;
  replyTo?: string;
}

export interface AdminConfig {
  databaseUrl: string;
  host: string;
  port: number;
  dbPoolMax: number;
  logLevel: (typeof LOG_LEVELS)[number];
  /** Fastify trustProxy: false, or the proxy addresses / CIDRs whose X-Forwarded-For is believed. */
  trustProxy: boolean | string[];
  staffPepper: string;
  /** PIN_PEPPER (slice A8); null = no onboarding (routes 404, buttons hidden). */
  pinPepper: string | null;
  /** The customer app's address on an access sheet. */
  appUrl: string;
  /** ntfy topic URL for new-company alerts; absent = none. */
  alertNtfyUrl?: string;
  /** e.g. 'https://admin.mosaid.ma' */
  adminOrigin: string;
  /** Host header value accepted (host[:port] of adminOrigin). */
  adminDomain: string;
  /** null = no allow-list. */
  allowIps: BlockList | null;
  loginIpMax: number;
  /** Login tries per (normalised, hashed) e-mail and minute. */
  loginEmailMax: number;
  ipMax: number;
  /** 1380: null = no e-mail provider (the link mode is off; the access sheet stays). */
  activationMail: ActivationMailConfig | null;
  /** The reminder job runs (mail is set and ACTIVATION_JOB is not 'off'). */
  activationJob: boolean;
}

/** 'https://admin.example.ma' -> itself; http only on loopback outside production; anything else null. */
function parseAdminOrigin(s: string, production: boolean): URL | null {
  let u: URL;
  try {
    u = new URL(s);
  } catch {
    return null;
  }
  if (u.origin !== s) return null;
  if (u.protocol === 'https:') return u;
  if (u.protocol === 'http:' && !production && LOOPBACK_HOSTS.has(u.hostname.replace(/^\[|\]$/g, ''))) return u;
  return null;
}

/** 'a.b.c.d', 'a.b.c.d/n', IPv6 the same; null when any entry is bad. */
export function parseAllowList(s: string): BlockList | null | 'bad' {
  const items = s.split(',').map((x) => x.trim()).filter((x) => x !== '');
  if (items.length === 0) return null;
  const list = new BlockList();
  for (const it of items) {
    const [addr, bits, extra] = it.split('/');
    const kind = isIP(addr ?? '');
    if (extra !== undefined || kind === 0) return 'bad';
    const type = kind === 4 ? 'ipv4' : 'ipv6';
    if (bits === undefined) {
      list.addAddress(addr as string, type);
      continue;
    }
    if (!/^\d{1,3}$/.test(bits) || Number(bits) > (kind === 4 ? 32 : 128)) return 'bad';
    list.addSubnet(addr as string, Number(bits), type);
  }
  return list;
}

/** The login name inside a postgres URL, or null when the URL does not parse. */
function dbUser(url: string): string | null {
  try {
    return decodeURIComponent(new URL(url).username);
  } catch {
    return null;
  }
}

export function loadAdminConfig(env: Record<string, string | undefined>): AdminConfig {
  const res = EnvSchema.safeParse(env);
  if (!res.success) {
    const names = [...new Set(res.error.issues.map((i) => String(i.path[0] ?? '?')))].sort();
    throw new Error(`config_invalid: ${names.join(', ')}`);
  }
  const e = res.data;
  const bad: string[] = [];
  const user = dbUser(e.DATABASE_ADMIN_API_URL);
  if (
    user === null ||
    user === '' ||
    (REFUSED_DB_USERS as readonly string[]).includes(user) ||
    e.DATABASE_ADMIN_API_URL === e.DATABASE_ADMIN_URL ||
    e.DATABASE_ADMIN_API_URL === e.DATABASE_URL
  ) {
    bad.push('DATABASE_ADMIN_API_URL');
  }
  const origin = parseAdminOrigin(e.ADMIN_ORIGIN.trim(), e.NODE_ENV === 'production');
  if (!origin) bad.push('ADMIN_ORIGIN');
  const allow = parseAllowList(e.ADMIN_ALLOW_IPS);
  if (allow === 'bad') bad.push('ADMIN_ALLOW_IPS');
  const pin = e.PIN_PEPPER === undefined || e.PIN_PEPPER === '' ? null : e.PIN_PEPPER;
  if (pin !== null && (pin.length < 32 || pin === e.STAFF_PEPPER)) bad.push('PIN_PEPPER');
  let appUrl: URL | null = null;
  try {
    appUrl = new URL(e.WEB_APP_URL.trim());
  } catch {
    appUrl = null;
  }
  if (!appUrl || (appUrl.protocol !== 'https:' && appUrl.protocol !== 'http:')) bad.push('WEB_APP_URL');
  const proxies = e.ADMIN_TRUSTED_PROXY.split(',').map((x) => x.trim()).filter((x) => x !== '');
  if (proxies.length > 0 && parseAllowList(proxies.join(',')) === 'bad') bad.push('ADMIN_TRUSTED_PROXY');
  // 1380: the Brevo settings, validated by the customer API's own rules (a bad one names its variable)
  let provider: ProviderConfig | null = null;
  try {
    provider = providerFromEnv('RECOVERY_EMAIL', env, e.NODE_ENV !== 'production');
  } catch (err) {
    bad.push(err instanceof Error && /^(RECOVERY_EMAIL_[A-Z]+|MAIL_TEMPLATE_IDS)$/.test(err.message) ? err.message : 'RECOVERY_EMAIL_URL');
  }
  const replyTo = (e.ACTIVATION_REPLY_TO ?? '').trim();
  if (replyTo !== '' && !/^[^\s@<>"',;]+@[^\s@<>"',;]+\.[^\s@<>"',;]+$/.test(replyTo)) bad.push('ACTIVATION_REPLY_TO');
  if (bad.length > 0 || !origin || allow === 'bad') throw new Error(`config_invalid: ${bad.join(', ')}`);
  const activationMail: ActivationMailConfig | null = provider
    ? { provider, ...(replyTo !== '' ? { replyTo } : {}) }
    : null;
  return {
    databaseUrl: e.DATABASE_ADMIN_API_URL,
    host: e.HOST,
    port: e.PORT,
    dbPoolMax: e.DB_POOL_MAX,
    logLevel: e.LOG_LEVEL,
    trustProxy: proxies.length > 0 ? proxies : false,
    staffPepper: e.STAFF_PEPPER,
    pinPepper: pin,
    appUrl: appUrl ? appUrl.origin : '',
    ...(e.ALERT_NTFY_URL?.trim() ? { alertNtfyUrl: e.ALERT_NTFY_URL.trim() } : {}),
    adminOrigin: origin.origin,
    adminDomain: origin.host,
    allowIps: allow,
    loginIpMax: e.ADMIN_LOGIN_IP_MAX_PER_MIN,
    loginEmailMax: e.ADMIN_LOGIN_EMAIL_MAX_PER_MIN,
    ipMax: e.ADMIN_IP_MAX_PER_MIN,
    activationMail,
    activationJob: activationMail !== null && (e.ACTIVATION_JOB ?? '').trim().toLowerCase() !== 'off',
  };
}
