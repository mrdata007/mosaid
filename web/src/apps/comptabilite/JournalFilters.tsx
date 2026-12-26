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
  const invoiceIds = credit || !canSeePayments ? byStatus : ['unpaid', 'overdue', 'paid'];
  // StatusTabs replaces only the filters it displays. Include the entire
  // payment status group so a previous status cannot survive beside a new one.
  const statusGroup = def.filters.find(f => f.id === 'cleared')?.group;
  const tabs = def.filters.filter(f => !f.stub && (payments ? f.group === statusGroup : invoiceIds.includes(f.id)))
    .map(f => ({ id: f.id, label: label(f.labelKey), filters: [f.id] }));
  return <StatusTabs def={def} label={t('journal.filters')}
    tabs={[{ id: 'all', label: t(payments ? 'journal.allPayments' : credit ? 'journal.allCredits' : 'journal.allInvoices'), filters: [] }, ...tabs]} />;
}
