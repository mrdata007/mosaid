// Ventes › Commandes › Devis — kanban (catalogue V-01-kanban, G-16): client name, total TTC, number and
// date, activity clock (the row's activityState), status pill. Same op, search and paging as the list
// (devis.list.ts). The grouped columns' progress bar stays a stub (per-group counts: verdict §5 d).
import { i18n } from '../../i18n';
import { formatDateValue } from '../../views/list/widgets';
import { defineKanban } from '../../views/kanban/types';
import { DEVIS_LIST, DEVIS_STATUS } from './devis.list';
import { listNumber } from './display-number';

export const DEVIS_KANBAN = defineKanban({
  list: DEVIS_LIST,
  title: (r) => r.customerName,
  amount: (r) => r.ttcCentimes,
  // reference: "S00974 16/11/2026 16:31:42" (order date and time); a draft has no quote date: its creation time
  subtitle: (r) => i18n.t('devis.kanbanSub', { ns: 'ventes', number: listNumber(r), date: formatDateValue(r.quoteDate ?? r.createdAt) }),
  badge: (r) => DEVIS_STATUS[r.status] ?? { tone: 'neutral', s: 'draft', labelKey: 'ventes:devis.status.draft' },
  activity: (r) => r.activityState,
  groupLabelKey: (g, key) => (g === 'status' && key !== null && key in DEVIS_STATUS ? DEVIS_STATUS[key]!.labelKey : null),
});
