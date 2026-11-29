// Signed-in root: the router with the shell (navbar, home grid, actions). The list view of W7 is
// registered here as the renderer of the "list" view type.
import './i18n/shell';
import './styles/fonts.css';
import { QueryClientContext, QueryClientProvider } from '@tanstack/react-query';
import { RouterProvider } from 'react-router';
import { lazy, useContext, useState } from 'react';
import { clearAppQueryClient, getAppQueryClient, invalidateAppPlan } from './api/app-query';
import './styles/odoo-metrics.css';
import './styles/customer.css';
import './styles/customer-layout.css';
import './styles/customer-motion.css';
import { createAppRouter } from './router';
import { WelcomeGate } from './auth/welcome/WelcomeGate';
import { ShellConfigProvider, type ViewRenderers } from './shell/context';
import './views/dialog/dialog.css';
// view CSS is shared between the lazy view chunks (pager, buttons, tags): loaded once, up front,
// in the order the views had before they became lazy (form, then list)
import './views/form/form.css';
import './views/list/list.css';

// Each view engine is its own chunk, loaded on first use (W10b-8); the action page shows the loading
// state meanwhile. Heavy views to come (calendar, graph, pivot — W14) are added the same way.
const ListView = lazy(() => import('./views/list/ListView').then((m) => ({ default: m.ListView })));
const KanbanView = lazy(() => import('./views/kanban/KanbanView').then((m) => ({ default: m.KanbanView })));
const CalendarView = lazy(() => import('./views/calendar/CalendarView').then((m) => ({ default: m.CalendarView })));
const PivotView = lazy(() => import('./views/pivot/PivotView').then((m) => ({ default: m.PivotView })));
const GraphView = lazy(() => import('./views/graph/GraphView').then((m) => ({ default: m.GraphView })));
const ActivityView = lazy(() => import('./views/activity/ActivityView').then((m) => ({ default: m.ActivityView })));
const SettingsPage = lazy(() => import('./views/settings/SettingsPage').then((m) => ({ default: m.SettingsPage })));
const FormView = lazy(() => import('./views/form/FormView').then((m) => ({ default: m.FormView })));
const DocumentPreview = lazy(() => import('./views/preview/DocumentPreview').then((m) => ({ default: m.DocumentPreview })));

const VIEWS: ViewRenderers = {
  list: (p) => <ListView {...p} />,
  kanban: (p) => <KanbanView {...p} />,
  calendar: (p) => <CalendarView {...p} />,
  pivot: (p) => <PivotView {...p} />,
  graph: (p) => <GraphView {...p} />,
  activity: (p) => <ActivityView {...p} />,
  form: (p) => (p.action.form && p.recordId ? <FormView def={p.action.form} recordId={p.recordId} /> : null),
  settings: (p) => (p.action.settings ? <SettingsPage def={p.action.settings} /> : null),
  preview: (p) => <DocumentPreview {...p} />,
};

export const appCacheHooks = {
  clear: clearAppQueryClient,
  invalidatePlan: invalidateAppPlan,
};

export function App() {
  const [router] = useState(createAppRouter);
  const existingQueryClient = useContext(QueryClientContext);
  const content = (
    <ShellConfigProvider views={VIEWS}>
      <WelcomeGate router={router} />
      <RouterProvider router={router} />
    </ShellConfigProvider>
  );
  return existingQueryClient ? content : <QueryClientProvider client={getAppQueryClient()}>{content}</QueryClientProvider>;
}
