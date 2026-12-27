// Paramètres › Utilisateurs: the list of people added but not signed in yet, above the users list. Each line says
// where the access stands (sheet still valid until …, sheet over, nothing given yet) and offers "Renvoyer la fiche"
// (the same access sheet dialog and rights as "Générer des identifiants": users.manage, PIN asked again) and
// "Renvoyer le code" (the same device code dialog as "Ajouter un appareil"). The list never shows a password: the
// sheet's password exists only inside the sheet dialog, once.
import { peopleList } from '@erp/contract';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Shape } from '../../mosaid/Shape';
import { useOp } from '../../api/query';
import { AccessSheetDialog, sheetUntil } from '../../auth/AccessSheetDialog';
import { usePermissions } from '../../shell/context';
import { useMediaQuery } from '../../styles/useMediaQuery';
import { PhoneIcon } from '../../views/icons';
import { KeyIcon } from './icons';
import { canIssueCredentials, inviteState, pendingInvites, roleLabel, type Person } from './logic';
import { EnrolDialog } from './people-dialogs';

export function PendingInvites() {
  const { t } = useTranslation('parametres');
  const granted = usePermissions();
  const q = useOp(peopleList, {}, { enabled: granted.has('users.manage') });
  const [sheet, setSheet] = useState<Person | null>(null);
  const [code, setCode] = useState<Person | null>(null);
  const [now] = useState(() => new Date());
  const phone = useMediaQuery('(width < 48em)');
  if (!granted.has('users.manage') || !q.data) return null;
  const rows = pendingInvites(q.data);
  if (rows.length === 0) return null;
  return (
    <section className="o-pending" aria-label={t('pending.title', { count: rows.length })}>
      {/* round 3, item 6: several invitations fold into their title, so the users' first row starts high */}
      <details open={rows.length === 1 || phone}>
      <summary className="o-pending__head">
        <h2 className="o-pending__title">{t('pending.title', { count: rows.length })}</h2>
        <span className="o-settings__desc">{t('pending.help')}</span>
      </summary>
      <ul className="o-pending__list">
        {rows.map((p) => {
          const st = inviteState(p, now);
          return (
            <li key={p.userId} className="o-pending__row">
              <span className="o-pending__who">
                <strong><bdi>{p.displayName}</bdi></strong> <span className="o-pending__role">{roleLabel(p.roleName)}</span>
              </span>
              <span className="o-pending__state" data-state={st}>
                <Shape s={st === 'expired' ? 'warn' : 'info'} />
                {st === 'none' ? t('pending.none') : t(st === 'valid' ? 'pending.valid' : 'pending.expired', { date: sheetUntil(p.invitedUntil ?? '') })}
              </span>
              {canIssueCredentials(p) && (
                <button type="button" className="o-btn o-btn--secondary" onClick={() => setSheet(p)}>
                  <KeyIcon />{t(st === 'none' ? 'pending.give' : 'pending.resendSheet')}
                </button>
              )}
              <button type="button" className="o-btn o-btn--secondary" onClick={() => setCode(p)}>
                <PhoneIcon />{t('pending.resendCode')}
              </button>
            </li>
          );
        })}
      </ul>
      </details>
      {sheet && <AccessSheetDialog rec={sheet} onClose={() => setSheet(null)} />}
      {code && <EnrolDialog rec={code} onClose={() => setCode(null)} />}
    </section>
  );
}
