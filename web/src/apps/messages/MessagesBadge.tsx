// The bar's way into Messages, with the number of unread messages. Drawn only for a person holding team_chat.use while the
// company has Messages on (me.permissions leaves the code out otherwise). The question it asks loads on demand.
import { lazy, Suspense } from 'react';
import { usePermissions } from '../../shell/context';

const Counter = lazy(() => import('./Counter').then((m) => ({ default: m.Counter })));

export function MessagesBadge() {
  const granted = usePermissions();
  return granted.has('team_chat.use') ? (
    <Suspense fallback={null}>
      <Counter />
    </Suspense>
  ) : null;
}
