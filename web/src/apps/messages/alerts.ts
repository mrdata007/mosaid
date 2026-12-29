// Alerts on this phone or computer when a colleague writes (database 1629, docs/messages.md). The person says yes on a tap;
// `alerts.for` remembers who did, so that after signing in again the alerts come back for that person and for nobody else.
import { teamChatPushKey, teamChatPushOn } from '@erp/contract';
import type { ApiClient } from '../../api/client';
import { readPref, writePref } from '../../lib/prefs';
import { ALERTS_SCOPE, dropAlerts } from '../../auth/alerts-drop';
import { phoneAddress, phoneState, type AlertsState } from '../../pwa/push';

type Lang = 'fr' | 'ar';
const isText = (v: unknown): v is string => typeof v === 'string';

export const alertsState = (me: string): AlertsState => phoneState(readPref(`alerts.for`, '', isText) === me);

async function subscribe(client: ApiClient, me: string, lang: Lang): Promise<boolean> {
  const { key } = await client.callOp(teamChatPushKey, {});
  if (!key) return false;
  await client.callOp(teamChatPushOn, { ...(await phoneAddress(key, ALERTS_SCOPE)), lang });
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
  await dropAlerts(ALERTS_SCOPE);
}

/** At each opening of the app: a yes given here before stays good (new address, new language, signed in again). */
export async function resumeAlerts(client: ApiClient, me: string, lang: Lang): Promise<void> {
  if (alertsState(me) === 'on') await subscribe(client, me, lang).catch(() => undefined);
}
