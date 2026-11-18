// The signed-in frame: the plan strip and the navbar on top, the routed page below, toasts, and a crash
// guard per page. A blocked company (plan.status access = blocked) gets the lock page instead of the frame;
// /abonnement stays reachable (without the navbar, whose reads the API refuses then).
import { ALL_OPS } from '@erp/contract';
import { Link, Outlet, useMatch, useRouteError } from 'react-router';
import { useTranslation } from 'react-i18next';
import { ErrorBoundary, ErrorState, ToastProvider } from '../views/states/states';
import { PermissionsProvider, usePermissions } from './context';
import { Navbar } from './Navbar';
import { usePlan } from '../plan/context';
import { LockPage, PlanProvider, PlanStrip, SubscriptionPage } from '../plan/PlanShell';
import './shell.css';
import './plan.css';

function Frame() {
  const granted = usePermissions();
  return (
    <div id="app" className="o-webclient" data-ops={ALL_OPS.length} data-permissions={granted.size}>
      <PlanStrip />
      <Navbar />
      <main className="o-action-manager">
        <ErrorBoundary fallback={(reset) => <ErrorState error={null} onRetry={reset} />}>
          <Outlet />
        </ErrorBoundary>
      </main>
    </div>
  );
}

function PlanGate() {
  const plan = usePlan();
  const offers = useMatch('/abonnement');
  if (plan?.access === 'blocked') return offers ? <SubscriptionPage /> : <LockPage />;
  return (
    <PermissionsProvider>
      <Frame />
    </PermissionsProvider>
  );
}

export function Shell() {
  return (
    <ToastProvider>
      <PlanProvider>
        <PlanGate />
      </PlanProvider>
    </ToastProvider>
  );
}

/** Router-level error (a loader / render error outside a page): error state + way home. */
export function RouteError() {
  const { t } = useTranslation('shell');
  const error = useRouteError();
  return (
    <main className="o-action-manager">
      <ErrorState error={error} />
      <p className="o-state">
        <Link to="/">{t('backHome')}</Link>
      </p>
    </main>
  );
}
