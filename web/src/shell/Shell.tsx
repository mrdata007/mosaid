// The signed-in frame: navbar on top, the routed page below, toasts, and a crash guard per page.
import { ALL_OPS } from '@erp/contract';
import { Link, Outlet, useRouteError } from 'react-router';
import { useTranslation } from 'react-i18next';
import { ErrorBoundary, ErrorState, ToastProvider } from '../views/states/states';
import { PermissionsProvider, usePermissions } from './context';
import { Navbar } from './Navbar';
import './shell.css';

function Frame() {
  const granted = usePermissions();
  return (
    <div id="app" className="o-webclient" data-ops={ALL_OPS.length} data-permissions={granted.size}>
      <Navbar />
      <main className="o-action-manager">
        <ErrorBoundary fallback={(reset) => <ErrorState error={null} onRetry={reset} />}>
          <Outlet />
        </ErrorBoundary>
      </main>
    </div>
  );
}

export function Shell() {
  return (
    <ToastProvider>
      <PermissionsProvider>
        <Frame />
      </PermissionsProvider>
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
