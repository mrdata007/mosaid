// Signed-in root: the router with the shell (navbar, home grid, actions). The list view of W7 is
// registered here as the renderer of the "list" view type.
import { withArabic } from './i18n';
import { RouterProvider } from 'react-router';
import { lazy, useState } from 'react';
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
const ListView = lazy(() => withArabic(import('./views/list/ListView')).then((m) => ({ default: m.ListView })));
const KanbanView = lazy(() => withArabic(import('./views/kanban/KanbanView')).then((m) => ({ default: m.KanbanView })));
const CalendarView = lazy(() => withArabic(import('./views/calendar/CalendarView')).then((m) => ({ default: m.CalendarView })));
const PivotView = lazy(() => withArabic(import('./views/pivot/PivotView')).then((m) => ({ default: m.PivotView })));
const GraphView = lazy(() => withArabic(import('./views/graph/GraphView')).then((m) => ({ default: m.GraphView })));
const ActivityView = lazy(() => withArabic(import('./views/activity/ActivityView')).then((m) => ({ default: m.ActivityView })));
const SettingsPage = lazy(() => withArabic(import('./views/settings/SettingsPage')).then((m) => ({ default: m.SettingsPage })));
const FormView = lazy(() => withArabic(import('./views/form/FormView')).then((m) => ({ default: m.FormView })));
const DocumentPreview = lazy(() => withArabic(import('./views/preview/DocumentPreview')).then((m) => ({ default: m.DocumentPreview })));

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

export function App() {
  const [router] = useState(createAppRouter);
  return (
    <ShellConfigProvider views={VIEWS}>
      <WelcomeGate router={router} />
      <RouterProvider router={router} />
    </ShellConfigProvider>
  );
}
