// Paramètres généraux › "Récupération du compte" (0156), owner only: where the owner's recovery code may go
// when he forgets his PIN or is locked out — his phone (set when the account was made, last 4 digits shown)
// and an e-mail he sets here (recovery.set_email asks for the PIN again). No other admin is needed.
import { recoveryGet, recoverySetEmail, RecoveryEmail } from '@erp/contract';
import { useQueryClient } from '@tanstack/react-query';
import { useState, type FormEvent, type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { ApiFailure } from '../../api/errors';
import { useOp, useOpMutation } from '../../api/query';
import { ErrorState, Loading } from '../../views/states/states';

export function RecoveryBox({ wrap }: { wrap: (title: string, desc: string, body: ReactNode) => ReactNode }) {
  const { t } = useTranslation('parametres');
  const q = useOp(recoveryGet, {});
  const qc = useQueryClient();
  const save = useOpMutation(recoverySetEmail);
  const [draft, setDraft] = useState<string | null>(null);
  const [bad, setBad] = useState(false);

  if (q.isPending) return <Loading rows={1} />;
  if (q.error) return <ErrorState error={q.error} onRetry={() => void q.refetch()} />;
  const current = q.data.email ?? '';
  const value = draft ?? current;

  function submit(e: FormEvent) {
    e.preventDefault();
    const trimmed = value.trim();
    if (trimmed === current) return;
    const parsed = trimmed === '' ? null : RecoveryEmail.safeParse(trimmed);
    if (parsed && !parsed.success) return setBad(true);
    setBad(false);
    save.mutate(
      { email: parsed ? parsed.data : null },
      { onSuccess: () => (setDraft(null), void qc.invalidateQueries({ queryKey: [recoveryGet.name] })) },
    );
  }

  const failure = save.error instanceof ApiFailure && save.error.code === 'email_taken' ? t('recovery.taken') : save.isError ? t('recovery.error') : null;
  const desc = q.data.phoneTail ? t('recovery.help', { tail: q.data.phoneTail }) : t('recovery.helpNoPhone');

  return wrap(
    t('recovery.title'),
    desc,
    <form className="mo-admin__recovery" onSubmit={submit} noValidate>
      <label className="o-settings__desc" htmlFor="mo-recovery-email">
        {t('recovery.email')}
      </label>
      <input
        id="mo-recovery-email"
        className="o-field__input"
        type="email"
        autoComplete="email"
        maxLength={254}
        value={value}
        onChange={(e) => (setDraft(e.target.value), setBad(false))}
        aria-invalid={bad || failure !== null}
      />
      <button type="submit" className="o-btn o-btn--primary" disabled={save.isPending || value.trim() === current}>
        {t('recovery.save')}
      </button>
      {(bad || failure) && (
        <div className="o-settings__desc mo-voice__error" role="alert">
          {bad ? t('recovery.invalid') : failure}
        </div>
      )}
    </form>,
  );
}
