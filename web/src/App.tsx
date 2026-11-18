// Signed-in root: the router with the shell (navbar, home grid, actions). The list view of W7 is
// registered here as the renderer of the "list" view type.
import { RouterProvider } from 'react-router';
import { useState } from 'react';
import { createAppRouter } from './router';
import { ShellConfigProvider, type ViewRenderers } from './shell/context';
import { FormView } from './views/form/FormView';
import { ListView } from './views/list/ListView';

const VIEWS: ViewRenderers = {
  list: (p) => <ListView {...p} />,
  form: (p) => (p.action.form && p.recordId ? <FormView def={p.action.form} recordId={p.recordId} /> : null),
};

export function App() {
  const [router] = useState(createAppRouter);
  return (
    <ShellConfigProvider views={VIEWS}>
      <RouterProvider router={router} />
    </ShellConfigProvider>
  );
}
