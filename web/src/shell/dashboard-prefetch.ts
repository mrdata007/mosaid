import { accountingDashboard, planSummary } from '@erp/contract';
import type { QueryClient } from '@tanstack/react-query';
import type { ApiClient } from '../api/client';
import { opKey } from '../api/query';
import { DASHBOARD_CODES } from '../apps/accueil/logic';
import { firstAction, type AppDef } from '../apps/registry';

export function warmDashboardReads(client: ApiClient, queries: QueryClient, apps: AppDef[], granted: ReadonlySet<string>) {
  const options = { staleTime: 30_000, retry: false };
  if (apps.some((app) => app.id === 'accueil' || app.id === 'comptabilite') && DASHBOARD_CODES.some((code) => granted.has(code))) {
    void queries.prefetchQuery({ ...options, queryKey: opKey(accountingDashboard, {}), queryFn: () => client.callOp(accountingDashboard, {}) });
  }
  if (apps.some((app) => app.id === 'parametres' && app.screenLoaders?.general && firstAction(app, granted) === 'general')) {
    void queries.prefetchQuery({ ...options, queryKey: opKey(planSummary, {}), queryFn: () => client.callOp(planSummary, {}) });
  }
}
