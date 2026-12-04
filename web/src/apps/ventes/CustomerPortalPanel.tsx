// W5-7 (W5-7e / W5-7g): Ventes › Clients › tab "Espace client".
// Lists invited contacts (active/revoked, last visit), invites new contacts with a large-text confirmation card
// showing client name & email before sending, revokes access, and shows recent portal activity.
import './customer-portal.css';
import {
  meCompany,
  portalContactsInvite,
  portalContactsList,
  portalContactsRevoke,
  portalEventsList,
} from '@erp/contract';
import { useQueryClient } from '@tanstack/react-query';
import { useState, type FormEvent } from 'react';
import { useTranslation } from 'react-i18next';
import { ApiFailure } from '../../api/errors';
import { opKey, useOp, useOpMutation } from '../../api/query';
import { formatDateValue } from '../../views/list/widgets';
import { ErrorState, Loading, useToast } from '../../views/states/states';

interface PendingInvite {
  name: string;
  email: string;
  language: 'fr' | 'ar';
}

const SEP = ' · ';

export function CustomerPortalPanel({ rec }: { rec: { id: string; name: string } }) {
  const { t } = useTranslation('ventes');
  const toast = useToast();
  const qc = useQueryClient();

  const company = useOp(meCompany, {});
  const contacts = useOp(portalContactsList, { customerId: rec.id });
  const events = useOp(portalEventsList, { customerId: rec.id, limit: 15 });
  const invite = useOpMutation(portalContactsInvite);
  const revoke = useOpMutation(portalContactsRevoke);

  const [name, setName] = useState('');
  const [email, setEmail] = useState('');
  const [language, setLanguage] = useState<'fr' | 'ar'>('fr');
  const [confirming, setConfirming] = useState<PendingInvite | null>(null);
  const [localError, setLocalError] = useState<string | null>(null);

  if (company.isPending || contacts.isPending) return <Loading rows={3} />;
  if (company.error) return <ErrorState error={company.error} onRetry={() => void company.refetch()} />;
  if (contacts.error) return <ErrorState error={contacts.error} onRetry={() => void contacts.refetch()} />;

  const portalOn = company.data.customerPortal === true;

  function openConfirm(e: FormEvent) {
    e.preventDefault();
    setLocalError(null);
    const n = name.trim();
    const em = email.trim().toLowerCase();
    if (!n || !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(em)) {
      setLocalError(t('portal.errors.invalid_input'));
      return;
    }
    setConfirming({ name: n, email: em, language });
  }

  function submitInvite() {
    if (!confirming) return;
    invite.mutate(
      { customerId: rec.id, name: confirming.name, email: confirming.email, language: confirming.language },
      {
        onSuccess: () => {
          setConfirming(null);
          setName('');
          setEmail('');
          toast.success(t('portal.invited'));
          void qc.invalidateQueries({ queryKey: opKey(portalContactsList, { customerId: rec.id }) });
        },
        onError: (err) => {
          setConfirming(null);
          const code = err instanceof ApiFailure ? err.code : '';
          if (code === 'email_taken') setLocalError(t('portal.errors.email_taken'));
          else if (code === 'portal_disabled') setLocalError(t('portal.errors.portal_disabled'));
          else if (code === 'invalid_input') setLocalError(t('portal.errors.invalid_input'));
          else setLocalError(t('portal.errors.generic'));
        },
      },
    );
  }

  function doRevoke(contactId: string) {
    revoke.mutate(
      { contactId },
      {
        onSuccess: () => {
          toast.success(t('portal.revoked'));
          void qc.invalidateQueries({ queryKey: opKey(portalContactsList, { customerId: rec.id }) });
        },
      },
    );
  }

  return (
    <div className="mo-portal-panel">
      <div>
        <h3 className="o-settings__title">{t('portal.title')}</h3>
        <p className="o-settings__desc">{t('portal.help')}</p>
      </div>

      {!portalOn && (
        <div className="o-field__error" role="status">
          {t('portal.disabledBanner')}
        </div>
      )}

      {contacts.data.length === 0 ? (
        <p className="o-settings__desc">{t('portal.empty')}</p>
      ) : (
        <div className="mo-portal-list">
          {contacts.data.map((c) => {
            const visited = c.lastVisitAt ?? c.lastLoginAt;
            return (
              <div key={c.id} className="mo-portal-row">
                <div className="mo-portal-row__info">
                  <div className="mo-portal-row__title">{c.name}</div>
                  <div className="mo-portal-row__meta">
                    <bdi dir="ltr">{c.email}</bdi>
                  </div>
                  <div className="mo-portal-row__meta">
                    {c.active ? t('portal.activeBadge') : t('portal.revokedBadge')}
                    {SEP}
                    {visited ? t('portal.lastVisit', { date: formatDateValue(visited) }) : t('portal.neverVisited')}
                  </div>
                </div>
                {c.active && (
                  <button
                    type="button"
                    className="o-btn o-btn--secondary"
                    disabled={revoke.isPending}
                    onClick={() => doRevoke(c.id)}
                  >
                    {t('portal.revokeBtn')}
                  </button>
                )}
              </div>
            );
          })}
        </div>
      )}

      {confirming ? (
        <div className="mo-portal-confirm" role="region" aria-label={t('portal.confirmTitle')}>
          <div className="o-settings__title">{t('portal.confirmTitle')}</div>
          <p className="o-settings__desc">{t('portal.confirmBody')}</p>
          <div>
            <div className="mo-portal-row__meta">{t('portal.confirmClient')}</div>
            <div className="mo-portal-confirm__big">{rec.name}</div>
          </div>
          <div>
            <div className="mo-portal-row__meta">{t('portal.confirmEmail')}</div>
            <div className="mo-portal-confirm__big">
              <bdi dir="ltr">{confirming.email}</bdi>
            </div>
          </div>
          <div className="mo-portal-confirm__actions">
            <button
              type="button"
              className="o-btn o-btn--primary"
              disabled={invite.isPending}
              onClick={submitInvite}
            >
              {t('portal.confirmSend')}
            </button>
            <button
              type="button"
              className="o-btn o-btn--secondary"
              disabled={invite.isPending}
              onClick={() => setConfirming(null)}
            >
              {t('portal.confirmCancel')}
            </button>
          </div>
        </div>
      ) : (
        portalOn && (
          <form className="mo-portal-form" onSubmit={openConfirm} noValidate>
            <label className="o-field__label" htmlFor="mo-portal-name">
              {t('portal.name')}
            </label>
            <input
              id="mo-portal-name"
              className="o-field__input"
              type="text"
              maxLength={120}
              value={name}
              onChange={(e) => setName(e.target.value)}
            />
            <label className="o-field__label" htmlFor="mo-portal-email">
              {t('portal.email')}
            </label>
            <input
              id="mo-portal-email"
              className="o-field__input"
              type="email"
              dir="ltr"
              maxLength={254}
              value={email}
              onChange={(e) => setEmail(e.target.value)}
            />
            <label className="o-field__label" htmlFor="mo-portal-lang">
              {t('portal.language')}
            </label>
            <select
              id="mo-portal-lang"
              className="o-field__input"
              value={language}
              onChange={(e) => setLanguage(e.target.value as 'fr' | 'ar')}
            >
              <option value="fr">{t('portal.fr')}</option>
              <option value="ar">{t('portal.ar')}</option>
            </select>
            <button type="submit" className="o-btn o-btn--primary" disabled={invite.isPending}>
              {t('portal.inviteBtn')}
            </button>
          </form>
        )
      )}

      {localError && (
        <div className="o-field__error" role="alert">
          {localError}
        </div>
      )}

      <div>
        <h4 className="o-settings__title">{t('portal.recentVisits')}</h4>
        {!events.data || events.data.length === 0 ? (
          <p className="o-settings__desc">{t('portal.noVisits')}</p>
        ) : (
          <div className="mo-portal-list">
            {events.data.map((ev) => (
              <div key={ev.id} className="mo-portal-row">
                <div className="mo-portal-row__info">
                  <div className="mo-portal-row__title">{t(`portal.actions.${ev.action}`)}</div>
                  <div className="mo-portal-row__meta">
                    {ev.contactName}
                    {SEP}
                    <bdi dir="ltr">{formatDateValue(ev.at)}</bdi>
                  </div>
                </div>
              </div>
            ))}
          </div>
        )}
      </div>
    </div>
  );
}
