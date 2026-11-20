// MI0: a look at the real portal (plan §6.10), with Ali's rules of 2026-11-19:
//   0. our bot page must be live first (the user agent points to it from the very first visit);
//   1. robots.txt first: refused, unreadable, or the list path closed to us -> stop there;
//   2. one page at a time, a pause between each (the importer's 10 s minimum);
//   3. "access refused" (403 / 429 / a captcha or block page) -> stop. Never a browser disguise, never
//      another address, never a retry.
// By default three pages: robots.txt, list page 1, one notice page.
//
// With the TGR permission override (Ali, 2026-11-20; permission.ts): rule 1 becomes "robots.txt asked and
// logged; the notice pages only, whatever it says", the probe may read up to 3 list pages and 30 notices,
// only inside the 01:00-05:00 Casablanca night window, and still stops at the first refusal. Notices only:
// no tender file (DCE) is ever asked for.
//
// The answers, the parsed notices and a label report are saved in outDir for the parser work; nothing is
// written to the database.
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { CEILINGS, noticeDetailPath, noticeLotsPath, type ImportLimits } from './config.js';
import { PoliteFetcher, type Clock, type FetchFn } from './fetcher.js';
import { ALL_LABELS, hasLotsLink, htmlToLines, norm, parseLotsPage, parseNoticePage, type NoticeFieldName, type NoticeKey, type ParsedNotice } from './parse.js';
import { describeOverride, noticePages, type RobotsOverride } from './permission.js';
import { readNoticeList } from './list.js';
import { parseRobots, robotsAllows } from './robots.js';

/** Three pages, any hour (a one-off look, not the nightly run), the importer's pace. */
export const PROBE_LIMITS: Readonly<ImportLimits> = Object.freeze({
  ...CEILINGS,
  maxRequests: 3,
  windowStartHour: 0,
  windowEndHour: 24,
});

/** The most the probe may read, override or not. */
export const PROBE_MAX_NOTICES = 30;
export const PROBE_MAX_LIST_PAGES = 3;
/** Every request of one probe, lot pages included (robots.txt + 3 list pages + 30 pages). */
export const PROBE_MAX_REQUESTS = 34;

export type ProbeStop =
  | 'bot_page_not_live'
  | 'robots_refused'
  | 'robots_unreadable'
  | 'robots_disallowed'
  | 'blocked'
  | 'off_host_redirect'
  | 'budget_reached'
  | 'window_ended'
  | 'list_error'
  | 'no_notice_on_list'
  | 'detail_disallowed'
  | 'detail_error';

export interface LabelReport {
  /** Label-like lines on the notice pages that the parser does not know, with how many pages had each. */
  unknown: Record<string, number>;
  /** Labels the parser looks for that no page carried. */
  neverSeen: string[];
  /** Per field: on how many notices it stayed empty. */
  missing: Partial<Record<NoticeFieldName, number>>;
}

export interface ProbeReport {
  at: string;
  agent: string;
  override: string | null;
  stopped: ProbeStop | null;
  requests: number;
  /** Notice pages fetched although robots.txt said no / could not be read (override only). */
  overridden: number;
  robots: { status: 'ok' | 'refused' | 'unreadable' | 'not_asked'; why?: '403' | '429' | 'challenge'; listAllowed?: boolean; detailAllowed?: boolean };
  list?: { status: 'ok' | 'disallowed' | 'error'; httpStatus?: number | null; pages?: number; keys?: number; firstKeys?: string[]; pager?: boolean };
  detail?: { key: string; status: 'ok' | 'disallowed' | 'error'; httpStatus?: number | null; parse?: string; missing?: string[] };
  notices?: { asked: number; ok: number; partiel: number; illisible: number; getError: number };
  labels?: LabelReport;
  files: string[];
  /** Lot pages asked (override with lot_pages only). */
  lotPages?: number;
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
  /** How many notice pages to read (default 1, at most 30). */
  maxNotices?: number;
  /** How many list pages at most (default 1, at most 3). */
  maxListPages?: number;
  /** The recorded TGR permission; absent = robots.txt obeyed as before. */
  override?: RobotsOverride | null;
  /** Under the override: run outside the night window too (Ali asked for a daytime test, 2026-11-20). */
  anyHour?: boolean;
  log?: (line: string) => void;
}

