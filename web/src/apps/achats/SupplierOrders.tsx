import { purchaseOrdersList, type suppliersList } from '@erp/contract';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Link } from 'react-router';
import { useOp } from '../../api/query';
import { usePermissions } from '../../shell/context';
import { Pager } from '../../views/Pager';
import type { RowOf } from '../../views/list/types';
import { ErrorState, Loading } from '../../views/states/states';
import { poNumber } from './commandes.list';

/** Use the supplier id, since a text search can include other suppliers with similar names. */
export function SupplierOrders({ rec }: { rec: RowOf<typeof suppliersList> }) {
  const { t } = useTranslation('achats');
  const rights = usePermissions();
  const allowed = rights.has('purchases.view');
  const [open, setOpen] = useState(false);
  const [page, setPage] = useState(1);
  const q = useOp(purchaseOrdersList, {
    filters: ['sent'], groupBy: 'supplier', groupKey: { value: rec.id }, search: null,
    offset: (page - 1) * 10, limit: 10, sort: { field: 'date', dir: 'desc' },
  }, { enabled: allowed && open });
  if (!allowed) return null;
  return <details className="o-partner-extra" onToggle={e => setOpen(e.currentTarget.open)}>
    <summary>{q.data ? t('orderCount', { n: q.data.total }) : t('openOrders')}</summary>
    {open && (q.isPending ? <Loading rows={1} /> : q.isError ? <ErrorState error={q.error} onRetry={() => void q.refetch()} /> : <>
      {q.data.rows.map(r => <Link key={r.id} to={`/a/achats/bons/${r.id}`}><bdi>{poNumber(r)}</bdi></Link>)}
      {q.data.total > 10 && <Pager page={page} pageSize={10} total={q.data.total} onPage={setPage} />}
    </>)}
  </details>;
}
