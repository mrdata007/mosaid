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
//   NOTICE_MIN_INTERVAL_MS / NOTICE_MAX_REQUESTS / NOTICE_MAX_LIST_PAGES   optional, may only be slower /
//                         smaller than the plan's ceilings (10 s, 300, 20).
// --resume: a person looked after three refused nights; run once even though the import is halted.
// Exit code 0 when the night ran or stopped politely (alerts on stderr); 1 on a configuration error.
import { pathToFileURL } from 'node:url';
import { BOT_INFO_URL, DEFAULT_LIST_PATH, checkPortalPath, limitsFromEnv, userAgent } from '../notices/config.js';
import { PoliteFetcher, realClock, type FetchFn } from '../notices/fetcher.js';
import { runImport } from '../notices/importer.js';
import { dbNoticeStore } from '../notices/store.js';
import { openAdminDb, requireEnv } from './pg-db.js';

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  let agent: string;
  let listPath: string;
  let limits;
  try {
    agent = userAgent(process.env.NOTICE_BOT_INFO_URL || BOT_INFO_URL);
    listPath = checkPortalPath(process.env.NOTICE_LIST_PATH || DEFAULT_LIST_PATH);
    limits = limitsFromEnv(process.env);
  } catch (err) {
    console.error(err instanceof Error ? err.message : 'config_invalid');
    process.exit(1);
  }
  const db = await openAdminDb(requireEnv('DATABASE_NOTICE_URL'));
  try {
    const fetcher = new PoliteFetcher(fetch as unknown as FetchFn, realClock, limits, agent);
    await runImport(
      {
        store: dbNoticeStore(db),
        fetcher,
        clock: realClock,
        limits,
        listPath,
        rawDir: process.env.NOTICE_RAW_DIR || null,
        log: (l) => console.log(l),
        alert: (l) => console.error(l),
      },
      { resume: process.argv.includes('--resume') },
    );
  } finally {
    await db.close();
  }
}
