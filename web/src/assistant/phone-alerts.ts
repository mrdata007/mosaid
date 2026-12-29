// The assistant's alerts on this phone or computer (database 1634, docs/assistant-alerts.md). The person says yes on a tap in
// Mon profil (shell/PhoneBox.tsx); the choice is kept here for that person and company, so that after signing in again the alerts come back for them
// and for nobody else.
import { assistantAlertsGet, assistantAlertsSet, type OpOutput } from '@erp/contract';
import type { ApiClient } from '../api/client';
import { ASSISTANT_SCOPE } from '../auth/alerts-drop';
import { isRecord, readPref, writePref } from '../lib/prefs';
import { phoneAddress, phoneState } from '../pwa/push';

export type AlertsAnswer = OpOutput<typeof assistantAlertsGet>;
export interface Choice {
  marches: boolean;
  business: boolean;
}
type Lang = 'fr' | 'ar';
export const NO_CHOICE: Choice = { marches: false, business: false };
const PREF = 'assistant.alerts';
const all = () => readPref(PREF, {}, isRecord);
const mine = (a: Pick<AlertsAnswer, 'me' | 'company'>) => `${a.me}.${a.company}`;

/** Somebody said yes in this browser: only then is the server asked at each opening of the app. */
export const anyChoice = () => Object.keys(all()).length > 0;
export function choiceOf(a: Pick<AlertsAnswer, 'me' | 'company'>): Choice {
  const c = all()[mine(a)];
  return isRecord(c) ? { marches: c.marches === true, business: c.business === true } : NO_CHOICE;
}
export function keepChoice(a: Pick<AlertsAnswer, 'me' | 'company'>, c: Choice): void {
  const { [mine(a)]: _old, ...rest } = all();
  writePref(PREF, c.marches || c.business ? { ...rest, [mine(a)]: c } : rest);
}

const tell = async (client: ApiClient, key: string, lang: Lang, c: Choice, hello: boolean) =>
  void (await client.callOp(assistantAlertsSet, { ...(await phoneAddress(key, ASSISTANT_SCOPE)), lang, ...c, hello }));

/** On a tap only: the phone may ask its own question. false = the person did not say yes to it. */
export async function change(client: ApiClient, a: AlertsAnswer, lang: Lang, next: Choice): Promise<boolean> {
  const before = choiceOf(a);
  const first = !before.marches && !before.business;
  const off = !next.marches && !next.business;
  if (!off && Notification.permission !== 'granted' && (await Notification.requestPermission()) !== 'granted') return false;
  if (!a.key) throw new Error('no_alerts');
  await tell(client, a.key, lang, next, first && !off);
  keepChoice(a, next);
  return true;
}

/** At each opening of the app: a yes given here before stays good (new address, new language, signed in again). */
export async function resume(client: ApiClient, lang: Lang): Promise<void> {
  if (!anyChoice() || phoneState(true) !== 'on') return;
  const a = await client.callOp(assistantAlertsGet, { endpoint: null });
  const kept = choiceOf(a);
  // a right lost since is not asked for again
  const c = { marches: kept.marches && a.canMarches, business: kept.business && a.canBusiness };
  if (a.key && (c.marches || c.business)) await tell(client, a.key, lang, c, false);
}
