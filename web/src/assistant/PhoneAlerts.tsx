// Always there, draws nothing (its own small chunk, Shell.tsx): brings this phone's alerts back after signing in, and opens what a
// tap on an alert asks for, in the app already open. The assistant opens by an event (AssistantWidget.tsx listens).
import { useEffect } from 'react';
import { useTranslation } from 'react-i18next';
import { useLocation, useNavigate } from 'react-router';
import { useApiClient } from '../api/query';
import { resume } from './phone-alerts';

/** The addresses public/alerts-sw.js sends for the assistant; anything else is ignored. */
const ALLOWED = /^\/(\?assistant=1|a\/marches\/(recommandes|echeances|(avis|appels-offres)\/[0-9a-f-]{36})|profil)$/;
export const OPEN_ASSISTANT = 'mosaid:assistant';

export function PhoneAlerts() {
  const { i18n } = useTranslation();
  const client = useApiClient();
  const navigate = useNavigate();
  const { pathname, search } = useLocation();
  const lang = i18n.language === 'ar' ? 'ar' : 'fr';
  useEffect(() => {
    void resume(client, lang).catch(() => undefined);
  }, [client, lang]);

  useEffect(() => {
    const worker = navigator.serviceWorker as ServiceWorkerContainer | undefined;
    const open = (e: MessageEvent) => {
      const to = (e.data as { mosaidOpen?: unknown } | null)?.mosaidOpen;
      if (typeof to !== 'string' || !ALLOWED.test(to)) return;
      // the assistant floats over the page: the person stays where they were
      if (to === '/?assistant=1') window.dispatchEvent(new Event(OPEN_ASSISTANT));
      else void navigate(to);
    };
    worker?.addEventListener('message', open);
    worker?.startMessages?.();
    return () => worker?.removeEventListener('message', open);
  }, [navigate]);

  // the app opened by the alert itself
  useEffect(() => {
    const params = new URLSearchParams(search);
    if (params.get('assistant') !== '1') return;
    params.delete('assistant');
    window.dispatchEvent(new Event(OPEN_ASSISTANT));
    void navigate({ pathname, search: params.toString() }, { replace: true });
  }, [pathname, search, navigate]);
  return null;
}
