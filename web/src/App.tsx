// Signed-in root: the router with the shell (navbar, home grid, actions). The list view of W7 is
// registered here as the renderer of the "list" view type.
import { RouterProvider } from 'react-router';
import { useState } from 'react';
import { createAppRouter } from './router';
import { ShellConfigProvider, type ViewRenderers } from './shell/context';

const VIEWS: ViewRenderers = {};

export function App() {
  const [router] = useState(createAppRouter);
  return (
    <ShellConfigProvider views={VIEWS}>
      <RouterProvider router={router} />
    </ShellConfigProvider>
  );
}
