import { noticeTransport } from '../notices/transport.js';
// `npm run probe-notices -- <outDir> [--notices N] [--list-pages N]`
// MI0: one careful look at www.marchespublics.gov.ma before any nightly import (plan §6.10, Ali's rules of
// 2026-11-19, see notices/probe.ts): our bot page live first, robots.txt first, at most three pages one at a
// time 10 s apart, stop at the first refusal. Saves the answers and report.json in <outDir> (default: a
// new folder under the system temp dir). Writes nothing to any database. Run it by hand only.
// Environment: NOTICE_BOT_INFO_URL (default https://mosaid.ma/bot/), NOTICE_LIST_PATH (optional),
// NOTICE_ROBOTS_OVERRIDE (optional: the TGR permission record, deploy/notices/robots-override.json). With
// the override the probe may read up to 3 list pages and 30 notices (--list-pages / --notices), and it
// waits for the 08:00-12:00 Casablanca window before its first request.
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { BOT_INFO_URL, CEILINGS, DEFAULT_LIST_PATH, checkPortalPath, inWindow, userAgent } from '../notices/config.js';
import { describeOverride, overrideFromEnv, type RobotsOverride } from '../notices/permission.js';
import { realClock } from '../notices/fetcher.js';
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
  let override: RobotsOverride | null;
  try {
    agent = userAgent(infoUrl);
    listPath = checkPortalPath(process.env.NOTICE_LIST_PATH || DEFAULT_LIST_PATH);
    override = overrideFromEnv(process.env);
  } catch (err) {
    console.error(err instanceof Error ? err.message : 'config_invalid');
    process.exit(1);
  }
  const args = process.argv.slice(2);
  const flag = (name: string) => {
    const i = args.indexOf(name);
    if (i < 0) return undefined;
    const v = Number(args[i + 1]);
    if (!Number.isFinite(v)) {
      console.error(`config_invalid: ${name}`);
      process.exit(1);
    }
    args.splice(i, 2);
    return v;
  };
  const maxNotices = flag('--notices');
  const maxListPages = flag('--list-pages');
  // --now: under the override, run at once instead of waiting for the night window (a one-off daytime
  // test Ali asked for, 2026-11-20). Pace, caps, user agent and the stop on refusal are unchanged.
  const anyHour = args.includes('--now');
  if (anyHour) args.splice(args.indexOf('--now'), 1);
  const outDir = args[0] || join(tmpdir(), `mi0-probe-${new Date().toISOString().replace(/[:.]/g, '-')}`);
  const log = (l: string) => console.log(`[${new Date().toISOString()}] ${l}`);
  if (override) log(describeOverride(override));
  if (override && anyHour) log('--now: outside the night window, one-off test');
  if (override && !anyHour) {
    // The night window: wait for 08:00 Casablanca (at most a day), checking once a minute.
    const until = Date.now() + 25 * 3_600_000;
    while (!inWindow(new Date(), CEILINGS)) {
      if (Date.now() > until) {
        console.error('window never opened');
        process.exit(1);
      }
      await new Promise((r) => setTimeout(r, 60_000));
    }
    log('inside the 08:00-12:00 Casablanca window: starting');
  }
  const report = await runProbe({
    fetchFn: noticeTransport(process.env.PMMP_PROXY_URL),
    clock: realClock,
    agent,
    infoUrl,
    listPath,
    outDir,
    checkBotPage: botPageLive,
    maxNotices,
    maxListPages,
    override,
    anyHour,
    log,
  });
  console.log(JSON.stringify(report, null, 2));
  console.log(`saved in ${outDir}`);
  process.exit(report.stopped === null ? 0 : 2);
}
