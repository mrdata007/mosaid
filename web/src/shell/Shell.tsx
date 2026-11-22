// The signed-in frame: the plan strip and the navbar on top, the routed page below, toasts, and a crash
// guard per page. A blocked company (plan.status access = blocked) gets the lock page instead of the frame;
// /abonnement stays reachable (without the navbar, whose reads the API refuses then).
import { lazy, Suspense } from 'react';
import { Link, Outlet, useMatch, useRouteError } from 'react-router';
import { useTranslation } from 'react-i18next';
import { ErrorBoundary, ErrorState, ToastProvider } from '../views/states/states';
import { codeCount, LegacyPermissions, PermissionsProvider, usePermissions } from './context';
import { Navbar } from './Navbar';
import { OwnerNotices } from './OwnerNotices';
import { usePlan } from '../plan/context';
import { LockPage, PlanProvider, PlanStrip, SubscriptionPage } from '../plan/PlanShell';
import { OPS_COUNT } from './ops-count';
import './shell.css';
import './plan.css';

function Frame() {
  const granted = usePermissions();
  return (
    <div id="app" className="o-webclient" data-ops={OPS_COUNT} data-permissions={codeCount(granted)}>
      <PlanStrip />
      <LegacyPermissions>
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
      </LegacyPermissions>
    </div>
  );
}

const LockedGuideLink = lazy(() => import('../onboarding/GuideEntry').then((m) => ({ default: m.LockedGuideLink })));

function PlanGate() {
  const plan = usePlan();
  const offers = useMatch('/abonnement');
  const guide = useMatch('/premiers-pas');
  if (plan?.access === 'blocked') {
    if (offers) return <SubscriptionPage />;
    if (guide) return <main><Outlet /></main>;
    return (
      <LockPage guideLink={
        <ErrorBoundary fallback={() => null}>
          <Suspense fallback={null}><LockedGuideLink /></Suspense>
        </ErrorBoundary>
      } />
    );
  }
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
