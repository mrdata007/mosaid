import { noticeTransport } from '../notices/transport.js';
// `npm run import-notices -- [--resume]`
// The nightly import of public tender notices from www.marchespublics.gov.ma (plan §6.10, 0135). NOT
// part of the API process. Started by the server's scheduler (deploy/systemd/mosaid-import-notices.*,
// NOT enabled by install.sh: the first real run waits for the MI0 probe and Ali's OK).
// Environment:
//   DATABASE_NOTICE_URL   the erp_notice_importer login (deploy/bootstrap.sql): it can call the five
//                         import functions of 0135 and read / write nothing else.
//   NOTICE_BOT_INFO_URL   optional: the public page named in the user agent (default https://mosaid.ma/bot/).
//   NOTICE_RAW_DIR        optional: where raw pages are kept 30 days.
//   NOTICE_LIST_PATH      optional: the list path on the portal, '{page}' = page number (MI0).
//   NOTICE_ROBOTS_OVERRIDE optional: the TGR permission record (deploy/notices/robots-override.json):
//                         robots.txt logged but not obeyed on the notice pages only; the first refusal
//                         halts the import until --resume. Unset = robots.txt obeyed (default).
//   NOTICE_MIN_INTERVAL_MS / NOTICE_MAX_REQUESTS / NOTICE_MAX_LIST_PAGES   optional, may only be slower /
//                         smaller than the plan's ceilings (10 s, 300, 20).
// --resume: a person looked after three refused nights; run once even though the import is halted.
// Exit code 0 when the night ran or stopped politely (alerts on stderr); 1 on a configuration error.
import { pathToFileURL } from 'node:url';
import { BOT_INFO_URL, DEFAULT_LIST_PATH, SWEEP_LIMITS, checkPortalPath, isLocalDatabaseUrl, limitsFromEnv, userAgent } from '../notices/config.js';
import { PoliteFetcher, realClock } from '../notices/fetcher.js';
import { noticePages, overrideFromEnv, type RobotsOverride } from '../notices/permission.js';
import { runImport } from '../notices/importer.js';
import { dbNoticeStore } from '../notices/store.js';
import { openAdminDb, requireEnv } from './pg-db.js';

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  let agent: string;
  let listPath: string;
  let limits;
  let override: RobotsOverride | null;
  try {
    agent = userAgent(process.env.NOTICE_BOT_INFO_URL || BOT_INFO_URL);
    listPath = checkPortalPath(process.env.NOTICE_LIST_PATH || DEFAULT_LIST_PATH);
    limits = limitsFromEnv(process.env);
    override = overrideFromEnv(process.env);
  } catch (err) {
    console.error(err instanceof Error ? err.message : 'config_invalid');
    process.exit(1);
  }
  // --sweep: the one-off full sweep (SWEEP_LIMITS), only with full_sweep in the permission record and only
  // into a database on this computer; publishes every 50 notices, so a crash loses little and a new run
  // skips what is stored.
  const sweep = process.argv.includes('--sweep');
  const dbUrl = requireEnv('DATABASE_NOTICE_URL');
  if (sweep) {
    if (!override?.full_sweep) {
      console.error('sweep refused: no full_sweep in the permission record (NOTICE_ROBOTS_OVERRIDE)');
      process.exit(1);
    }
    if (!isLocalDatabaseUrl(dbUrl)) {
      console.error('sweep refused: DATABASE_NOTICE_URL is not a database on this computer (local test copy only)');
      process.exit(1);
    }
    // the environment may still make it smaller (a short trial): NOTICE_MAX_REQUESTS / NOTICE_MAX_LIST_PAGES
    const lower = (key: string, ceiling: number) => {
      const v = Number(process.env[key]);
      return Number.isFinite(v) && v >= 1 ? Math.min(ceiling, Math.floor(v)) : ceiling;
    };
    limits = {
      ...SWEEP_LIMITS,
      minIntervalMs: Math.max(SWEEP_LIMITS.minIntervalMs, limits.minIntervalMs),
      maxRequests: lower('NOTICE_MAX_REQUESTS', SWEEP_LIMITS.maxRequests),
      maxListPages: lower('NOTICE_MAX_LIST_PAGES', SWEEP_LIMITS.maxListPages),
    };
    console.log(`full sweep: ${override.full_sweep}; at most ${limits.maxRequests} pages, ${limits.minIntervalMs / 1000} s apart`);
  }
  const db = await openAdminDb(dbUrl);
  try {
    const log = (l: string) => console.log(l);
    const fetcher = new PoliteFetcher(noticeTransport(process.env.PMMP_PROXY_URL), realClock, limits, agent, override ? { covers: noticePages(listPath, { lots: !!override.lot_pages }), log, pagerForm: !!override.pager_form } : null);
    await runImport(
      {
        store: dbNoticeStore(db),
        fetcher,
        clock: realClock,
        limits,
        listPath,
        rawDir: process.env.NOTICE_RAW_DIR || null,
        log,
        alert: (l) => console.error(l),
        override,
        ...(sweep ? { publishEvery: 50, stopAfterClosed: 20 } : {}),
      },
      { resume: process.argv.includes('--resume') },
    );
  } finally {
    await db.close();
  }
}
