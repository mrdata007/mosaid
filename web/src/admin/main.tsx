// Entry of the admin dashboard (web/admin.html, built by vite.admin.config.ts to dist-admin; plan D4).
// Its own i18n instance, session and API client: nothing of the customer app's session, router or API.
import '../zod-init';
import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { I18nextProvider } from 'react-i18next';
import { BrowserRouter } from 'react-router';
import '../styles/fonts.css';
import '../styles/tokens.css';
import '../styles/odoo-metrics.css';
import '../styles/brand-map.css';
import '../styles/base.css';
import '../styles/dropdowns.css';
import '../shell/shell.css';
import '../views/list/list.css';
import '../views/form/form.css';
import './admin.css';
import { AdminApp } from './AdminApp';
import { adminI18n } from './i18n';
import { AdminSessionProvider } from './session';
import { guardOpenSelectKeys } from '../lib/open-select-keys';

guardOpenSelectKeys();
const root = document.getElementById('root');
if (!root) throw new Error('missing #root');
createRoot(root).render(
  <StrictMode>
    <I18nextProvider i18n={adminI18n}>
      <BrowserRouter>
        <AdminSessionProvider>
          <AdminApp />
        </AdminSessionProvider>
      </BrowserRouter>
    </I18nextProvider>
  </StrictMode>,
);
