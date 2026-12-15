import { invoicesList, type customersList } from '@erp/contract';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Link } from 'react-router';
import { useOp } from '../../api/query';
import { Money } from '../../i18n/Money';
import { usePermissions } from '../../shell/context';
import type { RowOf } from '../../views/list/types';
import { ErrorState, Loading } from '../../views/states/states';

/** Read only the requested customer's server total. Never query a list of balances in the background. */
export function CustomerBalance({ rec }: { rec: RowOf<typeof customersList> }) {
  const { t } = useTranslation('compta');
  const rights = usePermissions();
  const [open, setOpen] = useState(false);
  const allowed = rights.has('payments.view');
  const amounts = allowed && rights.has('sales.view');
  const q = useOp(invoicesList, {
    filters: ['invoices', 'unpaid'], search: { field: 'customerId', text: rec.id },
    sort: { field: 'date', dir: 'desc' }, groupBy: null, groupKey: null, offset: 0, limit: 1,
  }, { enabled: amounts && open });
  if (!allowed) return null;
  const due = q.data?.totals?.openCentimes;
  const link = <Link to={`/a/comptabilite/releve-client?customer=${encodeURIComponent(rec.id)}`}>{t('menu.releve-client')}</Link>;
  if (!amounts) return link;
  return <details className="o-partner-extra" onToggle={e => setOpen(e.currentTarget.open)}>
    <summary>{t('accountSummary')}</summary>
    {open && (q.isPending ? <Loading rows={1} /> : q.isError ? <ErrorState error={q.error} onRetry={() => void q.refetch()} /> :
      <strong>{t('outstandingNow')} {due == null ? '—' : <Money centimes={due} />}</strong>)}
    {link}
  </details>;
}
