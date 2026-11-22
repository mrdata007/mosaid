// The signed-in frame: the plan strip and the navbar on top, the routed page below, toasts, and a crash
// guard per page. A blocked company (plan.status access = blocked) gets the lock page instead of the frame;
// /abonnement stays reachable (without the navbar, whose reads the API refuses then).
import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { Link, Outlet, useLocation, useMatch, useRouteError } from 'react-router';
import { useTranslation } from 'react-i18next';
import { ErrorBoundary, ErrorState, ToastProvider } from '../views/states/states';
import { showStubs } from '../views/replica';
import { codeCount, LegacyPermissions, PermissionsProvider, usePermissions } from './context';
import { Navbar } from './Navbar';
import { OwnerNotices } from './OwnerNotices';
import { usePlan } from '../plan/context';
import { LockPage, PlanProvider, PlanStrip, SubscriptionPage } from '../plan/PlanShell';
import './shell.css';
import './plan.css';

function RoutedContent() {
  const { pathname, search } = useLocation();
  const params = new URLSearchParams(search);
  const view = params.get('view');
  const importJob = params.get('import');
  const check = pathname.startsWith('/a/verification/') ? params.get('c') : null;
  const outlet = useRef<HTMLDivElement>(null);

  useLayoutEffect(() => {
    const content = outlet.current;
    if (!content) return;
    if (content.hasAttribute('data-enter')) {
      // Back or another view switch can interrupt an entrance on the same DOM node.
      // Let CSS cancel the old animation before starting the next one.
      content.removeAttribute('data-enter');
      content.getAnimations?.({ subtree: true });
    }
    content.setAttribute('data-enter', '');
  }, [pathname, view, importJob, check]);

  // The first visible view after Suspense consumes the entrance. The outlet stays mounted
  // so editing, filtering and query refreshes preserve component state and scroll.
  return (
    <div
      ref={outlet}
      className="mo-route-content"
      onAnimationEnd={(event) => {
        if (event.animationName === 'mo-screen-enter' && event.target instanceof Element && event.target.parentElement === event.currentTarget) {
          event.currentTarget.removeAttribute('data-enter');
        }
      }}
    >
      <Outlet />
    </div>
  );
}

function Frame() {
  const granted = usePermissions();
  // data-ops: the contract is linked (smoke e2e). The full op list loads after the frame, not in the first load.
  const [ops, setOps] = useState<number>();
  useEffect(() => {
    void import('./ops-count').then((m) => setOps(m.OPS_COUNT));
  }, []);
  return (
    <div id="app" className="o-webclient" data-ops={ops} data-permissions={codeCount(granted)}>
      <PlanStrip />
      <LegacyPermissions>
        <Navbar />
        <main className="o-action-manager">
          {/* 0194: owner / admins only (who holds an admin role; the owner who has not activated his seat) */}
          <ErrorBoundary fallback={() => null}>
            <OwnerNotices />
          </ErrorBoundary>
          <ErrorBoundary fallback={(reset) => <ErrorState error={null} onRetry={reset} />}>
            {showStubs() ? <Outlet /> : <RoutedContent />}
          </ErrorBoundary>
        </main>
      </LegacyPermissions>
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
