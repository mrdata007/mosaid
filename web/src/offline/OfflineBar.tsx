// The strip above the navbar: no network, N to send, N to check. Nothing at all when everything is sent.
import '../i18n/ns/offline';
import { useQueryClient } from '@tanstack/react-query';
import { useEffect, useSyncExternalStore } from 'react';
import { useTranslation } from 'react-i18next';
import { Link, useLocation } from 'react-router';
import { useApiClient } from '../api/query';
import { flushOutbox, outboxSnapshot, subscribeOutbox } from '../apps/pointage/outbox';
import { Shape } from '../mosaid/Shape';
import { useToast } from '../views/states/states';
import { onNews } from './start';
import { useEngine } from './use-engine';
import './offline.css';

/** The roll calls kept by the Pointage screen leave from any screen once the server answers. */
function useRollCalls(ready: boolean, who: string): number {
  const client = useApiClient();
  const queryClient = useQueryClient();
  const mine = useSyncExternalStore(subscribeOutbox, outboxSnapshot).filter((e) => e.who === who).length;
  const toast = useToast();
  const { t } = useTranslation('offline');
  // the Pointage screen sends its own and says so
  const elsewhere = !useLocation().pathname.startsWith('/a/pointage/');
  useEffect(() => {
    if (!ready || mine === 0 || !elsewhere) return;
    void flushOutbox(client, who).then((r) => {
      if (r.sent.length + r.refused.length === 0) return;
      void queryClient.invalidateQueries();
      if (r.refused.length > 0) toast.warning(t('news.refused', { count: r.refused.length }));
      else toast.success(t('news.sent', { count: r.sent.length }));
    });
  }, [ready, mine, elsewhere, client, queryClient, who, toast, t]);
  return mine;
}

export function OfflineBar() {
  const { t } = useTranslation('offline');
  const toast = useToast();
  const on = useEngine();
  const state = on?.state;
  const me = state?.person;
  const down = state !== undefined && (!state.reachable || state.unconfirmed);
  const rollCalls = useRollCalls(!down && me != null, me?.name ?? '');
  const here = useLocation().pathname === '/hors-ligne';
  useEffect(() => {
    return onNews(({ sent, refused }) => {
      if (refused > 0) toast.warning(t('news.refused', { count: refused }));
      else if (sent > 0) toast.success(t('news.sent', { count: sent }));
    });
  }, [toast, t]);
  if (!state) return null;
  const mine = state.kept.filter((k) => k.who === me?.key);
  const waiting = mine.filter((k) => k.status === 'waiting').length + rollCalls;
  const check = mine.filter((k) => k.status === 'check').length;
  const others = state.kept.some((k) => k.who !== me?.key);
  if (!down && waiting === 0 && check === 0 && !others) return null;
  const words = [
    down ? t(navigator.onLine === false ? 'bar.offline' : 'bar.slow') : null,
    check > 0 ? t('bar.check', { count: check }) : null,
    waiting > 0 ? (state.sending ? t('bar.sending') : t('bar.waiting', { count: waiting })) : null,
    !down && waiting === 0 && check === 0 ? t('bar.others') : null,
  ].filter((w): w is string => w !== null);
  return (
    <div className="mo-offline-bar" role="status" data-tone={check > 0 ? 'check' : down ? 'down' : 'wait'}>
      <Shape s={check > 0 ? 'danger' : down ? 'warn' : 'info'} />
      <span className="mo-offline-bar__text">
        {words.map((w) => (
          <span key={w}>{w}</span>
        ))}
      </span>
      {!here && (
        <Link className="mo-offline-bar__link" to="/hors-ligne">
          {t('bar.open')}
        </Link>
      )}
    </div>
  );
}
