// The signed-in frame: the plan strip and the navbar on top, the routed page below, toasts, and a crash
// guard per page. A blocked company (plan.status access = blocked) gets the lock page instead of the frame;
// /abonnement stays reachable (without the navbar, whose reads the API refuses then).
import { useEffect, useState } from 'react';
import { Link, Outlet, useMatch, useRouteError } from 'react-router';
import { useTranslation } from 'react-i18next';
import { ErrorBoundary, ErrorState, ToastProvider } from '../views/states/states';
import { PermissionsProvider, usePermissions } from './context';
import { Navbar } from './Navbar';
import { OwnerNotices } from './OwnerNotices';
import { SaidChatMount } from './SaidChatMount';
import { usePlan } from '../plan/context';
import { LockPage, PlanProvider, PlanStrip, SubscriptionPage } from '../plan/PlanShell';
import './shell.css';
import './plan.css';

function Frame() {
  const granted = usePermissions();
  // data-ops: the contract is linked (smoke e2e). The full op list loads after the frame, not in the first load.
  const [ops, setOps] = useState<number>();
  useEffect(() => {
    void import('./ops-count').then((m) => setOps(m.OPS_COUNT));
  }, []);
  return (
    <div id="app" className="o-webclient" data-ops={ops} data-permissions={granted.size}>
      <PlanStrip />
      <Navbar />
      <main className="o-action-manager">
        {/* 0194: owner / admins only (who holds an admin role; the owner who has not activated his seat) */}
        <ErrorBoundary fallback={() => null}>
          <OwnerNotices />
        </ErrorBoundary>
        <ErrorBoundary fallback={(reset) => <ErrorState error={null} onRetry={reset} />}>
          <Outlet />
        </ErrorBoundary>
      </main>
      <ErrorBoundary fallback={() => null}>
        <SaidChatMount />
      </ErrorBoundary>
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
