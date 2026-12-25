/**
 * 0170 (Ali 2026-11-19): a site person (site codes, no sites.view_all; the server's app.stock_site_scoped
 * from the same codes) reads the stores of its own sites and the depot only, so its totals and "under the
 * minimum" count those stores only: the lists say so. Owner and office roles: no label.
 */
export function isStockSiteScoped(granted: ReadonlySet<string>): boolean {
  return !granted.has('sites.view_all') && (granted.has('sites.view') || granted.has('site_requests.draft') || granted.has('attendance.draft'));
}
