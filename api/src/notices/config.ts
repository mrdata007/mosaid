// The notice importer's fixed rules (plan 2026-11-18-plan-new-apps.md §6.10, "Rules of the importer").
// One host, hard-coded. The pace numbers are CEILINGS: the environment may make the importer slower or
// smaller (MI0 may lower them), never faster or bigger (that needs Ali).

/** The only host the importer ever talks to. https only; a redirect elsewhere is never followed. */
export const PORTAL_HOST = 'www.marchespublics.gov.ma';
export const PORTAL_ORIGIN = `https://${PORTAL_HOST}`;

/** The official page of one notice, built from its stable key (same text as the database builds). */
export function noticeDetailPath(org: string, ref: string): string {
  return `/index.php?page=entreprise.EntrepriseDetailsConsultation&refConsultation=${ref}&orgAcronyme=${org}`;
}

/** The page listing every lot of a notice (the portal's own spelling: orgAccronyme, two c). */
export function noticeLotsPath(org: string, ref: string): string {
  return `/index.php?page=commun.PopUpDetailLots&orgAccronyme=${org}&refConsultation=${ref}&lang=fr`;
}

/**
 * The list of current notices. [MI0] The real path and its paging parameter are to be confirmed by the
 * MI0 probe; `{page}` is replaced by 1, 2, ... Overridable with NOTICE_LIST_PATH (same host only).
 */
export const DEFAULT_LIST_PATH = '/index.php?page=entreprise.EntrepriseAdvancedSearch&AllCons&PagerTop={page}';

export interface ImportLimits {
  /** At least this long between two requests (one request at a time). */
  minIntervalMs: number;
  /** At most this many requests a night (robots.txt included). */
  maxRequests: number;
  /** Runs only between these Casablanca hours: start <= hour < end. */
  windowStartHour: number;
  windowEndHour: number;
  /** List pages read at most per night. */
  maxListPages: number;
  /** More unreadable notices than this share of the notices read = "the portal changed". */
  unreadableRatio: number;
  /** Raw pages kept this many days on the server disk (parser repair), then removed. */
  rawKeepDays: number;
  /** Largest page accepted, in bytes. */
  maxPageBytes: number;
  /** A request that takes longer is dropped. */
  requestTimeoutMs: number;
}

/** The plan's numbers (Ali, 2026-11-18; window moved to the morning 2026-11-23). Never exceeded. */
export const CEILINGS: Readonly<ImportLimits> = Object.freeze({
  minIntervalMs: 10_000,
  maxRequests: 300,
  // The portal is open 07:30-24:00 only (portal notice, Ali 2026-11-23): mornings, 08:00-12:00 Casablanca.
  windowStartHour: 8,
  windowEndHour: 12,
  maxListPages: 20,
  unreadableRatio: 0.2,
  rawKeepDays: 30,
  maxPageBytes: 2_000_000,
  requestTimeoutMs: 30_000,
});

/**
 * The one-off full sweep (Ali, 2026-11-20: "import all", into a local test copy only): every open notice,
 * any hour, beyond the nightly ceilings. The pace never changes (10 s, one page at a time) and the first
 * refusal still halts. Only with full_sweep in the permission record and a local database (sweep command).
 */
export const SWEEP_LIMITS: Readonly<ImportLimits> = Object.freeze({
  ...CEILINGS,
  maxRequests: 12_000,
  maxListPages: 200,
  windowStartHour: 0,
  windowEndHour: 24,
});

/** The sweep writes only to a database on this computer. */
export function isLocalDatabaseUrl(url: string): boolean {
  try {
    const u = new URL(url);
    return /^postgres(ql)?:$/.test(u.protocol) && ['localhost', '127.0.0.1', '[::1]'].includes(u.hostname);
  } catch {
    return false;
  }
}

/** Stopped for the night on these; three nights in a row = halted until a person looks (--resume). */
export const REFUSAL_REASONS = ['blocked', 'robots_unreadable', 'off_host_redirect'] as const;

function num(env: Record<string, string | undefined>, key: string): number | undefined {
  const v = env[key];
  if (v === undefined || v === '') return undefined;
  const n = Number(v);
  if (!Number.isFinite(n)) throw new Error(`config_invalid: ${key}`);
  return n;
}

/** The environment may only make the importer slower / smaller / shorter. */
export function limitsFromEnv(env: Record<string, string | undefined>): ImportLimits {
  const interval = num(env, 'NOTICE_MIN_INTERVAL_MS');
  const max = num(env, 'NOTICE_MAX_REQUESTS');
  const pages = num(env, 'NOTICE_MAX_LIST_PAGES');
  return {
    ...CEILINGS,
    minIntervalMs: Math.max(CEILINGS.minIntervalMs, interval ?? CEILINGS.minIntervalMs),
    maxRequests: Math.max(1, Math.min(CEILINGS.maxRequests, Math.floor(max ?? CEILINGS.maxRequests))),
    maxListPages: Math.max(1, Math.min(CEILINGS.maxListPages, Math.floor(pages ?? CEILINGS.maxListPages))),
  };
}

/** A path on the portal: starts with '/', no scheme, no host, no white space. */
export function checkPortalPath(p: string): string {
  if (!/^\/[^\s]*$/.test(p) || p.startsWith('//')) throw new Error('config_invalid: NOTICE_LIST_PATH');
  return p;
}

/** Our public bot page (Ali, 2026-11-19): who we are, how slowly we read, how to reach us (landing/bot/). */
export const BOT_INFO_URL = 'https://mosaid.ma/bot/';

/**
 * The honest user agent: our name and a public page saying who we are and how to reach us. No person's
 * name or e-mail. The page must be live before the first visit (the MI0 probe checks it).
 */
export function userAgent(infoUrl: string | undefined): string {
  if (!infoUrl || !/^https:\/\/[A-Za-z0-9.-]+(\/[^\s()]*)?$/.test(infoUrl) || /@/.test(infoUrl)) {
    throw new Error('config_invalid: NOTICE_BOT_INFO_URL');
  }
  return `MosaidBot/1.0 (+${infoUrl})`;
}

/** The hour in Casablanca (the tz database knows Morocco's changes). */
export function casablancaHour(at: Date): number {
  const h = new Intl.DateTimeFormat('en-GB', { timeZone: 'Africa/Casablanca', hour: '2-digit', hourCycle: 'h23' }).format(at);
  return Number(h);
}

/** 'YYYY-MM-DD' in Casablanca. */
export function casablancaDay(at: Date): string {
  return new Intl.DateTimeFormat('en-CA', { timeZone: 'Africa/Casablanca', year: 'numeric', month: '2-digit', day: '2-digit' }).format(at);
}

export function inWindow(at: Date, limits: ImportLimits): boolean {
  const h = casablancaHour(at);
  return h >= limits.windowStartHour && h < limits.windowEndHour;
}
