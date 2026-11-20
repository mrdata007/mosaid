// 0194 (plan §6), above every page for the owner and the admins (users.manage; the owner holds every code):
//   - the owner's first-connection notice, "Qui a un rôle d'administrateur et depuis quand" (notices.owner_admins:
//     only an owner within 30 days of activating his seat gets rows). Dismissed in this browser until the list
//     changes (a new admin shows it again; lib/prefs.ts keeps the ids, never names).
//   - the sleeping-owner reminder, "le propriétaire n'a pas encore activé son compte" (notices.owner_not_activated:
//     30 days after he joined). Dismissed for the day (it comes back the next day).
// Nobody else asks (no request for a worker); an error or an odd answer shows nothing (fail safe).
import type { noticesOwnerAdmins, noticesOwnerNotActivated, OpOutput } from '@erp/contract';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useLazyOp } from '../api/query';
import { readPref, writePref } from '../lib/prefs';
import { usePermissions } from './context';

const loadOps = () => import('./notice-op');
const loadAdmins = () => loadOps().then((m) => m.noticesOwnerAdmins);
const loadSleeping = () => loadOps().then((m) => m.noticesOwnerNotActivated);

type AdminRow = OpOutput<typeof noticesOwnerAdmins>[number];
type SleepingRow = OpOutput<typeof noticesOwnerNotActivated>[number];

const dayFmt = new Intl.DateTimeFormat('fr-MA', { day: 'numeric', month: 'long', year: 'numeric', timeZone: 'Africa/Casablanca' });
function day(iso: string): string {
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? iso : dayFmt.format(d);
}

/** What the dismissal remembers (lib/prefs.ts, a screen preference): the list itself (ids), never names. */
export const signature = (ids: readonly string[]) => [...ids].sort().join(',');
const isString = (v: unknown): v is string => typeof v === 'string';
/** Today in Casablanca (the reminder comes back the next day). */
const today = () => new Intl.DateTimeFormat('en-CA', { timeZone: 'Africa/Casablanca' }).format(new Date());

function AdminsNotice() {
  const { t } = useTranslation('shell');
  const q = useLazyOp<typeof noticesOwnerAdmins>('notices.owner_admins', loadAdmins, {});
  const rows: AdminRow[] = q.data ?? [];
  const sig = signature(rows.map((r) => r.userId));
  const [dismissed, setDismissed] = useState(() => readPref(`owner.admins.hiddenOn`, '', isString));
  if (rows.length === 0 || dismissed === sig) return null;
  return (
    <section className="mo-owner-notice" aria-labelledby="mo-owner-admins">
      <h2 id="mo-owner-admins" className="mo-owner-notice__title">
        {t('owner.adminsTitle')}
      </h2>
      <p className="mo-owner-notice__help">{t('owner.adminsHelp')}</p>
      <ul className="mo-owner-notice__list">
        {rows.map((r) => (
          <li key={r.userId}>{t('owner.adminsRow', { name: r.displayName, role: r.roleName, date: day(r.since) })}</li>
        ))}
      </ul>
      <button
        type="button"
        className="o-btn o-btn--secondary"
        onClick={() => {
          writePref(`owner.admins.hiddenOn`, sig);
          setDismissed(sig);
        }}
      >
        {t('owner.dismiss')}
      </button>
    </section>
  );
}

function SleepingReminder() {
  const { t } = useTranslation('shell');
  const q = useLazyOp<typeof noticesOwnerNotActivated>('notices.owner_not_activated', loadSleeping, {});
  const rows: SleepingRow[] = q.data ?? [];
  const sig = signature(rows.map((r) => r.ownerUserId));
  const [dismissed, setDismissed] = useState(() => readPref(`owner.sleeping.hiddenOn`, '', isString));
  if (rows.length === 0 || dismissed === `${today()}|${sig}`) return null;
  return (
    <section className="mo-owner-notice mo-owner-notice--reminder" role="status">
      {rows.map((r) => (
        <p key={r.ownerUserId} className="mo-owner-notice__title">
          {t('owner.notActivated', { name: r.ownerName })}
        </p>
      ))}
      <p className="mo-owner-notice__help">{t('owner.notActivatedHelp')}</p>
      <button
        type="button"
        className="o-btn o-btn--secondary"
        onClick={() => {
          writePref(`owner.sleeping.hiddenOn`, `${today()}|${sig}`);
          setDismissed(`${today()}|${sig}`);
        }}
      >
        {t('owner.dismiss')}
      </button>
    </section>
  );
}

export function OwnerNotices() {
  const granted = usePermissions();
  if (!granted.has('users.manage')) return null;
  return (
    <>
      <AdminsNotice />
      <SleepingReminder />
    </>
  );
}
