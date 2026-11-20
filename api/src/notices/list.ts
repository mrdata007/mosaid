// Reading the notice list: list page 1 by GET; then, when the recorded permission allows the list's
// page-turning form (Ali, 2026-11-20), "50 per page" and "next page" clicks (pager.ts); else the old GET
// pages ('{page}' in the list path). Stops at a page that brings no new notice, at `maxRequests` list
// requests, or once `wanted` notices are known. A refusal stops everything (the caller decides what it
// means: probe stop, nightly halt).
import type { GetResult, PoliteFetcher, StopReason } from './fetcher.js';
import { isPagerClick, nextPageBody, pageSizeBody, readPagerForm } from './pager.js';
import { parseListPage, type NoticeKey } from './parse.js';

export interface ListRead {
  keys: NoticeKey[];
  /** The list pages read (bodies), in order. */
  pages: string[];
  /** Why the list stopped early: a stop (refusal, budget, window...), or the first page not readable. */
  stop: StopReason | null;
  firstPage: 'ok' | 'disallowed' | 'error';
  firstStatus: number | null;
  usedPager: boolean;
}

export async function readNoticeList(
  f: PoliteFetcher,
  listPath: string,
  opts: { maxRequests: number; wanted: number; pager: boolean },
): Promise<ListRead> {
  const out: ListRead = { keys: [], pages: [], stop: null, firstPage: 'ok', firstStatus: 200, usedPager: false };
  const seen = new Set<string>();
  const add = (body: string) => {
    let added = 0;
    for (const k of parseListPage(body)) {
      const id = `${k.org}/${k.ref}`;
      if (seen.has(id)) continue;
      seen.add(id);
      out.keys.push(k);
      added++;
    }
    return added;
  };
  const take = (r: GetResult, first: boolean): string | null => {
    if (r.kind === 'stop') {
      out.stop = r.reason;
      return null;
    }
    if (r.kind !== 'ok') {
      if (first) {
        out.firstPage = r.kind;
        out.firstStatus = r.kind === 'error' ? r.status : null;
      }
      return null;
    }
    out.pages.push(r.body);
    return r.body;
  };

  let body = take(await f.get(listPath.replace('{page}', '1')), true);
  if (body === null || add(body) === 0) return out;
  let requests = 1;

  if (!opts.pager) {
    for (let page = 2; requests < opts.maxRequests && out.keys.length < opts.wanted; page++) {
      requests++;
      const b = take(await f.get(listPath.replace('{page}', String(page))), false);
      if (b === null || add(b) === 0) break;
    }
    return out;
  }

  // The page-turning form: first "50 per page" (fewer requests), then "next page".
  const action = (b: string) => readPagerForm(b);
  let form = action(body);
  let sized = false;
  while (form && requests < opts.maxRequests && out.keys.length < opts.wanted) {
    if (form.pages !== null && form.page !== null && form.page >= form.pages && sized) break;
    const click = sized ? nextPageBody(form) : pageSizeBody(form, '50');
    if (!isPagerClick(click)) break;
    requests++;
    out.usedPager = true;
    body = take(await f.postPager(form.action, click, isPagerClick), false);
    sized = true;
    if (body === null || add(body) === 0) break;
    form = action(body);
  }
  return out;
}
