// Ends the alerts (Messages, and the assistant's) on this phone, in the phone itself (it works without a connection): the server finds the
// address dead at the next message and forgets it. Its own small file, in auth/ so that the offline copy of the app holds it
// (tools/offline-worker.mjs); the rest is in pwa/push.ts.
export const ALERTS_SCOPE = '/alerts/';
/** The assistant's own (1634): a yes to one is not a yes to the other. */
export const ASSISTANT_SCOPE = '/alerts-assistant/';
export const isAlerts = (scope: string) => scope.endsWith(ALERTS_SCOPE) || scope.endsWith(ASSISTANT_SCOPE);
let last: Promise<void> = Promise.resolve();

/** Everything (signing out), or one of the two. */
export function dropAlerts(only?: string): Promise<void> {
  last = (async () => {
    const all = (await globalThis.navigator?.serviceWorker?.getRegistrations?.()) ?? [];
    for (const r of all) {
      if (only ? !r.scope.endsWith(only) : !isAlerts(r.scope)) continue;
      await (await r.pushManager.getSubscription())?.unsubscribe();
      for (const n of await r.getNotifications()) n.close();
    }
  })().catch(() => undefined);
  return last;
}
/** A drop still running, waited for before saying yes again. */
export const alertsDropped = () => last;
