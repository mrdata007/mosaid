// The admin dashboard (plan D4): the session decides the screen (login, forced passphrase change, shell);
// the shell holds the six menus. The step-up dialog sits above everything (opened by api.write()).
import type { ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { Navigate, Route, Routes } from 'react-router';
import { ErrorState, Loading, ToastProvider } from '../views/states/states';
import { AuditPage } from './audit/AuditPage';
import { ChangePasswordPage, LoginPage } from './LoginPage';
import { useAdminSession } from './session';
import { AdminShell, PlaceholderPage } from './Shell';
import { StaffPage } from './staff/StaffPage';
import { StepUp } from './StepUp';

function Gate({ children }: { children: ReactNode }) {
  const { t } = useTranslation('admin');
  const s = useAdminSession();
  if (s.view === 'loading') return <Loading />;
  if (s.view === 'error') return <ErrorState error={null} message={t('error.generic')} onRetry={() => void s.refresh()} />;
  if (s.view === 'login') return <LoginPage />;
  if (s.view === 'change_password') return <ChangePasswordPage />;
  return <>{children}</>;
}

export function AdminRoutes() {
  const { t } = useTranslation('admin');
  return (
    <Routes>
      <Route path="/entreprises" element={<PlaceholderPage title={t('menu.companies')} />} />
      <Route path="/demandes" element={<PlaceholderPage title={t('menu.demo')} />} />
      <Route path="/ia" element={<PlaceholderPage title={t('menu.ai')} />} />
      <Route path="/sante" element={<PlaceholderPage title={t('menu.health')} />} />
      <Route path="/journal" element={<AuditPage />} />
      <Route path="/equipe" element={<StaffPage />} />
      <Route path="*" element={<Navigate to="/entreprises" replace />} />
    </Routes>
  );
}

/** Inside AdminSessionProvider and a router. */
export function AdminApp() {
  return (
    <ToastProvider>
      <Gate>
        <AdminShell>
          <AdminRoutes />
        </AdminShell>
      </Gate>
      <StepUp />
    </ToastProvider>
  );
}
