// Status chips of Devis (A5) and Factures clients (C2). No count op exists for either list: chips without counts.
// Not drawn in the replica build (it must match the reference).
import { useTranslation } from 'react-i18next';
import { usePermissions } from '../../shell/context';
import { JournalFilters } from '../comptabilite/JournalFilters';
import { StatusTabs, type StatusTab } from '../../views/StatusTabs';
import { showStubs } from '../../views/replica';
import { DEVIS_LIST } from './devis.list';
import { FACTURES_LIST } from './factures.list';

export const DEVIS_TABS = [
  { id: 'all', filters: [] },
  { id: 'draft', filters: ['draft'] },
  { id: 'sent', filters: ['sent'] },
  { id: 'accepted', filters: ['accepted'] },
  { id: 'closed', filters: ['refused', 'expired'] },
] as const;

export const FACTURES_TABS = [
  { id: 'all', filters: [] },
  { id: 'draft', filters: ['draft'] },
  { id: 'unpaid', filters: ['unpaid'] },
  { id: 'overdue', filters: ['overdue'] },
  { id: 'paid', filters: ['paid'] },
] as const;

type Defs = readonly { id: string; filters: readonly string[] }[];

function useTabs(defs: Defs, ns: 'devis' | 'factures'): StatusTab[] {
  const { t } = useTranslation('ventes');
  return defs.map((d) => ({ id: d.id, filters: [...d.filters], label: t(`${ns}.tabs.${d.id}` as never) }));
}

export function DevisTabs() {
  const { t } = useTranslation('ventes');
  const tabs = useTabs(DEVIS_TABS, 'devis');
  if (showStubs()) return null;
  return <StatusTabs def={DEVIS_LIST.search} tabs={tabs} label={t('devis.tabs.label' as never)} />;
}

export function FacturesTabs() {
  const { t } = useTranslation('ventes');
  const tabs = useTabs(FACTURES_TABS, 'factures');
  const payments = usePermissions().has('payments.view');
  if (showStubs()) return null;
  // without the right to see payments, the tabs are the invoice's own states
  if (!payments) return <JournalFilters />;
  return <StatusTabs def={FACTURES_LIST.search} tabs={tabs} label={t('factures.tabs.label' as never)} />;
}
