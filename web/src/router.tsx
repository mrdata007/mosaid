// Routes (plan W6): / home grid, /a/:app/:action, /a/:app/:action/:recordId, /abonnement (plan 4b: the
// offers page, also open to a blocked company); anything else -> home.
// React Router 8, data mode, client only. View state is in the query string (views/url-state.ts).
import { createBrowserRouter, Navigate, type RouteObject } from 'react-router';
import { ActionPage } from './shell/ActionPage';
import { HomeGrid } from './shell/HomeGrid';
import { RouteError, Shell } from './shell/Shell';
import { SubscriptionPage } from './plan/PlanShell';

export function appRoutes(): RouteObject[] {
  return [
    {
      path: '/',
      element: <Shell />,
      errorElement: <RouteError />,
      children: [
        { index: true, element: <HomeGrid /> },
        { path: 'a/:app/:action', element: <ActionPage /> },
        { path: 'a/:app/:action/:recordId', element: <ActionPage /> },
        // J12: the document as the customer would see it, inside the app only (no public link)
        { path: 'a/:app/:action/:recordId/apercu', element: <ActionPage sub="preview" /> },
        { path: 'abonnement', element: <SubscriptionPage /> },
        { path: '*', element: <Navigate to="/" replace /> },
      ],
    },
  ];
}

export function createAppRouter() {
  return createBrowserRouter(appRoutes());
}
