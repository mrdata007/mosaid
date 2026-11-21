import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { I18nextProvider } from 'react-i18next';
import './styles/fonts.css';
import './styles/tokens.css';
import './styles/odoo-metrics.css';
import './styles/brand-map.css';
import './styles/base.css';
import { createQueryClient } from './api/query';
import { cookieTransport } from './api/transport';
import { App } from './App';
import { SessionGate } from './auth/SessionGate';
import { applyDirection } from './i18n/direction';
import { i18n } from './i18n';
import { applyTheme } from './lib/theme';
import { applyMoLayer } from './mosaid/layer';

applyDirection(document, window.location.search);
applyTheme(document);
applyMoLayer(document);

const root = document.getElementById('root');
if (!root) throw new Error('missing #root');
createRoot(root).render(
  <StrictMode>
    <I18nextProvider i18n={i18n}>
      <SessionGate transport={cookieTransport()} queryClient={createQueryClient()}>
        <App />
      </SessionGate>
    </I18nextProvider>
  </StrictMode>,
);
