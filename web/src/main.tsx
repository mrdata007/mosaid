import './zod-init';
import { lazy, StrictMode, Suspense } from 'react';
import { createRoot } from 'react-dom/client';
import { I18nextProvider } from 'react-i18next';
import './styles/customer-fonts.css';
import './styles/tokens.css';
import './styles/odoo-metrics.css';
import './styles/brand-map.css';
import './styles/base.css';
import './styles/dropdowns.css';
import './styles/customer.css';
import './styles/customer-layout.css';
import './styles/customer-motion.css';
import './styles/table-fit.css';
import { startAppearance } from './styles/appearance';
import { preloadArabicFonts } from './styles/preload-ar-font';
import { showStubs } from './views/replica';
import { createQueryClient } from './api/query';
import { cookieTransport } from './api/transport';
import { APPS, findAction } from './apps/registry';
import { prefetchApp } from './shell/app-screens';
import { App } from './App';
import { SessionGate } from './auth/SessionGate';
import { applyDirection, initialLanguage, languageFromSearch } from './i18n/direction';
import { i18n, setLanguage, withArabic } from './i18n';
import { applyMoLayer } from './mosaid/layer';
import { guardOpenSelectKeys } from './lib/open-select-keys';
import { captureInstallPrompt } from './pwa/install';

document.documentElement.dataset.started = ''; // the app's files came: public/recover.js has nothing to do
guardOpenSelectKeys();
if (!showStubs()) {
  document.documentElement.dataset.customer = '';
  startAppearance();
  captureInstallPrompt(); // the browser's install prompt can fire before the install guide is opened
  // Explanations and warnings fold behind a small mark; loaded on its own so the first screen is not heavier.
  // The « written » build of the screen tests leaves them written out, so the tests read the screens
  // (a test that wants the marks there sets window.mosaidNotes = 'fold' before the app starts).
  if (import.meta.env.MODE !== 'written' || (window as { mosaidNotes?: string }).mosaidNotes === 'fold') {
    void import('./notes/fold-notes').then((m) => m.startFoldingNotes(i18n));
  }
}

// On a direct dashboard link the static view can download while the session and permissions resolve.
const route = /^\/a\/([^/]+)\/([^/]+)\/?$/.exec(window.location.pathname);
if (route && !showStubs()) {
  const [, appId, actionId] = route;
  const target = findAction(APPS, appId!, actionId!);
  if (target && (target.app.id === 'accueil' || target.app.screenLoaders?.[actionId!])) prefetchApp(target.app, actionId!);
}

const startLang = initialLanguage(window.location.search);
const previewLang = languageFromSearch(window.location.search);
if (startLang === 'ar') preloadArabicFonts(document);
applyDirection(document, window.location.search, startLang);
applyMoLayer(document);

const rootEl = document.getElementById('root');
if (!rootEl) throw new Error('missing #root');
const root = createRoot(rootEl);

// W5-5c: Public upload page (/d/<token>), rendered outside SessionGate with no auth required.
const PublicUploadPage = lazy(() => withArabic(import('./apps/inbox/PublicUploadPage')).then((m) => ({ default: m.PublicUploadPage })));
const publicUploadMatch = /^\/d\/([^/]+)\/?$/.exec(window.location.pathname);

function renderApp() {
  if (publicUploadMatch) {
    const token = decodeURIComponent(publicUploadMatch[1]!);
    root.render(
      <StrictMode>
        <I18nextProvider i18n={i18n}>
          <Suspense fallback={null}>
            <PublicUploadPage token={token} />
          </Suspense>
        </I18nextProvider>
      </StrictMode>,
    );
    return;
  }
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
  // Keep URL ?lang=ar preview temporary so subsequent unqualified routes restore the user's saved preference.
  void setLanguage('ar', document, window.location.search, { persist: !previewLang }).finally(renderApp);
} else {
  renderApp();
}