/** Label-like texts of a page: "Xxx :" lines and table / form header cells, normalised. */
export function labelCandidates(html: string): Set<string> {
  const out = new Set<string>();
  for (const line of htmlToLines(html)) {
    const m = /^([^:\d]{2,60}?)\s*:/.exec(line);
    if (m) out.add(norm(m[1]!));
  }
  for (const m of html.matchAll(/<(th|label|dt)\b[^>]*>([\s\S]{1,300}?)<\/\1>/gi)) {
    const t = norm(m[2]!.replace(/<[^>]*>/g, ' ').replace(/&nbsp;/g, ' ')).replace(/\s*:$/, '');
    if (t.length >= 2 && t.length <= 60 && !/\d/.test(t)) out.add(t);
  }
  return out;
}

const knownLabel = (l: string) => ALL_LABELS.some((k) => l === k || l.startsWith(`${k} `) || l.startsWith(`${k}:`) || l.startsWith(`${k}(`));

export function labelReport(pages: string[], notices: ParsedNotice[]): LabelReport {
  const unknown: Record<string, number> = {};
  const seen = new Set<string>();
  for (const html of pages) {
    for (const l of labelCandidates(html)) {
      for (const k of ALL_LABELS) if (l === k || l.startsWith(`${k} `) || l.startsWith(`${k}(`)) seen.add(k);
      if (!knownLabel(l)) unknown[l] = (unknown[l] ?? 0) + 1;
    }
  }
  const missing: Partial<Record<NoticeFieldName, number>> = {};
  for (const n of notices) for (const f of n.missing) missing[f] = (missing[f] ?? 0) + 1;
  return { unknown, neverSeen: ALL_LABELS.filter((k) => !seen.has(k)), missing };
}

const clampInt = (v: number | undefined, def: number, max: number) => Math.max(1, Math.min(max, Math.floor(v ?? def)));

