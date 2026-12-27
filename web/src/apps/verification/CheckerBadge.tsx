// Systray counter of the Checker (M-CH-08): the number of waiting checks, a link to À vérifier. Drawn only for a
// person holding text.check; one checks.count read; nothing on a failure.
// The counter loads on demand (CheckerCounter.tsx): nothing is drawn until it has a number anyway.
import { withArabic } from '../../i18n';
import { lazy, Suspense } from 'react';
import { usePermissions } from '../../shell/context';

const Counter = lazy(() => withArabic(import('./CheckerCounter')).then((m) => ({ default: m.Counter })));

export function CheckerBadge() {
  const granted = usePermissions();
  return granted.has('text.check') ? (
    <Suspense fallback={null}>
      <Counter />
    </Suspense>
  ) : null;
}
