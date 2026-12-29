// Mon profil › Alertes sur cet appareil (database 1634): this phone's yes or no to the assistant's alerts. In the profile, not in
// Paramètres: every member may open it, and the choice is the person's own. The page that holds it loads the catalogues.
import { assistantAlertsGet } from '@erp/contract';
import { useId, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Link } from 'react-router';
import { useApiClient, useOp } from '../api/query';
import { change, choiceOf, NO_CHOICE, type Choice } from '../assistant/phone-alerts';
import { useSession } from '../auth/session';
import { INSTALL_PATH } from '../pwa/install';
import { phoneState } from '../pwa/push';

const KINDS = [['business', 'canBusiness'], ['marches', 'canMarches']] as const;

/** The assistant's alerts on this phone or computer: asked on a tap, two switches, each for who has the right to its figures. */
export function PhoneBox() {
  const { t, i18n } = useTranslation('parametres');
  const client = useApiClient();
  const { shared } = useSession();
  const q = useOp(assistantAlertsGet, { endpoint: null }, { enabled: !shared, retry: false });
  const title = useId();
  const [, redraw] = useState(0);
  const [busy, setBusy] = useState(false);
  const [said, setSaid] = useState<'failed' | 'on' | 'saved' | null>(null);
  const a = q.data;
  const can = phoneState(false);
  // a shared device has no person of its own; a server without alerts, or a person with nothing to be told, sees no box
  if (shared || !a?.key || !(a.canMarches || a.canBusiness)) return null;
  const now = can === 'off' && Notification.permission === 'granted' ? choiceOf(a) : NO_CHOICE;
  const set = async (part: Partial<Choice>) => {
    setBusy(true);
    setSaid(null);
    const next = { ...now, ...part };
    await change(client, a, i18n.language === 'ar' ? 'ar' : 'fr', next).then((yes) => setSaid(!yes ? null : now.marches || now.business ? 'saved' : 'on'), () => setSaid('failed'));
    setBusy(false);
    redraw((n) => n + 1);
  };
  return (
    <section className="o-settings__box mo-profile__box" aria-labelledby={title}>
      <h2 id={title} className="o-settings__title">{t('phone.title')}</h2>
      <p className="o-settings__desc">{t(can === 'off' ? 'phone.help' : `phone.${can}`)}</p>
      {can === 'install' && <Link className="o-btn o-btn--secondary" to={INSTALL_PATH}>{t('phone.how')}</Link>}
      {can === 'off' && KINDS.map(([kind, right]) => a[right] && (
        <label key={kind} className="mo-profile__check">
          <input type="checkbox" checked={now[kind]} disabled={busy} onChange={(e) => void set({ [kind]: e.target.checked })} />
          <span>{t(`phone.${kind}`)}</span>
        </label>
      ))}
      {said && <p className={said === 'failed' ? 'mo-auth__error' : 'mo-auth__help'} role={said === 'failed' ? 'alert' : 'status'}>{t(`phone.${said}`)}</p>}
    </section>
  );
}
