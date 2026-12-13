import { useTranslation } from 'react-i18next';
import { useAction } from '../../shell/ActionPage';
import { useLabel, usePermissions } from '../../shell/context';
import { StatusTabs } from '../../views/StatusTabs';
import { showStubs } from '../../views/replica';

// Reuse the same filter IDs and labels as the advanced search menu.
export function JournalFilters() {
  const a = useAction();
  const label = useLabel();
  const granted = usePermissions();
  const { t } = useTranslation('compta');
  const payments = a.actionId === 'paiements' || a.actionId === 'paiements-fournisseurs';
  const supplier = a.actionId === 'factures-fournisseurs' || a.actionId === 'remboursements';
  const credit = a.actionId === 'avoirs' || a.actionId === 'remboursements';
  const canSeePayments = granted.has(supplier ? 'supplier_payments.view' : 'payments.view');
  if (showStubs()) return null;
  const def = a.action.list!.search;
  const byStatus = supplier ? ['proposed', 'needs_check', 'confirmed', 'rejected'] : ['draft', 'posted', 'cancelled'];
  const ids = payments ? ['recorded', 'deposited', 'cleared', 'bounced']
    : credit || !canSeePayments ? byStatus : ['unpaid', 'overdue', 'paid'];
  const tabs = def.filters.filter(f => ids.includes(f.id) && !f.stub)
    .map(f => ({ id: f.id, label: label(f.labelKey), filters: [f.id] }));
  return <StatusTabs def={def} label={t('journal.filters')}
    tabs={[{ id: 'all', label: t(payments ? 'journal.allPayments' : 'journal.allInvoices'), filters: [] }, ...tabs]} />;
}
