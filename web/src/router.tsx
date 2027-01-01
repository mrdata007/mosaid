// Routes (plan W6): / home grid, /a/:app/:action, /a/:app/:action/:recordId, /profil (0194: own e-mail and password), /abonnement (plan 4b: the
// offers page, also open to a blocked company), /connecteurs/autoriser (MCP: AI connector consent); a wrong address under /a/…
// -> "Page introuvable" (G12, shell/NotFound.tsx); anything else -> home.
// React Router 8, data mode, client only. View state is in the query string (views/url-state.ts).
import { withArabic } from './i18n';
import { lazy, Suspense } from 'react';
import { createBrowserRouter, Navigate, type RouteObject } from 'react-router';
import { SessionLoading } from './auth/pages';
import { Loading } from './views/states/states';
import { HomeGrid } from './shell/HomeGrid';
import { HomeStart } from './apps/accueil/start';
import { RouteError, Shell } from './shell/Shell';
import { NotFound } from './shell/NotFound';
import { SubscriptionPage } from './plan/PlanShell';
import { CONSENT_PATH } from './connect/ConsentNoDevice';

// MCP plan §3.1: the AI connector's consent page, its own chunk, outside the shell (no navbar, no plan gate)
const ConsentPage = lazy(() => import('./connect/ConsentPage').then((m) => ({ default: m.ConsentPage })));
// 0194: "Mon profil" (own e-mail, password), its own chunk
const ProfilePage = lazy(() => withArabic(import('./shell/ProfilePage')).then((m) => ({ default: m.ProfilePage })));

// Action screens have their own lazy modules. The shared action frame also belongs only to those routes.
const ActionPage = lazy(() => withArabic(import('./shell/ActionPage')).then((m) => ({ default: m.ActionPage })));

function ActionRoute({ sub }: { sub?: 'preview' }) {
  return <Suspense fallback={<Loading rows={6} />}><ActionPage sub={sub} /></Suspense>;
}

// "Installer Mosaid sur le téléphone" (pwa/InstallGuidePage), its own chunk
const InstallGuidePage = lazy(() => withArabic(import('./pwa/InstallGuidePage')).then((m) => ({ default: m.InstallGuidePage })));

// Work without internet: what waits on this phone, what needs a decision (offline/OfflinePage), its own chunk
const OfflinePage = lazy(() => withArabic(import('./offline/OfflinePage')).then((m) => ({ default: m.OfflinePage })));

// 1635: where Google sends the person back after "Connecter Google" (contract GOOGLE_RETURN_PATH), its own chunk
const GoogleReturnPage = lazy(() => withArabic(import('./apps/crm/contacts/GoogleReturnPage')).then((m) => ({ default: m.GoogleReturnPage })));

const GuidePage = lazy(() => withArabic(import('./onboarding/GuidePage')).then((m) => ({ default: m.GuidePage })));

const SetupPage = lazy(() => withArabic(import('./onboarding/setup/SetupPage')).then((m) => ({ default: m.SetupPage })));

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
        { path: 'a/:app/:action', element: <ActionRoute /> },
        { path: 'a/:app/:action/:recordId', element: <ActionRoute /> },
        // J12: the document as the customer would see it, inside the app only (no public link)
        { path: 'a/:app/:action/:recordId/apercu', element: <ActionRoute sub="preview" /> },
        // G12: /a, /a/ventes, /a/ventes/devis/x/y…: an address under /a/ that no screen answers says so (no silent trip home)
        { path: 'a/*', element: <NotFound /> },
        { path: 'premiers-pas', element: <Suspense fallback={<SessionLoading />}><GuidePage /></Suspense> },
        { path: 'premiers-pas/activer', element: <Suspense fallback={<SessionLoading />}><SetupPage /></Suspense> },
        { path: 'installer', element: <Suspense fallback={<SessionLoading />}><InstallGuidePage /></Suspense> },
        { path: 'hors-ligne', element: <Suspense fallback={<Loading rows={4} />}><OfflinePage /></Suspense> },
        { path: 'google/retour', element: <Suspense fallback={<SessionLoading />}><GoogleReturnPage /></Suspense> },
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
