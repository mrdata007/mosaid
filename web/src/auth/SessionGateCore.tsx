// Shows the login screen the session needs, or the app once signed in (with the step-up dialog on top).
import type { QueryClient } from '@tanstack/react-query';
import { lazy, Suspense, type ReactNode } from 'react';
import type { Transport } from '../api/transport';
import { ApiProvider } from '../api/client-context';
import { ChoosePinPage, EnrolPage, LoginPage, LockedPage, NoDevicePage, SessionErrorPage, SessionExpiredPage, SessionLoading } from './pages';
import { SessionProvider, useSession, type SessionCacheHooks } from './session';

const isConsentPath = (pathname: string) => pathname.replace(/\/+$/, '') === '/connecteurs/autoriser';

const StepUpDialog = lazy(() => import('./StepUpDialog').then((m) => ({ default: m.StepUpDialog })));
const FacePickerPage = lazy(() => import('./FacePickerPage').then((m) => ({ default: m.FacePickerPage })));
const PasswordResetPage = lazy(() => import('./PasswordResetPage').then((m) => ({ default: m.PasswordResetPage })));
const RecoveryPage = lazy(() => import('./RecoveryPage').then((m) => ({ default: m.RecoveryPage })));
const ConsentNoDevicePage = lazy(() => import('../connect/ConsentNoDevice').then((m) => ({ default: m.ConsentNoDevicePage })));
const SetupPage = lazy(() => import('./SetupPage').then((m) => ({ default: m.SetupPage })));

function Gate({ children }: { children: ReactNode }) {
  const s = useSession();
  switch (s.view) {
    case 'loading':
      return <SessionLoading />;
    case 'enrol':
      return <EnrolPage />;
    case 'no_device':
      // MCP plan §3.1: a browser that is not enrolled cannot link an assistant (no "ask for a link" here)
      return isConsentPath(window.location.pathname) ? <Suspense fallback={<SessionLoading />}><ConsentNoDevicePage /></Suspense> : <NoDevicePage />;
    case 'setup':
      return <Suspense fallback={<SessionLoading />}><SetupPage /></Suspense>;
    case 'setup_pin':
      return <ChoosePinPage firstSignIn />;
    case 'choose_pin':
      return <ChoosePinPage />;
    case 'login':
      return <LoginPage />;
    case 'shared':
      return <Suspense fallback={<SessionLoading />}><FacePickerPage /></Suspense>;
    case 'expired':
      return <SessionExpiredPage />;
    case 'locked':
      return <LockedPage />;
    case 'error':
      return <SessionErrorPage />;
    case 'recover':
      return <Suspense fallback={<SessionLoading />}><RecoveryPage /></Suspense>;
    case 'reset':
      return <Suspense fallback={<SessionLoading />}><PasswordResetPage /></Suspense>;
    case 'signed_in':
      return (
        <ApiProvider client={s.client}>
          {children}
          {s.stepUpOpen && (
            <Suspense fallback={null}>
              <StepUpDialog />
            </Suspense>
          )}
        </ApiProvider>
      );
  }
}

export function SessionGateCore({
  transport,
  queryClient,
  cache,
  onSignedIn,
  children,
}: {
  transport: Transport;
  queryClient?: QueryClient;
  cache?: SessionCacheHooks;
  onSignedIn?: () => void;
  children: ReactNode;
}) {
  return (
    <SessionProvider transport={transport} queryClient={queryClient} cache={cache} onSignedIn={onSignedIn}>
      <Gate>{children}</Gate>
    </SessionProvider>
  );
}
