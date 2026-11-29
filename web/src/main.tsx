import { lazy, StrictMode, Suspense } from 'react';
import { createRoot } from 'react-dom/client';
import { I18nextProvider } from 'react-i18next';
import './styles/tokens.css';
import './styles/brand-map.css';
import './styles/base.css';
import { startAppearance } from './styles/appearance';
import { showStubs } from './views/replica';
import { cookieTransport } from './api/transport';
import { SessionLoading } from './auth/pages';
import { primeBootSession } from './auth/session-boot';
import { SessionGateCore } from './auth/SessionGateCore';
import type { SessionCacheHooks } from './auth/session';
import { hasEnrolHash } from './auth/web-api';
import { applyDirection, initialLanguage } from './i18n/direction';
import { i18n, setLanguage } from './i18n';
import { applyMoLayer } from './mosaid/layer';

let appCache: SessionCacheHooks | null = null;
const loadApp = () => import('./App');
const App = lazy(() =>
  loadApp().then((m) => {
    appCache = m.appCacheHooks;
    return { default: m.App };
  }),
);
const cacheHooks: SessionCacheHooks = {
  clear: () => appCache?.clear(),
  invalidatePlan: () => appCache?.invalidatePlan(),
};

if (!showStubs()) {
  document.documentElement.dataset.customer = '';
  startAppearance();
}

const transport = cookieTransport();

if (!hasEnrolHash(window.location.hash)) {
  primeBootSession(transport);
}

// On a direct dashboard link, preload the signed-in shell, view engine, screens chunk, and primary ops
// in parallel with /v1/web/session without pulling @erp/contract, @tanstack/react-query, or APPS into Phone login ('/').
if (window.location.pathname.startsWith('/a/') && !showStubs() && !hasEnrolHash(window.location.hash)) {
  void loadApp().then((m) => {
    appCache = m.appCacheHooks;
  }).catch(() => undefined);
  void import('./preload-route').then((m) => m.preloadRoute(transport)).catch(() => undefined);
}

const startLang = initialLanguage(window.location.search);
applyDirection(document, window.location.search, startLang);
applyMoLayer(document);

const rootEl = document.getElementById('root');
if (!rootEl) throw new Error('missing #root');
const root = createRoot(rootEl);

const onSignedIn = () => {
  if (showStubs()) return;
  void import('./auth/warm-signed-in').then((m) => m.warmSignedIn(undefined, transport)).catch(() => undefined);
};

function renderApp() {
  root.render(
    <StrictMode>
      <I18nextProvider i18n={i18n}>
        <SessionGateCore transport={transport} cache={cacheHooks} onSignedIn={onSignedIn}>
          <Suspense fallback={<SessionLoading />}>
            <App />
          </Suspense>
        </SessionGateCore>
      </I18nextProvider>
    </StrictMode>,
  );
}

if (startLang === 'ar') {
  void setLanguage('ar', document, window.location.search).finally(renderApp);
} else {
  renderApp();
}
