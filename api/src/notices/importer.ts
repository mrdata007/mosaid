// One night of the notice import (plan §6.10). Order:
//   1. halted?  the last three nights were refused (403 / 429 / captcha, robots unreadable, off-host
//      redirect), or the last run was 'halted' -> record a 'halted' run and stop, until a person runs
//      it once with --resume.
//   2. outside 08:00-12:00 Casablanca -> nothing at all (no request, no run row).
//   3. robots.txt: refused -> 'blocked'; anything but a readable file -> 'robots_unreadable'; the list
//      path disallowed -> 'robots_disallowed'.
//   4. list pages (until one brings no new key); the keys already in the table are never asked again.
//   5. one detail page per new notice; a page we cannot READ = an unreadable notice (flagged row), never
//      a crash or a guess; a page we cannot GET counts as unreadable but is not published (asked again).
//   6. more than 20 % unreadable (checked as we go once 10 are read, and at the end) -> 'portal_changed':
//      NOTHING of this run is published. Else everything read is published in one transaction (also
//      when the night stopped early for budget / window / refusal: what was fully read is good).
// With the TGR permission override (permission.ts, NOTICE_ROBOTS_OVERRIDE): step 3 still asks robots.txt
// and logs it, but a refused / unreadable robots.txt or a "Disallow" no longer stops the notice pages (list
// + detail only); and the FIRST refusal (403 / 429 / captcha / block page) halts the import at once, until
// a person looks and runs it with --resume (no waiting for three nights).
// Raw pages are kept NOTICE_RAW_DIR/<day>/<org>_<ref>.html for 30 days (parser repair), then removed.
// Every stop is an alert line on stderr; the exit code stays 0 (the scheduler is not a pager).
import { mkdir, readdir, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { casablancaDay, inWindow, noticeDetailPath, noticeLotsPath, REFUSAL_REASONS, type ImportLimits } from './config.js';
import type { Clock, PoliteFetcher, StopReason } from './fetcher.js';
import { readNoticeList } from './list.js';
import { hasLotsLink, parseLotsPage, parseNoticePage, type NoticeKey, type ParsedNotice } from './parse.js';
import { parseRobots } from './robots.js';
import { describeOverride, type RobotsOverride } from './permission.js';
import type { NoticeStore, RefreshItem, RereadItem } from './store.js';

export type RunStop = StopReason | 'robots_unreadable' | 'portal_changed' | 'halted' | 'error';

export interface ImportDeps {
  store: NoticeStore;
  fetcher: PoliteFetcher;
  clock: Clock;
  limits: ImportLimits;
  /** The list path with '{page}' (config DEFAULT_LIST_PATH or NOTICE_LIST_PATH). */
  listPath: string;
  /** Keep raw pages here; null = keep nothing. */
  rawDir: string | null;
  log: (line: string) => void;
  alert: (line: string) => void;
  /** Publish every this many notices (the full sweep); absent = once, at the end of the night. */
  publishEvery?: number;
  /** Stop reading notices after this many closed ones in a row (the full sweep: the list runs latest deadline first). */
  stopAfterClosed?: number;
  /** The recorded TGR permission (the fetcher must have been built with it too); absent = off. */
  override?: RobotsOverride | null;
}

export interface ImportSummary {
  ran: boolean;
  stopped: RunStop | null;
  requests: number;
  listed: number;
  knownBefore: number;
  read: number;
  unreadable: number;
  published: { new: number; known: number } | null;
  /** 0218: notices refreshed (details read once more, or a lot page tried again). */
  refreshed?: number;
  /** 0698: followed notices read again at J-7 / J-2, and how many of them had changed. */
  reread?: number;
  rereadChanged?: number;
}

export async function purgeRaw(rawDir: string, today: string, keepDays: number): Promise<number> {
  let removed = 0;
  let names: string[];
  try {
    names = await readdir(rawDir);
  } catch {
    return 0;
  }
  const cutoff = new Date(`${today}T00:00:00Z`).getTime() - keepDays * 86_400_000;
  for (const name of names) {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(name)) continue;
    if (new Date(`${name}T00:00:00Z`).getTime() < cutoff) {
      await rm(join(rawDir, name), { recursive: true, force: true });
      removed++;
    }
  }
  return removed;
}

