// `npm run probe-notices -- <outDir>`
// MI0: one careful look at www.marchespublics.gov.ma before any nightly import (plan §6.10, Ali's rules of
// 2026-11-19, see notices/probe.ts): our bot page live first, robots.txt first, at most three pages one at a
// time 10 s apart, stop at the first refusal. Saves the answers and report.json in <outDir> (default: a
// new folder under the system temp dir). Writes nothing to any database. Run it by hand only.
// Environment: NOTICE_BOT_INFO_URL (default https://mosaid.ma/bot/), NOTICE_LIST_PATH (optional).
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { BOT_INFO_URL, DEFAULT_LIST_PATH, checkPortalPath, userAgent } from '../notices/config.js';
import { realClock, type FetchFn } from '../notices/fetcher.js';
import { runProbe } from '../notices/probe.js';

/** Our own page answers 200 and names the bot. */
export async function botPageLive(url: string): Promise<boolean> {
  try {
    const res = await fetch(url, { signal: AbortSignal.timeout(15_000) });
    return res.status === 200 && (await res.text()).includes('MosaidBot');
  } catch {
    return false;
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const infoUrl = process.env.NOTICE_BOT_INFO_URL || BOT_INFO_URL;
  let agent: string;
  let listPath: string;
  try {
    agent = userAgent(infoUrl);
    listPath = checkPortalPath(process.env.NOTICE_LIST_PATH || DEFAULT_LIST_PATH);
  } catch (err) {
    console.error(err instanceof Error ? err.message : 'config_invalid');
    process.exit(1);
  }
  const outDir = process.argv[2] || join(tmpdir(), `mi0-probe-${new Date().toISOString().replace(/[:.]/g, '-')}`);
  const report = await runProbe({
    fetchFn: fetch as unknown as FetchFn,
    clock: realClock,
    agent,
    infoUrl,
    listPath,
    outDir,
    checkBotPage: botPageLive,
  });
  console.log(JSON.stringify(report, null, 2));
  console.log(`saved in ${outDir}`);
  process.exit(report.stopped === null ? 0 : 2);
}
