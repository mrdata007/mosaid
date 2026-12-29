// The phone's side of the alerts, shared by Messages (apps/messages/alerts.ts) and the assistant (assistant/phone-alerts.ts):
// what this browser can do, and the address its alert service gives it. One worker file, one registration (scope) for each.
import { alertsDropped } from '../auth/alerts-drop';
import { isIos, isStandalone } from './platform';

/** none: this browser cannot; install: an iPhone, once Mosaid is on its home screen; blocked: refused in the phone's settings. */
export type AlertsState = 'none' | 'install' | 'off' | 'blocked' | 'on';

/** `yes`: the person asked for these alerts on this phone. */
export function phoneState(yes: boolean): AlertsState {
  if (!('serviceWorker' in navigator && 'PushManager' in window && 'Notification' in window)) return isIos() && !isStandalone() ? 'install' : 'none';
  if (Notification.permission === 'denied') return 'blocked';
  return Notification.permission === 'granted' && yes ? 'on' : 'off';
}

async function worker(scope: string): Promise<ServiceWorkerRegistration> {
  const r = await navigator.serviceWorker.register('/alerts-sw.js', { scope, updateViaCache: 'none' });
  const starting = r.installing ?? r.waiting;
  if (!r.active && starting) {
    await new Promise<void>((done, failed) => {
      starting.addEventListener('statechange', () => {
        if (starting.state === 'activated') done();
        else if (starting.state === 'redundant') failed(new Error('worker'));
      });
    });
  }
  return r;
}

const text = (b: ArrayBuffer | null) => btoa(String.fromCharCode(...new Uint8Array(b ?? new ArrayBuffer(0)))).replaceAll('+', '-').replaceAll('/', '_').replace(/=+$/, '');

export async function phoneAddress(key: string, scope: string): Promise<{ endpoint: string; p256dh: string; auth: string }> {
  await alertsDropped();
  const { pushManager } = await worker(scope);
  let had = await pushManager.getSubscription();
  // the server's key changed: the old yes is worth nothing any more
  if (had && text(had.options.applicationServerKey) !== key) {
    await had.unsubscribe();
    had = null;
  }
  const s = had ?? (await pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: key }));
  return { endpoint: s.endpoint, p256dh: text(s.getKey('p256dh')), auth: text(s.getKey('auth')) };
}
