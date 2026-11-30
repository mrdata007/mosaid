import { meCompany } from '@erp/contract';
import { Link } from 'react-router';
import { useOp } from '../../api/query';
import { i18n } from '../../i18n';
import { useAction } from '../../shell/ActionPage';
import { usePermissions } from '../../shell/context';
import { useOpenable } from '../links';

/**
 * 0170 (Ali 2026-11-19): a site person (site codes, no sites.view_all; the server's app.stock_site_scoped
 * from the same codes) reads the stores of its own sites and the depot only, so its totals and "under the
 * minimum" count those stores only: the lists say so. Owner and office roles: no label.
 */
export function isStockSiteScoped(granted: ReadonlySet<string>): boolean {
  return !granted.has('sites.view_all') && (granted.has('sites.view') || granted.has('site_requests.draft') || granted.has('attendance.draft'));
}

export function SiteScopeBanner() {
  const granted = usePermissions();
  const isStock = useAction().actionId === 'stock';
  const company = useOp(meCompany, {}, { enabled: isStock });
  const open = useOpenable();
  const scoped = isStockSiteScoped(granted);
  const quantitiesOnly = isStock && !granted.has('stock_value.view');
  const ttcWarning = isStock && company.data?.isOwner === true && company.data.costBasis === 'ttc' && company.data.costBasisStatus.vatOnSales;
  const settingsPath = ttcWarning ? open('/a/comptabilite/parametres') : null;
  if (!scoped && !quantitiesOnly && !ttcWarning) return null;
  return (
    <>
      {(scoped || quantitiesOnly) && (
        <p className="o-form-banner o-stock-site-scope" role="status" data-tone="info">
          {[scoped && i18n.t('stock.siteScoped', { ns: 'inventaire' }), quantitiesOnly && i18n.t('stock.quantitiesOnly', { ns: 'inventaire' })].filter(Boolean).join(' ')}
        </p>
      )}
      {ttcWarning && (
        <p className="o-form-banner o-stock-ttc-notice" role="status" data-tone="warning">
          <span>{i18n.t('stock.ttcWithVat', { ns: 'inventaire' })}</span>
          {settingsPath && (
            <Link className="o-link" to={settingsPath}>
              {i18n.t('stock.ttcWithVatLink', { ns: 'inventaire' })}
            </Link>
          )}
        </p>
      )}
    </>
  );
}
