// The admin dashboard (plan D4): the session decides the screen (login, forced password change, shell);
// the shell holds the six menus. Writes ask a reason only (D1-bis: no code, no step-up).
import type { ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { Navigate, Route, Routes } from 'react-router';
import { ErrorState, Loading, ToastProvider } from '../views/states/states';
import { AiCompanyPage } from './ai/AiCompanyPage';
import { AiUsagePage } from './ai/AiUsagePage';
import { AuditPage } from './audit/AuditPage';
import { CompaniesPage } from './companies/CompaniesPage';
import { CompanyPage } from './companies/CompanyPage';
import { DemoPage } from './demo/DemoPage';
import { HealthPage } from './health/HealthPage';
import { ChangePasswordPage, LoginPage } from './LoginPage';
import { PaymentPage } from './payment/PaymentPage';
import { useAdminSession } from './session';
import { AdminShell } from './Shell';
import { StaffPage } from './staff/StaffPage';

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
  return (
    <Routes>
      <Route path="/entreprises" element={<CompaniesPage />} />
      <Route path="/entreprises/:id" element={<CompanyPage />} />
      <Route path="/demandes" element={<DemoPage />} />
      <Route path="/ia" element={<AiUsagePage />} />
      <Route path="/ia/:id" element={<AiCompanyPage />} />
      <Route path="/sante" element={<HealthPage />} />
      <Route path="/journal" element={<AuditPage />} />
      <Route path="/equipe" element={<StaffPage />} />
      <Route path="/paiement" element={<PaymentPage />} />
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
    </ToastProvider>
  );
}
