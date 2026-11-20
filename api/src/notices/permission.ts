// The robots.txt override (Ali, 2026-11-20): the TGR, which runs the portal, gave Mosaid permission to
// read the public tender notices automatically. robots.txt keeps being asked and logged, but its
// "Disallow" (or a refused / unreadable robots.txt) no longer stops the notice pages, and ONLY the notice
// pages: the list path and the notice detail page. Nothing else on the portal (tender files, logins,
// forms) is ever opened, override or not.
//
// Off unless NOTICE_ROBOTS_OVERRIDE names a record file (deploy/notices/robots-override.json) saying who
// gave the permission, when, for what, and where the written proof is kept. A set but invalid record is a
// configuration error, never a silent "on". Everything else stays as it is: the honest user agent, the
// pace, the caps, the night window, and the first 403 / 429 / captcha / block page halts the import.
import { readFileSync } from 'node:fs';
import { DEFAULT_LIST_PATH, noticeDetailPath, noticeLotsPath } from './config.js';

export const OVERRIDE_SCOPE = 'public tender notices';

export interface RobotsOverride {
  granted_by: string;
  /** YYYY-MM-DD */
  date: string;
  scope: typeof OVERRIDE_SCOPE;
  /** Where the written proof is (or will be) kept. */
  proof: string;
  /**
   * When set: who allowed the list's page-turning form, and when ("next page" / "50 per page" only, see
   * pager.ts). Absent = list pages by GET only.
   */
  pager_form?: string;
  /** When set: who allowed reading each notice's lot page (PopUpDetailLots), and when. Absent = never. */
  lot_pages?: string;
  /**
   * When set: who allowed a one-off full sweep of the open notices (any hour, beyond the nightly 300), and
   * when. Only into a local test copy (the sweep command refuses any other database). Absent = never.
   */
  full_sweep?: string;
}

const text = (v: unknown, max: number) => typeof v === 'string' && v.trim().length > 0 && v.length <= max;

/** The record, checked; throws config_invalid on anything else. */
export function parseOverride(raw: string): RobotsOverride {
  let o: Record<string, unknown>;
  try {
    o = JSON.parse(raw) as Record<string, unknown>;
  } catch {
    throw new Error('config_invalid: NOTICE_ROBOTS_OVERRIDE (not JSON)');
  }
  if (
    !o ||
    typeof o !== 'object' ||
    !text(o.granted_by, 200) ||
    typeof o.date !== 'string' ||
    !/^\d{4}-\d{2}-\d{2}$/.test(o.date) ||
    Number.isNaN(Date.parse(`${o.date}T00:00:00Z`)) ||
    o.scope !== OVERRIDE_SCOPE ||
    !text(o.proof, 500) ||
    (o.pager_form !== undefined && !text(o.pager_form, 300)) ||
    (o.lot_pages !== undefined && !text(o.lot_pages, 300)) ||
    (o.full_sweep !== undefined && !text(o.full_sweep, 300))
  ) {
    throw new Error('config_invalid: NOTICE_ROBOTS_OVERRIDE (needs granted_by, date YYYY-MM-DD, scope "public tender notices", proof)');
  }
  return {
    granted_by: o.granted_by as string,
    date: o.date,
    scope: OVERRIDE_SCOPE,
    proof: o.proof as string,
    ...(o.pager_form !== undefined ? { pager_form: o.pager_form as string } : {}),
    ...(o.lot_pages !== undefined ? { lot_pages: o.lot_pages as string } : {}),
    ...(o.full_sweep !== undefined ? { full_sweep: o.full_sweep as string } : {}),
  };
}

/** NOTICE_ROBOTS_OVERRIDE unset or empty -> null (robots.txt obeyed, as before). */
export function overrideFromEnv(env: Record<string, string | undefined>, read: (path: string) => string = (p) => readFileSync(p, 'utf8')): RobotsOverride | null {
  const path = env.NOTICE_ROBOTS_OVERRIDE;
  if (path === undefined || path.trim() === '') return null;
  let raw: string;
  try {
    raw = read(path);
  } catch {
    throw new Error('config_invalid: NOTICE_ROBOTS_OVERRIDE (record file not readable)');
  }
  return parseOverride(raw);
}

export function describeOverride(o: RobotsOverride): string {
  return `robots.txt override ON: granted by ${o.granted_by} on ${o.date}, scope "${o.scope}", proof: ${o.proof}` + (o.pager_form ? `; pager form: ${o.pager_form}` : '; pager form: not allowed') +
    (o.lot_pages ? `; lot pages: ${o.lot_pages}` : '; lot pages: not allowed');
}

const pageParam = (pathOrUrl: string): { path: string; page: string | null } | null => {
  try {
    const u = new URL(pathOrUrl, 'https://x.invalid');
    // Exactly one page= (PHP keeps the last of several: a second one could smuggle another page in).
    const pages = u.searchParams.getAll('page');
    return { path: u.pathname, page: pages.length === 1 ? pages[0]! : null };
  } catch {
    return null;
  }
};

/** The only two pages the override may ever open, pinned in code (NOTICE_LIST_PATH cannot widen them). */
const NOTICE_PAGES = [pageParam(DEFAULT_LIST_PATH.replace('{page}', '1')), pageParam(noticeDetailPath('X', '1'))].filter(
  (p): p is { path: string; page: string } => p !== null && p.page !== null,
);

/** The pinned list page (the only page the page-turning form may be sent to). */
export function isListPage(path: string): boolean {
  const p = pageParam(path);
  const l = NOTICE_PAGES[0];
  return p !== null && l !== undefined && p.path === l.path && p.page === l.page;
}

/**
 * The pages the override may open: the configured list path and the notice detail page, and only when
 * their script and `page=` value are the pinned ones above. Anything else (tender files, login, search
 * forms, another list page set by NOTICE_LIST_PATH...) -> false.
 */
export function noticePages(listPath: string, opts: { lots?: boolean } = {}): (path: string) => boolean {
  const allowed = [pageParam(listPath.replace('{page}', '1')), pageParam(noticeDetailPath('X', '1'))].filter(
    (p): p is { path: string; page: string } =>
      p !== null && p.page !== null && NOTICE_PAGES.some((n) => n.path === p.path && n.page === p.page),
  );
  // The lot page (a plain GET, one page per notice) only when the record allows it (lot_pages).
  const lot = pageParam(noticeLotsPath('X', '1'));
  if (opts.lots && lot !== null && lot.page !== null) allowed.push({ path: lot.path, page: lot.page });
  return (path) => {
    const p = pageParam(path);
    return p !== null && p.page !== null && allowed.some((a) => a.path === p.path && a.page === p.page);
  };
}
