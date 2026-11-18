// Ventes › Commandes › Commandes — kanban (same cards as the Devis kanban, V-01-kanban / G-16): client,
// total TTC, number and order date, activity clock, invoice status pill. Same op, search and paging as the list.
import { i18n } from '../../i18n';
import { formatDateValue } from '../../views/list/widgets';
import { defineKanban } from '../../views/kanban/types';
import { COMMANDES_LIST, INVOICE_STATUS, ORDER_STATUS } from './commandes.list';

export const COMMANDES_KANBAN = defineKanban({
  list: COMMANDES_LIST,
  title: (r) => r.customerName,
  amount: (r) => r.ttcCentimes,
  subtitle: (r) => i18n.t('commandes.kanbanSub', { ns: 'ventes', number: r.displayNumber, date: formatDateValue(r.orderDate) }),
  badge: (r) => (r.status === 'cancelled' ? ORDER_STATUS.cancelled! : (INVOICE_STATUS[r.invoiceStatus] ?? INVOICE_STATUS.nothing_to_invoice!)),
  activity: (r) => r.activityState,
  groupLabelKey: (g, key) => (g === 'status' && key !== null && key in ORDER_STATUS ? ORDER_STATUS[key]!.labelKey : null),
});
