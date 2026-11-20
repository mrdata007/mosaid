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
import { noticeDetailPath } from './config.js';

export const OVERRIDE_SCOPE = 'public tender notices';

export interface RobotsOverride {
  granted_by: string;
  /** YYYY-MM-DD */
  date: string;
  scope: typeof OVERRIDE_SCOPE;
  /** Where the written proof is (or will be) kept. */
  proof: string;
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
    !text(o.proof, 500)
  ) {
    throw new Error('config_invalid: NOTICE_ROBOTS_OVERRIDE (needs granted_by, date YYYY-MM-DD, scope "public tender notices", proof)');
  }
  return { granted_by: o.granted_by as string, date: o.date, scope: OVERRIDE_SCOPE, proof: o.proof as string };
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
  return `robots.txt override ON: granted by ${o.granted_by} on ${o.date}, scope "${o.scope}", proof: ${o.proof}`;
}

const pageParam = (pathOrUrl: string): { path: string; page: string | null } | null => {
  try {
    const u = new URL(pathOrUrl, 'https://x.invalid');
    return { path: u.pathname, page: u.searchParams.get('page') };
  } catch {
    return null;
  }
};

/**
 * The pages the override may open: the same script and `page=` value as the configured list path, or as
 * the notice detail page. Anything else (tender files, login, search forms...) -> false.
 */
export function noticePages(listPath: string): (path: string) => boolean {
  const allowed = [pageParam(listPath.replace('{page}', '1')), pageParam(noticeDetailPath('X', '1'))].filter(
    (p): p is { path: string; page: string } => p !== null && p.page !== null,
  );
  return (path) => {
    const p = pageParam(path);
    return p !== null && p.page !== null && allowed.some((a) => a.path === p.path && a.page === p.page);
  };
}
