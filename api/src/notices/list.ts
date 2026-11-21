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
  /** Why the list ended: the last page reached, a page with no new notice, no page-turning form on the page, a page not readable, a stop, or enough notices / list requests. */
  ended: 'last_page' | 'no_new' | 'no_form' | 'error' | 'stop' | 'enough';
  /** The page shown and the number of pages, as the last list page said (pager only). */
  at: { page: number | null; pages: number | null } | null;
}

export async function readNoticeList(
  f: PoliteFetcher,
  listPath: string,
  opts: { maxRequests: number; wanted: number; pager: boolean },
): Promise<ListRead> {
  const out: ListRead = { keys: [], pages: [], stop: null, firstPage: 'ok', firstStatus: 200, usedPager: false, ended: 'enough', at: null };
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
  if (body === null) return { ...out, ended: out.stop ? 'stop' : 'error' };
  if (add(body) === 0) return { ...out, ended: 'no_new' };
  let requests = 1;

  if (!opts.pager) {
    for (let page = 2; requests < opts.maxRequests && out.keys.length < opts.wanted; page++) {
      requests++;
      const b = take(await f.get(listPath.replace('{page}', String(page))), false);
      if (b === null) return { ...out, ended: out.stop ? 'stop' : 'error' };
      if (add(b) === 0) return { ...out, ended: 'no_new' };
    }
    return out;
  }

  // The page-turning form: first "50 per page" (fewer requests), then "next page".
  const action = (b: string) => readPagerForm(b);
  let form = action(body);
  let sized = false;
  if (!form) return { ...out, ended: 'no_form' };
  while (form && requests < opts.maxRequests && out.keys.length < opts.wanted) {
    out.at = { page: form.page, pages: form.pages };
    if (form.pages !== null && form.page !== null && form.page >= form.pages && sized) return { ...out, ended: 'last_page' };
    const click = sized ? nextPageBody(form) : pageSizeBody(form, '50');
    if (!isPagerClick(click)) break;
    requests++;
    out.usedPager = true;
    body = take(await f.postPager(form.action, click, isPagerClick), false);
    sized = true;
    if (body === null) return { ...out, ended: out.stop ? 'stop' : 'error' };
    if (add(body) === 0) {
      const f2 = action(body);
      return { ...out, ended: 'no_new', at: f2 ? { page: f2.page, pages: f2.pages } : out.at };
    }
    form = action(body);
    if (!form) return { ...out, ended: 'no_form' };
  }
  return out;
}
