// Shows the login screen the session needs, or the app once signed in (with the step-up dialog on top).
import { QueryClientProvider, type QueryClient } from '@tanstack/react-query';
import { lazy, Suspense, type ReactNode } from 'react';
import type { Transport } from '../api/transport';
import { ApiProvider } from '../api/query';
import { FacePickerPage } from './FacePickerPage';
import { RecoveryPage } from './RecoveryPage';
import { ConsentNoDevicePage, isConsentPath } from '../connect/ConsentNoDevice';
import { ChoosePinPage, EnrolPage, LoginPage, LockedPage, NoDevicePage, SessionErrorPage, SessionExpiredPage, SessionLoading } from './pages';
import { SessionProvider, useSession } from './session';
import { SetupPage } from './SetupPageLazy';
import { StepUpDialog } from './StepUpDialog';
import { TermsGate } from '../terms/TermsGate';

// the e-mailed activation link, used once per account: its own chunk (bundle budget)
const ActivatePage = lazy(() => import('./ActivatePage').then((m) => ({ default: m.ActivatePage })));
// a forgotten password, rarely opened: its own chunk too
const PasswordResetPage = lazy(() => import('./PasswordResetPage').then((m) => ({ default: m.PasswordResetPage })));

function Gate({ children }: { children: ReactNode }) {
  const s = useSession();
  switch (s.view) {
    case 'loading':
      return <SessionLoading />;
    case 'enrol':
      return <EnrolPage />;
    case 'activate':
      return (
        <Suspense fallback={<SessionLoading />}>
          <ActivatePage />
        </Suspense>
      );
    case 'no_device':
      // MCP plan §3.1: a browser that is not enrolled cannot link an assistant (no "ask for a link" here)
      return isConsentPath(window.location.pathname) ? <ConsentNoDevicePage /> : <NoDevicePage />;
    case 'setup':
      return <SetupPage />;
    case 'setup_pin':
      return <ChoosePinPage firstSignIn />;
    case 'choose_pin':
      return <ChoosePinPage />;
    case 'login':
      return <LoginPage />;
    case 'shared':
      return <FacePickerPage />;
    case 'expired':
      return <SessionExpiredPage />;
    case 'locked':
      return <LockedPage />;
    case 'error':
      return <SessionErrorPage />;
    case 'recover':
      return <RecoveryPage />;
    case 'reset':
      return (
        <Suspense fallback={<SessionLoading />}>
          <PasswordResetPage />
        </Suspense>
      );
    case 'signed_in':
      return (
        <ApiProvider client={s.client}>
          {/* 1130: the documents this person still has to accept, before the app opens */}
          <TermsGate>{children}</TermsGate>
          {s.stepUpOpen && <StepUpDialog />}
        </ApiProvider>
      );
  }
}

export function SessionGate({ transport, queryClient, children }: { transport: Transport; queryClient: QueryClient; children: ReactNode }) {
  return (
    <QueryClientProvider client={queryClient}>
      <SessionProvider transport={transport} queryClient={queryClient}>
        <Gate>{children}</Gate>
      </SessionProvider>
    </QueryClientProvider>
  );
}
