// The set-up page is used once per account: its own chunk, out of the first load (bundle budget).
import { lazy, Suspense, type ComponentProps } from 'react';

const Page = lazy(() => import('./SetupPage').then((m) => ({ default: m.SetupPage })));

export function SetupPage(props: ComponentProps<typeof Page>) {
  return (
    <Suspense fallback={<main className="mo-auth" aria-busy="true" />}>
      <Page {...props} />
    </Suspense>
  );
}
