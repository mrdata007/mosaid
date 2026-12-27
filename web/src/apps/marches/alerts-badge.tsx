// Marchés menu › Recommandés: the count of new matches over the person's saved searches (marches_reco.alerts_list
// newTotal). The counter loads on demand (alerts-counter.tsx: the op, the right check and the Marchés catalogue stay out
// of the first load, bundle budget W10b-8); nothing is drawn without tenders.view, on a failure or at 0.
// This file is imported by app.ts (the registry): it must import nothing that imports the registry back (shell/context
// builds its default from APPS at load; a cycle here left it undefined).
import { withArabic } from '../../i18n/ar-wait';
import { lazy, Suspense } from 'react';

const Counter = lazy(() => withArabic(import('./alerts-counter')).then((m) => ({ default: m.AlertsCounter })));

export function AlertsBadge() {
  return (
    <Suspense fallback={null}>
      <Counter />
    </Suspense>
  );
}
