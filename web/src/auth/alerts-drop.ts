// Ends the alerts of Messages on this phone, in the phone itself (it works without a connection): the server finds the
// address dead at the next message and forgets it. Its own small file, in auth/ so that the offline copy of the app holds it
// (tools/offline-worker.mjs); the rest is in apps/messages/alerts.ts.
export const ALERTS_SCOPE = '/alerts/';
let last: Promise<void> = Promise.resolve();

export function dropAlerts(): Promise<void> {
  last = (async () => {
    const all = (await globalThis.navigator?.serviceWorker?.getRegistrations?.()) ?? [];
    for (const r of all) {
      if (!r.scope.endsWith(ALERTS_SCOPE)) continue;
      await (await r.pushManager.getSubscription())?.unsubscribe();
      for (const n of await r.getNotifications()) n.close();
    }
  })().catch(() => undefined);
  return last;
}
/** A drop still running, waited for before saying yes again. */
export const alertsDropped = () => last;
