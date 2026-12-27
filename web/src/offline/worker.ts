// The service worker of the app (tools/offline-worker.mjs writes dist/sw.js): it opens the app without a connection. It holds
// the app's own files only, never an answer of the server.
import { ALERTS_SCOPE } from '../auth/alerts-drop';

const APP_CACHES = 'mosaid-app-';

export async function startWorker(): Promise<void> {
  if (!import.meta.env.PROD || !('serviceWorker' in navigator)) return;
  await navigator.serviceWorker.register('/sw.js', { updateViaCache: 'none' }).catch(() => undefined);
}

/** Switched off (or 'kill'): the worker and its files go; the next opening is the plain web app. */
export async function stopWorker(): Promise<void> {
  if ('serviceWorker' in navigator) {
    // the alerts of Messages have their own worker (apps/messages/alerts.ts): it stays
    for (const r of await navigator.serviceWorker.getRegistrations()) if (!r.scope.endsWith(ALERTS_SCOPE)) await r.unregister();
  }
  if ('caches' in globalThis) for (const name of await caches.keys()) if (name.startsWith(APP_CACHES)) await caches.delete(name);
}