export async function runImport(deps: ImportDeps, opts: { resume?: boolean } = {}): Promise<ImportSummary> {
  const { store, fetcher, clock, limits } = deps;
  const summary: ImportSummary = { ran: false, stopped: null, requests: 0, listed: 0, knownBefore: 0, read: 0, unreadable: 0, published: null };

  // 1. halted
  if (!opts.resume) {
    const h = await store.history(3);
    const refused = (r: string) => (REFUSAL_REASONS as readonly string[]).includes(r);
    if (h[0] === 'halted' || (h.length === 3 && h.every(refused))) {
      const run = await store.begin();
      await store.end(run, 0, 0, 0, 'halted');
      deps.alert('ALERT notice import halted: refused three nights in a row; a person must look, then run once with --resume');
      return { ...summary, ran: true, stopped: 'halted' };
    }
  }

  // 2. window
  if (!inWindow(clock.now(), limits)) {
    deps.log(`notice import: outside the ${limits.windowStartHour}:00-${limits.windowEndHour}:00 Casablanca window, nothing done`);
    return summary;
  }

  const today = casablancaDay(clock.now());
  if (deps.rawDir) await purgeRaw(deps.rawDir, today, limits.rawKeepDays);

  const run = await store.begin();
  summary.ran = true;
  const notices: ParsedNotice[] = [];
  let stopped: RunStop | null = null;
  try {
    // 3. robots.txt
    if (deps.override) deps.log(describeOverride(deps.override));
    const rb = await fetcher.robotsTxt();
    if (rb.kind === 'stop') stopped = rb.reason;
    else if (rb.kind === 'ok') fetcher.setRobots(parseRobots(rb.body));
    // Under the override (Ali, 2026-11-20): a 403 / block page on robots.txt is logged and the list is
    // tried once (refused there too = halted); a 429 ("slow down") always stops.
    else if (rb.kind === 'refused' && rb.why === '429') stopped = 'blocked';
    else if (deps.override) deps.log(`robots.txt ${rb.kind === 'refused' ? `refused (${rb.why})` : rb.kind}: logged; notice pages only, under the override`);
    else if (rb.kind === 'refused') stopped = 'blocked';
    else stopped = 'robots_unreadable';

    // 4. list pages
    //    (with the pager form allowed in the permission record: "50 per page" / "next page", list.ts)
    let keys: NoticeKey[] = [];
    if (stopped === null) {
      const lr = await readNoticeList(fetcher, deps.listPath, { maxRequests: limits.maxListPages, wanted: Infinity, pager: !!deps.override?.pager_form });
      keys = lr.keys;
      deps.log(
        `notice import: list ${lr.keys.length} notices on ${lr.pages.length} page(s), ended: ${lr.ended}` +
          (lr.at ? ` (page ${lr.at.page ?? '?'} of ${lr.at.pages ?? '?'})` : ''),
      );
      // keep the last list page for repair (raw pages folder only)
      if (deps.rawDir && lr.pages.length > 0) {
        const dir = join(deps.rawDir, today);
        await mkdir(dir, { recursive: true });
        await writeFile(join(dir, `list-last-${lr.pages.length}.html`), lr.pages[lr.pages.length - 1]!, 'utf8');
      }
      if (lr.firstPage === 'disallowed') stopped = 'robots_disallowed';
      else if (lr.firstPage === 'error') stopped = 'error';
      else if (lr.stop) stopped = lr.stop;
    }
    summary.listed = keys.length;

    // 5. detail pages of the new notices
    const publishBatch = async () => {
      const p = await store.publish(run, notices);
      summary.published = { new: (summary.published?.new ?? 0) + p.new, known: (summary.published?.known ?? 0) + p.known };
      notices.length = 0;
    };
    let closedRun = 0;
    let unavailableRun = 0;
    const known = new Set(stopped === null ? await store.known(keys.map((k) => `${k.org}/${k.ref}`)) : []);
    summary.knownBefore = known.size;
    for (const k of keys) {
      if (stopped !== null) break;
      if (known.has(`${k.org}/${k.ref}`)) continue;
      const r = await fetcher.get(noticeDetailPath(k.org, k.ref));
      if (r.kind === 'stop') {
        stopped = r.reason;
        break;
      }
      if (r.kind === 'disallowed') continue;
      summary.read++;
      if (r.kind === 'error') {
        // The portal says it is unavailable (502 / 503 / 504, or no answer): three in a row -> stop for
        // now, politely (not a refusal, nothing halted); a next run picks up where this one stopped.
        const unavailable = r.status === null || r.status === 502 || r.status === 503 || r.status === 504;
        if (unavailable) {
          // not a page we could not read: the portal itself is away (never counts for the 20 % rule)
          summary.read--;
          unavailableRun++;
          if (unavailableRun >= 3) {
            deps.alert('ALERT notice import: the portal answers "unavailable" (502 / 503 / 504 / no answer) three times in a row; stopped for now');
            stopped = 'error';
            break;
          }
          continue;
        }
        unavailableRun = 0;
        // A page we could not GET (404, 500, timeout, too big) counts as unreadable for the 20 % rule
        // but is NOT published: its key stays unknown and is asked again another night.
        summary.unreadable++;
      } else {
        unavailableRun = 0;
        const n = parseNoticePage(k, r.body);
        if (deps.rawDir) {
          const dir = join(deps.rawDir, today);
          await mkdir(dir, { recursive: true });
          await writeFile(join(dir, `${k.org}_${k.ref}.html`), r.body, 'utf8');
        }
        if (n.parse_status === 'illisible') summary.unreadable++;
        // the full sweep: past the open notices (latest deadline first) -> stop reading
        if (deps.stopAfterClosed) {
          closedRun = n.submission_deadline_local !== null && n.submission_deadline_local.slice(0, 10) < today ? closedRun + 1 : 0;
          if (closedRun >= deps.stopAfterClosed) {
            notices.push(n);
            deps.log(`notice import: ${closedRun} closed notices in a row, the open ones are all read`);
            break;
          }
        }
        notices.push(n);
        // Its lot page (one plain GET), when it has lots and the permission record allows lot pages. A page
        // we cannot get leaves the lots empty (the notice is still published); a refusal stops the night.
        if (deps.override?.lot_pages && hasLotsLink(r.body)) {
          const lr = await fetcher.get(noticeLotsPath(k.org, k.ref));
          if (lr.kind === 'stop') {
            stopped = lr.reason;
            break;
          }
          if (lr.kind === 'ok') n.lots = parseLotsPage(lr.body);
          // 0218: not readable now (404, 500, timeout...): tried once more on a later night
          else if (lr.kind === 'error') n.lots_failed = true;
        }
      }
      if (summary.read >= 10 && summary.unreadable / summary.read > limits.unreadableRatio) {
        stopped = 'portal_changed';
        break;
      }
      // A long run (the full sweep) publishes as it goes: a crash loses at most one batch, and a new run
      // skips what is already stored. Each batch passed the 20 % rule when it was published.
      if (deps.publishEvery && notices.length >= deps.publishEvery) {
        await publishBatch();
        deps.log(`notice import: ${summary.published?.new ?? 0} new so far (read ${summary.read}, requests ${fetcher.requests})`);
      }
    }

    // 6. publish (or not)
    if (stopped !== 'portal_changed' && summary.read > 0 && summary.unreadable / summary.read > limits.unreadableRatio) {
      stopped = 'portal_changed';
    }
    if (stopped !== 'portal_changed' && notices.length > 0) {
      await publishBatch();
    }

    // 7. 0218: with what is left of the night's budget, refresh once the open notices read before the
    //    details / lots, and try again a lot page that failed. Same fetcher: same pace, caps, window, stops.
    if (stopped === null && store.refreshDue && store.refresh) {
      const left = limits.maxRequests - fetcher.requests;
      // a notice may take two pages (its page + its lot page)
      const due = left >= 2 ? await store.refreshDue(Math.floor(left / 2)) : [];
      const items: RefreshItem[] = [];
      for (const d of due) {
        if (d.what === 'lots') {
          if (!deps.override?.lot_pages) continue; // not allowed: left for a night when it is
          const lr = await fetcher.get(noticeLotsPath(d.org, d.ref));
          if (lr.kind === 'stop') {
            stopped = lr.reason;
            break;
          }
          if (lr.kind === 'disallowed') continue;
          items.push({ what: 'lots', org: d.org, ref: d.ref, failed: lr.kind !== 'ok', lots: lr.kind === 'ok' ? parseLotsPage(lr.body) : [] });
          continue;
        }
        const r = await fetcher.get(noticeDetailPath(d.org, d.ref));
        if (r.kind === 'stop') {
          stopped = r.reason;
          break;
        }
        if (r.kind === 'disallowed') continue;
        if (r.kind === 'error') {
          items.push({ what: 'details', org: d.org, ref: d.ref, failed: true });
          continue;
        }
        const n = parseNoticePage({ org: d.org, ref: d.ref }, r.body);
        if (deps.override?.lot_pages && hasLotsLink(r.body)) {
          const lr = await fetcher.get(noticeLotsPath(d.org, d.ref));
          if (lr.kind === 'stop') {
            items.push({ what: 'details', org: d.org, ref: d.ref, notice: n }); // what was read is kept
            stopped = lr.reason;
            break;
          }
          if (lr.kind === 'ok') n.lots = parseLotsPage(lr.body);
          else if (lr.kind === 'error') n.lots_failed = true;
        }
        items.push({ what: 'details', org: d.org, ref: d.ref, notice: n });
      }
      if (items.length > 0) summary.refreshed = (await store.refresh(run, items)).refreshed;
    }

    // 8. 0698 (Ali, 2026-11-27): followed notices read again before their deadline, at J-7 and J-2, with what is left
    //    of the night's budget. Same fetcher: same pace (10 s), caps, window and stops. A page we cannot get is
    //    recorded as failed (the person checks the portal); a page read overwrites what it gives (deadline, additif).
    if (stopped === null && store.rereadDue && store.reread) {
      const left = limits.maxRequests - fetcher.requests;
      const due = left >= 2 ? await store.rereadDue(Math.floor(left / 2)) : [];
      const items: RereadItem[] = [];
      for (const d of due) {
        const r = await fetcher.get(noticeDetailPath(d.org, d.ref));
        if (r.kind === 'stop') {
          stopped = r.reason;
          break;
        }
        if (r.kind === 'disallowed') continue;
        if (r.kind === 'error') {
          items.push({ org: d.org, ref: d.ref, stage: d.stage, failed: true });
          continue;
        }
        const n = parseNoticePage({ org: d.org, ref: d.ref }, r.body);
        if (n.parse_status === 'illisible') {
          items.push({ org: d.org, ref: d.ref, stage: d.stage, failed: true });
          continue;
        }
        if (deps.override?.lot_pages && hasLotsLink(r.body)) {
          const lr = await fetcher.get(noticeLotsPath(d.org, d.ref));
          if (lr.kind === 'stop') {
            items.push({ org: d.org, ref: d.ref, stage: d.stage, notice: n });
            stopped = lr.reason;
            break;
          }
          if (lr.kind === 'ok') n.lots = parseLotsPage(lr.body);
        }
        items.push({ org: d.org, ref: d.ref, stage: d.stage, notice: n });
      }
      if (items.length > 0) {
        const rr = await store.reread(run, items);
        summary.reread = rr.reread;
        summary.rereadChanged = rr.changed;
      }
    }
  } catch (err) {
    stopped = 'error';
    deps.alert(`ALERT notice import failed: ${err instanceof Error ? err.message : 'unknown'}`);
  }
  summary.requests = fetcher.requests;
  // Under the override the first refusal halts at once (Ali, 2026-11-20): no second try another night.
  if (deps.override && stopped === 'blocked') {
    deps.alert('ALERT notice import HALTED: the portal refused us (403 / 429 / captcha / block page) while under the TGR permission override; a person must look, then run once with --resume');
    stopped = 'halted';
  }
  summary.stopped = stopped;
  await store.end(run, summary.requests, summary.knownBefore, summary.unreadable, stopped);
  if (stopped !== null) {
    deps.alert(`ALERT notice import stopped: ${stopped} (requests ${summary.requests}, read ${summary.read}, unreadable ${summary.unreadable})`);
  } else if (summary.unreadable > 0) {
    deps.alert(`ALERT notice import: ${summary.unreadable} unreadable notice(s) flagged`);
  }
  deps.log(
    `notice import: requests ${summary.requests}, listed ${summary.listed}, already known ${summary.knownBefore}, read ${summary.read}, ` +
      `unreadable ${summary.unreadable}, new ${summary.published?.new ?? 0}, refreshed ${summary.refreshed ?? 0}, ` +
      `re-read (J-7 / J-2) ${summary.reread ?? 0} (changed ${summary.rereadChanged ?? 0}), under override ${fetcher.overridden}, stopped ${stopped ?? 'no'}`,
  );
  return summary;
}
