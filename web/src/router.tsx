// Routes (plan W6): / home grid, /a/:app/:action, /a/:app/:action/:recordId, /profil (0194: own e-mail and password), /abonnement (plan 4b: the
// offers page, also open to a blocked company), /connecteurs/autoriser (MCP: AI connector consent); anything else -> home.
// React Router 8, data mode, client only. View state is in the query string (views/url-state.ts).
import { lazy, Suspense } from 'react';
import { createBrowserRouter, Navigate, type RouteObject } from 'react-router';
import { SessionLoading } from './auth/pages';
import { ActionPage } from './shell/ActionPage';
import { HomeGrid } from './shell/HomeGrid';
import { HomeStart } from './apps/accueil/start';
import { RouteError, Shell } from './shell/Shell';
import { SubscriptionPage } from './plan/PlanShell';
import { CONSENT_PATH } from './connect/ConsentNoDevice';

// MCP plan §3.1: the AI connector's consent page, its own chunk, outside the shell (no navbar, no plan gate)
const ConsentPage = lazy(() => import('./connect/ConsentPage').then((m) => ({ default: m.ConsentPage })));
// 0194: "Mon profil" (own e-mail, password), its own chunk
const ProfilePage = lazy(() => import('./shell/ProfilePage').then((m) => ({ default: m.ProfilePage })));

export function appRoutes(): RouteObject[] {
  return [
    {
      path: CONSENT_PATH,
      element: (
        <Suspense fallback={<SessionLoading />}>
          <ConsentPage />
        </Suspense>
      ),
      errorElement: <RouteError />,
    },
    {
      path: '/',
      element: <Shell />,
      errorElement: <RouteError />,
      children: [
        // Accueil for a person who chose it (apps/accueil/start.tsx), else the app grid
        { index: true, element: <HomeStart /> },
        { path: 'apps', element: <HomeGrid /> },
        { path: 'a/:app/:action', element: <ActionPage /> },
        { path: 'a/:app/:action/:recordId', element: <ActionPage /> },
        // J12: the document as the customer would see it, inside the app only (no public link)
        { path: 'a/:app/:action/:recordId/apercu', element: <ActionPage sub="preview" /> },
        { path: 'abonnement', element: <SubscriptionPage /> },
        {
          path: 'profil',
          element: (
            <Suspense fallback={<SessionLoading />}>
              <ProfilePage />
            </Suspense>
          ),
        },
        { path: '*', element: <Navigate to="/" replace /> },
      ],
    },
  ];
}

export function createAppRouter() {
  return createBrowserRouter(appRoutes());
}
