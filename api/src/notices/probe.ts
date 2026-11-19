// MI0: the first look at the real portal (plan §6.10), with Ali's rules of 2026-11-19:
//   0. our bot page must be live first (the user agent points to it from the very first visit);
//   1. robots.txt first: refused, unreadable, or the list path closed to us -> stop there;
//   2. one page at a time, a pause between each (the importer's 10 s minimum);
//   3. "access refused" (403 / 429 / a captcha page) -> stop. Never a browser disguise, never another
//      address, never a retry.
// At most three pages: robots.txt, list page 1, one notice page. The answers are saved for the parser
// work; nothing is written to the database.
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { CEILINGS, noticeDetailPath, type ImportLimits } from './config.js';
import { PoliteFetcher, type Clock, type FetchFn } from './fetcher.js';
import { parseListPage, parseNoticePage } from './parse.js';
import { parseRobots, robotsAllows } from './robots.js';

/** Three pages, any hour (a one-off look, not the nightly run), the importer's pace. */
export const PROBE_LIMITS: Readonly<ImportLimits> = Object.freeze({
  ...CEILINGS,
  maxRequests: 3,
  windowStartHour: 0,
  windowEndHour: 24,
});

export type ProbeStop =
  | 'bot_page_not_live'
  | 'robots_refused'
  | 'robots_unreadable'
  | 'robots_disallowed'
  | 'blocked'
  | 'off_host_redirect'
  | 'budget_reached'
  | 'list_error'
  | 'no_notice_on_list'
  | 'detail_disallowed'
  | 'detail_error';

export interface ProbeReport {
  at: string;
  agent: string;
  stopped: ProbeStop | null;
  requests: number;
  robots: { status: 'ok' | 'refused' | 'unreadable' | 'not_asked'; listAllowed?: boolean; detailAllowed?: boolean };
  list?: { status: 'ok' | 'disallowed' | 'error'; httpStatus?: number | null; keys?: number; firstKeys?: string[] };
  detail?: { key: string; status: 'ok' | 'disallowed' | 'error'; httpStatus?: number | null; parse?: string; missing?: string[] };
  files: string[];
}

export interface ProbeDeps {
  fetchFn: FetchFn;
  clock: Clock;
  agent: string;
  infoUrl: string;
  listPath: string;
  outDir: string;
  /** Our own page (not the portal): plain GET, must answer 200 and name MosaidBot. */
  checkBotPage: (url: string) => Promise<boolean>;
}

export async function runProbe(d: ProbeDeps): Promise<ProbeReport> {
  const report: ProbeReport = { at: d.clock.now().toISOString(), agent: d.agent, stopped: null, requests: 0, robots: { status: 'not_asked' }, files: [] };
  await mkdir(d.outDir, { recursive: true });
  const save = async (name: string, body: string) => {
    await writeFile(join(d.outDir, name), body, 'utf8');
    report.files.push(name);
  };
  const finish = async (stop: ProbeStop | null, f: PoliteFetcher | null) => {
    report.stopped = stop;
    report.requests = f?.requests ?? 0;
    await save('report.json', JSON.stringify(report, null, 2));
    return report;
  };

  // 0. our bot page first
  if (!(await d.checkBotPage(d.infoUrl))) return finish('bot_page_not_live', null);

  const f = new PoliteFetcher(d.fetchFn, d.clock, PROBE_LIMITS, d.agent);

  // 1. robots.txt
  const rb = await f.robotsTxt();
  if (rb.kind === 'stop') return finish(rb.reason === 'off_host_redirect' ? 'off_host_redirect' : 'budget_reached', f);
  if (rb.kind === 'refused') {
    report.robots.status = 'refused';
    return finish('robots_refused', f);
  }
  if (rb.kind === 'unreadable') {
    report.robots.status = 'unreadable';
    return finish('robots_unreadable', f);
  }
  await save('robots.txt', rb.body);
  const robots = parseRobots(rb.body);
  f.setRobots(robots);
  const listPath = d.listPath.replace('{page}', '1');
  report.robots = { status: 'ok', listAllowed: robotsAllows(robots, listPath), detailAllowed: robotsAllows(robots, noticeDetailPath('X', '1')) };
  if (!report.robots.listAllowed) return finish('robots_disallowed', f);

  // 2. list page 1
  const lr = await f.get(listPath);
  if (lr.kind === 'stop') return finish(lr.reason === 'robots_disallowed' ? 'robots_disallowed' : lr.reason === 'window_ended' ? 'budget_reached' : lr.reason, f);
  if (lr.kind === 'disallowed') {
    report.list = { status: 'disallowed' };
    return finish('robots_disallowed', f);
  }
  if (lr.kind === 'error') {
    report.list = { status: 'error', httpStatus: lr.status };
    return finish('list_error', f);
  }
  await save('list-1.html', lr.body);
  const keys = parseListPage(lr.body);
  report.list = { status: 'ok', httpStatus: 200, keys: keys.length, firstKeys: keys.slice(0, 5).map((k) => `${k.org}/${k.ref}`) };
  const k = keys[0];
  if (!k) return finish('no_notice_on_list', f);

  // 3. one notice page
  const dr = await f.get(noticeDetailPath(k.org, k.ref));
  const key = `${k.org}/${k.ref}`;
  if (dr.kind === 'stop') return finish(dr.reason === 'robots_disallowed' ? 'detail_disallowed' : dr.reason === 'window_ended' ? 'budget_reached' : dr.reason, f);
  if (dr.kind === 'disallowed') {
    report.detail = { key, status: 'disallowed' };
    return finish('detail_disallowed', f);
  }
  if (dr.kind === 'error') {
    report.detail = { key, status: 'error', httpStatus: dr.status };
    return finish('detail_error', f);
  }
  await save('detail-1.html', dr.body);
  const n = parseNoticePage(k, dr.body);
  report.detail = { key, status: 'ok', httpStatus: 200, parse: n.parse_status, missing: n.missing };
  return finish(null, f);
}
