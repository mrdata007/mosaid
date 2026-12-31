// Loading, no access, failed: what every card of figures says while its figures are not there.
import type { ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { Loading } from '../views/states/states';

interface Read {
  data: unknown;
  error: { status?: number } | null;
  isPending: boolean;
  isPaused: boolean;
  refetch: () => unknown;
}

/** Loading, no access, failed: the same three sentences for every card. Null = the figures are there. */
export function useWaiting(q: Read): ReactNode {
  const { t } = useTranslation('assistant');
  const { t: tA } = useTranslation('accueil');
  if (q.error?.status === 403) return <p>{t('money.closed')}</p>;
  if (q.error || (q.isPaused && !q.data)) {
    return (
      <div role="alert">
        <p>{t('money.error')}</p>
        <button type="button" className="mo-asst-link" onClick={() => void q.refetch()}>{tA('retry')}</button>
      </div>
    );
  }
  return q.isPending ? <Loading rows={2} /> : null;
}
