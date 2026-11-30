import './i18n/ns/views';
import {
  accountingDashboard,
  meCompany,
  mePermissions,
  planStatus,
  purchaseOrdersKpis,
  purchaseOrdersList,
  stockReorder,
  type OpInput,
} from '@erp/contract';
import { getAppQueryClient } from './api/app-query';
import { warmOp } from './api/query';
import type { Transport } from './api/transport';
import { APPS, findAction } from './apps/registry';
import { prefetchApp } from './shell/app-screens';

export function preloadRoute(transport: Transport): void {
  const queryClient = getAppQueryClient();
  const route = /^\/a\/([^/]+)\/([^/]+)(?:\/(.*))?\/?$/.exec(window.location.pathname);
  if (!route) return;
  const [, appId, actionId, recordSeg] = route;
  const target = findAction(APPS, appId!, actionId!);
  const hasRecord = Boolean(recordSeg);
  void import('./shell/ActionPage').catch(() => undefined);
  warmOp(queryClient, transport, planStatus, {});
  warmOp(queryClient, transport, mePermissions, {});
  if (!target) return;
  if (!hasRecord && (target.app.id === 'accueil' || target.app.screenLoaders?.[actionId!])) prefetchApp(target.app, actionId!);
  if (!hasRecord && target.action.views[0] === 'list') void import('./views/list/ListView').catch(() => undefined);
  if (target.app.id === 'accueil' && actionId === 'accueil') {
    warmOp(queryClient, transport, accountingDashboard, {});
    warmOp(queryClient, transport, meCompany, {});
  } else if (!hasRecord && target.app.id === 'inventaire' && actionId === 'reassort') {
    warmOp(queryClient, transport, stockReorder, {});
  } else if (!hasRecord && target.app.id === 'achats' && actionId === 'demandes') {
    warmOp(queryClient, transport, purchaseOrdersList, {
      filters: [],
      groupBy: null,
      search: null,
      sort: { field: 'date', dir: 'desc' },
      offset: 0,
      limit: 80,
    } as unknown as OpInput<typeof purchaseOrdersList>);
    warmOp(queryClient, transport, purchaseOrdersKpis, {});
  }
}
