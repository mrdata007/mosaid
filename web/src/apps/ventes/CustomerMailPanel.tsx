// Ventes › Clients › tab "E-mails" (design docs/superpowers/specs/2026-11-20-email-notifications-design.md):
// the customer's address, language (Arabic e-mails come later: French until then) and "no automatic e-mails".
// Read with customers.get_mail (partners.view); saved together by customers.set_mail (partners.edit); read only
// without partners.edit. An empty address is saved as none.
import { customersGetMail, customersSetMail } from '@erp/contract';
import { useQueryClient } from '@tanstack/react-query';
import { useState, type FormEvent } from 'react';
import { useTranslation } from 'react-i18next';
import { ApiFailure } from '../../api/errors';
import { opKey, useOp, useOpMutation } from '../../api/query';
import { usePermissions } from '../../shell/context';
import { InfoLabel } from '../../views/info/InfoHint';
import { ErrorState, Loading } from '../../views/states/states';
import './customer-needs.css';

interface Draft {
  email: string;
  language: 'fr' | 'ar';
  optedOut: boolean;
}

export function CustomerMailPanel({ rec }: { rec: { id: string } }) {
  const { t } = useTranslation('ventes');
  const canEdit = usePermissions().has('partners.edit');
  const q = useOp(customersGetMail, { customerId: rec.id });
  const save = useOpMutation(customersSetMail);
  const qc = useQueryClient();
  const [draft, setDraft] = useState<Draft | null>(null);
  const [saved, setSaved] = useState(false);
  if (q.isPending) return <Loading rows={2} />;
  if (q.error) return <ErrorState error={q.error} onRetry={() => void q.refetch()} />;
  const d: Draft = draft ?? { email: q.data.email ?? '', language: q.data.language, optedOut: q.data.optedOut };
  const change = (p: Partial<Draft>) => (setDraft({ ...d, ...p }), setSaved(false));
  function submit(e: FormEvent) {
    e.preventDefault();
    const email = d.email.trim();
    save.mutate(
      { customerId: rec.id, email: email === '' ? null : email, language: d.language, optedOut: d.optedOut },
      {
        onSuccess: () => {
          setDraft(null);
          setSaved(true);
          void qc.invalidateQueries({ queryKey: opKey(customersGetMail, { customerId: rec.id }) });
        },
      },
    );
  }
  const failure = save.error instanceof ApiFailure && save.error.code === 'invalid_input' ? t('mail.bad') : save.isError ? t('mail.error') : null;
  return (
    <form className="mo-mail__customer" onSubmit={submit} noValidate>
      <p className="o-settings__desc">
        <InfoLabel text={t('mail.helpLabel')} info={t('mail.help')} />
      </p>
      <label className="o-field__label" htmlFor="mo-customer-email">
        {t('mail.email')}
      </label>
      <input
        id="mo-customer-email"
        className="o-field__input"
        type="email"
        autoComplete="off"
        maxLength={254}
        disabled={!canEdit}
        value={d.email}
        onChange={(e) => change({ email: e.target.value })}
        aria-invalid={failure !== null}
      />
      <label className="o-field__label" htmlFor="mo-customer-language">
        {t('mail.language')}
      </label>
      <select id="mo-customer-language" className="o-field__input" disabled={!canEdit} value={d.language} onChange={(e) => change({ language: e.target.value as Draft['language'] })}>
        <option value="fr">{t('mail.fr')}</option>
        <option value="ar">{t('mail.ar')}</option>
      </select>
      <label className="o-field__label">
        <input type="checkbox" disabled={!canEdit} checked={d.optedOut} onChange={(e) => change({ optedOut: e.target.checked })} /> {t('mail.optout')}
      </label>
      {canEdit && (
        <button type="submit" className="o-btn o-btn--primary" disabled={save.isPending}>
          {t('mail.save')}
        </button>
      )}
      {saved && <div className="o-settings__desc">{t('mail.saved')}</div>}
      {failure && (
        <div className="o-settings__desc mo-voice__error" role="alert">
          {failure}
        </div>
      )}
    </form>
  );
}