export async function runProbe(d: ProbeDeps): Promise<ProbeReport> {
  const override = d.override ?? null;
  // Without the override the probe is exactly the old one: three pages, no more.
  const maxNotices = override ? clampInt(d.maxNotices, 1, PROBE_MAX_NOTICES) : 1;
  const maxListPages = override ? clampInt(d.maxListPages, 1, PROBE_MAX_LIST_PAGES) : 1;
  const log = d.log ?? (() => {});
  const report: ProbeReport = {
    at: d.clock.now().toISOString(),
    agent: d.agent,
    override: override ? describeOverride(override) : null,
    stopped: null,
    requests: 0,
    overridden: 0,
    robots: { status: 'not_asked' },
    files: [],
  };
  await mkdir(d.outDir, { recursive: true });
  const save = async (name: string, body: string) => {
    await writeFile(join(d.outDir, name), body, 'utf8');
    report.files.push(name);
  };
  const details: string[] = [];
  const notices: ParsedNotice[] = [];
  const finish = async (stop: ProbeStop | null, f: PoliteFetcher | null) => {
    report.stopped = stop;
    report.requests = f?.requests ?? 0;
    report.overridden = f?.overridden ?? 0;
    if (report.notices) {
      report.labels = labelReport(details, notices);
      await save('notices.json', JSON.stringify(notices, null, 2));
    }
    await save('report.json', JSON.stringify(report, null, 2));
    return report;
  };

  // 0. our bot page first
  if (!(await d.checkBotPage(d.infoUrl))) return finish('bot_page_not_live', null);

  // Under the override: the night window, and room for the list pages and notices asked for.
  const limits: ImportLimits = override
    ? { ...CEILINGS, maxRequests: Math.min(PROBE_MAX_REQUESTS, 1 + maxListPages + maxNotices * (override.lot_pages ? 2 : 1)), ...(d.anyHour ? { windowStartHour: 0, windowEndHour: 24 } : {}) }
    : PROBE_LIMITS;
  const f = new PoliteFetcher(d.fetchFn, d.clock, limits, d.agent, override ? { covers: noticePages(d.listPath, { lots: !!override.lot_pages }), log, pagerForm: !!override.pager_form } : null);
  const stopOf = (reason: string, robotsCase: ProbeStop): ProbeStop =>
    reason === 'robots_disallowed' ? robotsCase : (reason as ProbeStop);

  // 1. robots.txt
  if (override) log(describeOverride(override));
  const rb = await f.robotsTxt();
  if (rb.kind === 'stop') return finish(stopOf(rb.reason, 'robots_disallowed'), f);
  const listPath = d.listPath.replace('{page}', '1');
  if (rb.kind === 'ok') {
    await save('robots.txt', rb.body);
    const robots = parseRobots(rb.body);
    f.setRobots(robots);
    report.robots = { status: 'ok', listAllowed: robotsAllows(robots, listPath), detailAllowed: robotsAllows(robots, noticeDetailPath('X', '1')) };
    if (!report.robots.listAllowed && !override) return finish('robots_disallowed', f);
  } else {
    report.robots.status = rb.kind;
    if (rb.kind === 'refused') report.robots.why = rb.why;
    // A 429 ("slow down") stops, override or not; a 403 / block page is logged and the list tried once.
    if (!override || (rb.kind === 'refused' && rb.why === '429')) return finish(rb.kind === 'refused' ? 'robots_refused' : 'robots_unreadable', f);
    log(`robots.txt ${rb.kind === 'refused' ? `refused (${rb.why})` : rb.kind}: logged; continuing to the notice pages only, under the override`);
  }

  // 2. list pages (more only when more notices are wanted and the last page brought new ones); with the
  //    pager form allowed: "50 per page" / "next page" clicks (list.ts, pager.ts)
  const lr = await readNoticeList(f, d.listPath, { maxRequests: override ? maxListPages : 1, wanted: maxNotices, pager: !!override?.pager_form });
  for (let i = 0; i < lr.pages.length; i++) await save(`list-${i + 1}.html`, lr.pages[i]!);
  if (lr.firstPage === 'disallowed') {
    report.list = { status: 'disallowed' };
    return finish('robots_disallowed', f);
  }
  if (lr.firstPage === 'error') {
    report.list = { status: 'error', httpStatus: lr.firstStatus };
    return finish('list_error', f);
  }
  if (lr.stop && lr.stop !== 'budget_reached') return finish(stopOf(lr.stop, 'robots_disallowed'), f);
  const keys: NoticeKey[] = lr.keys;
  const pages = lr.pages.length;
  report.list = { status: 'ok', httpStatus: 200, pages, keys: keys.length, firstKeys: keys.slice(0, 5).map((k) => `${k.org}/${k.ref}`), pager: lr.usedPager };
  if (keys.length === 0) return finish('no_notice_on_list', f);

  // 3. the notice pages, one at a time
  report.notices = { asked: 0, ok: 0, partiel: 0, illisible: 0, getError: 0 };
  let i = 0;
  for (const k of keys.slice(0, maxNotices)) {
    i++;
    const key = `${k.org}/${k.ref}`;
    report.notices.asked++;
    const dr = await f.get(noticeDetailPath(k.org, k.ref));
    if (dr.kind === 'stop') return finish(stopOf(dr.reason, 'detail_disallowed'), f);
    if (dr.kind === 'disallowed') {
      report.detail ??= { key, status: 'disallowed' };
      return finish('detail_disallowed', f);
    }
    if (dr.kind === 'error') {
      report.notices.getError++;
      report.detail ??= { key, status: 'error', httpStatus: dr.status };
      if (maxNotices === 1) return finish('detail_error', f);
      continue;
    }
    await save(`detail-${i}.html`, dr.body);
    details.push(dr.body);
    const n = parseNoticePage(k, dr.body);
    notices.push(n);
    report.notices[n.parse_status]++;
    report.detail ??= { key, status: 'ok', httpStatus: 200, parse: n.parse_status, missing: n.missing };
    // The lot page, when the notice has lots and the record allows lot pages (one plain GET).
    if (override?.lot_pages && hasLotsLink(dr.body)) {
      const lr2 = await f.get(noticeLotsPath(k.org, k.ref));
      if (lr2.kind === 'stop') return finish(stopOf(lr2.reason, 'detail_disallowed'), f);
      report.lotPages = (report.lotPages ?? 0) + 1;
      if (lr2.kind === 'ok') {
        await save(`lots-${i}.html`, lr2.body);
        n.lots = parseLotsPage(lr2.body);
      }
    }
  }
  return finish(null, f);
}
