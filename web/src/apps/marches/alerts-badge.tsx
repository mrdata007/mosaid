// Marchés menu › Recommandés: the count of new matches over the person's saved searches (marches_reco.alerts_list
// newTotal). The counter loads on demand (alerts-counter.tsx: the op and the Marchés catalogue stay out of the first
// load, bundle budget W10b-8); nothing is drawn without tenders.view, on a failure or at 0.
import { lazy, Suspense } from 'react';
import { usePermissions } from '../../shell/context';

const Counter = lazy(() => import('./alerts-counter').then((m) => ({ default: m.AlertsCounter })));

export function AlertsBadge() {
  return usePermissions().has('tenders.view') ? (
    <Suspense fallback={null}>
      <Counter />
    </Suspense>
  ) : null;
}
