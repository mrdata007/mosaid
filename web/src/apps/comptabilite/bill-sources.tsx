import { useTranslation } from 'react-i18next';
import { Link } from 'react-router';
import { usePermissions, useShellConfig } from '../../shell/context';
import { grantedRecordPath } from '../record-links';
import type { Bill } from './fournisseurs';
import './bill-sources.css';

export function BillSources({ rec }: { rec: Bill }) {
  const { t } = useTranslation('compta');
  const { apps } = useShellConfig();
  const granted = usePermissions();
  // Several lines may share one receipt. A single order may have several receipts.
  const links = new Map<string, { kind: 'purchase_order' | 'receipt'; number: string | null }>();
  function add(kind: 'purchase_order' | 'receipt', id?: string | null, number?: string | null) {
    if (!id) return;
    const path = grantedRecordPath(apps, granted, kind, id);
    if (path) links.set(path, { kind, number: number ?? null });
  }
  for (const line of rec.lines) {
    add('purchase_order', line.purchaseOrderId, line.purchaseOrderNumber);
    add('receipt', line.receiptId, line.receiptNumber);
  }
  if (!links.size) return null;
  return (
    <nav className="bill-sources" aria-label={t('bills.sources.label')}>
      {[...links].map(([path, { kind, number }]) => (
        <Link className="o-btn o-btn--secondary" key={path} to={path}>
          {kind === 'purchase_order' ? t('bills.sources.order') : t('bills.sources.receipt')}
          {number && <bdi dir="ltr">{number}</bdi>}
        </Link>
      ))}
    </nav>
  );
}
