import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { I18nextProvider } from 'react-i18next';
import './styles/fonts.css';
import './styles/tokens.css';
import './styles/odoo-metrics.css';
import './styles/brand-map.css';
import './styles/base.css';
import './styles/customer.css';
import './styles/customer-layout.css';
import './styles/customer-motion.css';
import { startAppearance } from './styles/appearance';
import { showStubs } from './views/replica';
import { createQueryClient } from './api/query';
import { cookieTransport } from './api/transport';
import { APPS, findAction } from './apps/registry';
import { prefetchApp } from './shell/app-screens';
import { App } from './App';
import { SessionGate } from './auth/SessionGate';
import { applyDirection, initialLanguage } from './i18n/direction';
import { i18n, setLanguage } from './i18n';
import { applyMoLayer } from './mosaid/layer';

if (!showStubs()) {
  document.documentElement.dataset.customer = '';
  startAppearance();
}

// On a direct dashboard link the static view can download while the session and permissions resolve.
const route = /^\/a\/([^/]+)\/([^/]+)\/?$/.exec(window.location.pathname);
if (route && !showStubs()) {
  const [, appId, actionId] = route;
  const target = findAction(APPS, appId!, actionId!);
  if (target && (target.app.id === 'accueil' || target.app.screenLoaders?.[actionId!])) prefetchApp(target.app, actionId!);
}

const startLang = initialLanguage(window.location.search);
applyDirection(document, window.location.search, startLang);
applyMoLayer(document);

const rootEl = document.getElementById('root');
if (!rootEl) throw new Error('missing #root');
const root = createRoot(rootEl);

function renderApp() {
  root.render(
    <StrictMode>
      <I18nextProvider i18n={i18n}>
        <SessionGate transport={cookieTransport()} queryClient={createQueryClient()}>
          <App />
        </SessionGate>
      </I18nextProvider>
    </StrictMode>,
  );
}

if (startLang === 'ar') {
  void setLanguage('ar', document, window.location.search).finally(renderApp);
} else {
  renderApp();
}
