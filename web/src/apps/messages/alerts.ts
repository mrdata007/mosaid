// Alerts on this phone or computer when a colleague writes (database 1629, docs/messages.md). The person says yes on a tap;
// `alerts.for` remembers who did, so that after signing in again the alerts come back for that person and for nobody else.
import { teamChatPushKey, teamChatPushOn } from '@erp/contract';
import type { ApiClient } from '../../api/client';
import { readPref, writePref } from '../../lib/prefs';
import { ALERTS_SCOPE, alertsDropped, dropAlerts } from '../../auth/alerts-drop';
import { isIos, isStandalone } from '../../pwa/platform';

/** none: this browser cannot; install: an iPhone, once Mosaid is on its home screen; blocked: refused in the phone's settings. */
export type AlertsState = 'none' | 'install' | 'off' | 'blocked' | 'on';
type Lang = 'fr' | 'ar';
const isText = (v: unknown): v is string => typeof v === 'string';

export function alertsState(me: string): AlertsState {
  if (!('serviceWorker' in navigator && 'PushManager' in window && 'Notification' in window)) return isIos() && !isStandalone() ? 'install' : 'none';
  if (Notification.permission === 'denied') return 'blocked';
  return Notification.permission === 'granted' && readPref(`alerts.for`, '', isText) === me ? 'on' : 'off';
}

async function worker(): Promise<ServiceWorkerRegistration> {
  const r = await navigator.serviceWorker.register('/alerts-sw.js', { scope: ALERTS_SCOPE, updateViaCache: 'none' });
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

async function subscribe(client: ApiClient, me: string, lang: Lang): Promise<boolean> {
  await alertsDropped();
  const { key } = await client.callOp(teamChatPushKey, {});
  if (!key) return false;
  const { pushManager } = await worker();
  let had = await pushManager.getSubscription();
  // the server's key changed: the old yes is worth nothing any more
  if (had && text(had.options.applicationServerKey) !== key) {
    await had.unsubscribe();
    had = null;
  }
  const s = had ?? (await pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: key }));
  await client.callOp(teamChatPushOn, { endpoint: s.endpoint, p256dh: text(s.getKey('p256dh')), auth: text(s.getKey('auth')), lang });
  writePref(`alerts.for`, me);
  return true;
}

/** On a tap only: the phone asks its own question. false = the person did not say yes. */
export async function turnOn(client: ApiClient, me: string, lang: Lang): Promise<boolean> {
  if ((await Notification.requestPermission()) !== 'granted') return false;
  if (!(await subscribe(client, me, lang))) throw new Error('no_alerts');
  return true;
}

export async function turnOff(): Promise<void> {
  writePref(`alerts.for`, '');
  await dropAlerts();
}

/** At each opening of the app: a yes given here before stays good (new address, new language, signed in again). */
export async function resumeAlerts(client: ApiClient, me: string, lang: Lang): Promise<void> {
  if (alertsState(me) === 'on') await subscribe(client, me, lang).catch(() => undefined);
}
