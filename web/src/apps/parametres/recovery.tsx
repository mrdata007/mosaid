// Paramètres généraux › "Récupération du compte" (0156), owner only: where the owner's recovery code may go
// when he forgets his PIN or is locked out — his phone (set when the account was made, last 4 digits shown)
// and an e-mail he sets here (recovery.set_email asks for the PIN again). A new e-mail is used only after
// he typed back the code sent to it (POST /v1/web/recovery/email/start + /finish). No other admin is needed.
// 0157: the owner picks SMS or e-mail (ChannelChoice); only that channel gets codes.
// E-mail only (Ali 2026-11-20: no SMS provider on the server, POST /v1/web/recovery/channels): the SMS choice
// is off, an owner with no verified e-mail is told to add one; a verified e-mail is shown as the route
// (0221: the server uses it whatever was stored). An e-mail route waiting for its check is said to be none.
import { recoveryGet, recoverySetChannel, recoverySetEmail, RecoveryEmail } from '@erp/contract';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useState, type FormEvent, type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { ApiFailure } from '../../api/errors';
import { useOp, useOpMutation } from '../../api/query';
import { useSession } from '../../auth/session';
import { withStepUp } from '../../auth/step-up';
import { ErrorState, Loading, useToast } from '../../views/states/states';
import { normalizeDigits } from '../../views/form/parse';

/** Verify the saved (unverified) e-mail: send a code, type it back. */
function EmailCheck({ onDone }: { onDone: () => void }) {
  const { t } = useTranslation('parametres');
  const s = useSession();
  const [sent, setSent] = useState(false);
  const [code, setCode] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const why = (e: unknown) => (e instanceof ApiFailure && e.code === 'recovery_unavailable' ? t('recovery.checkUnavailable') : t('recovery.checkBad'));

  async function send() {
    setBusy(true);
    setError(null);
    try {
      // 0194 STOP 3: the code start asks the PIN again when it is older than 5 minutes
      await withStepUp(s, () => s.auth.emailCheckStart());
      setSent(true);
    } catch (e) {
      setError(why(e));
    } finally {
      setBusy(false);
    }
  }
  async function check(e: FormEvent) {
    e.preventDefault();
    if (!/^[0-9]{6}$/.test(code)) return;
    setBusy(true);
    setError(null);
    try {
      await s.auth.emailCheckFinish(code);
      onDone();
    } catch (err) {
      setError(why(err));
    } finally {
      setCode('');
      setBusy(false);
    }
  }

  return (
    <div className="mo-admin__recovery">
      <div className="o-settings__desc">{t('recovery.unverified')}</div>
      {!sent ? (
        <button type="button" className="o-btn o-btn--secondary" disabled={busy} onClick={() => void send()}>
          {t('recovery.sendCheck')}
        </button>
      ) : (
        <form className="mo-admin__recovery" onSubmit={check} noValidate>
          <label className="o-settings__desc" htmlFor="mo-recovery-check">
            {t('recovery.checkCode')}
          </label>
          <input
            id="mo-recovery-check"
            className="o-field__input"
            inputMode="numeric"
            autoComplete="one-time-code"
            maxLength={6}
            value={code}
            onChange={(e) => setCode(normalizeDigits(e.target.value).replace(/[^0-9]/g, ''))}
          />
          <button type="submit" className="o-btn o-btn--primary" disabled={busy || code.length !== 6}>
            {t('recovery.checkConfirm')}
          </button>
        </form>
      )}
      {error && (
        <div className="o-settings__desc mo-voice__error" role="alert">
          {error}
        </div>
      )}
    </div>
  );
}

export function RecoveryBox({ wrap }: { wrap: (title: string, desc: string, body: ReactNode) => ReactNode }) {
  const { t } = useTranslation('parametres');
  const { t: tv } = useTranslation('views');
  const toast = useToast();
  const q = useOp(recoveryGet, {});
  const qc = useQueryClient();
  const save = useOpMutation(recoverySetEmail);
  const [draft, setDraft] = useState<string | null>(null);
  const [bad, setBad] = useState(false);
  const s = useSession();
  // What the server can send on; unknown (loading, failed) = as before, both offered.
  const channels = useQuery({ queryKey: ['recovery.channels'], queryFn: () => s.auth.recoveryChannels(), retry: false, staleTime: Infinity });
  const emailOnly = channels.data !== undefined && channels.data.email && !channels.data.sms;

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
      {
        onSuccess: () => {
          setDraft(null);
          void qc.invalidateQueries({ queryKey: [recoveryGet.name] });
          toast.success(tv('form.saved'));
        },
      },
    );
  }

  const failure = save.error instanceof ApiFailure && save.error.code === 'email_taken' ? t('recovery.taken') : save.isError ? t('recovery.error') : null;
  const desc = q.data.phoneTail && !emailOnly ? t('recovery.help', { tail: q.data.phoneTail }) : t('recovery.helpNoPhone');

  return wrap(
    t('recovery.title'),
    desc,
    <>
      <form className="mo-admin__recovery" onSubmit={submit} noValidate>
        <label className="o-settings__desc" htmlFor="mo-recovery-email">
          {t('recovery.email')}
        </label>
        <input
          id="mo-recovery-email"
          className="o-field__input"
          type="email" dir="ltr"
          autoComplete="email"
          maxLength={254}
          value={value}
          onChange={(e) => (setDraft(e.target.value), setBad(false))}
          aria-invalid={bad || failure !== null}
        />
        <button type="submit" className="o-btn o-btn--secondary" disabled={save.isPending || value.trim() === current}>
          {t('recovery.save')}
        </button>
        {(bad || failure) && (
          <div className="o-settings__desc mo-voice__error" role="alert">
            {bad ? t('recovery.invalid') : failure}
          </div>
        )}
      </form>
      {current !== '' &&
        draft === null &&
        (q.data.emailVerified ? (
          <div className="o-settings__desc">{t('recovery.verified')}</div>
        ) : (
          <EmailCheck onDone={() => void qc.invalidateQueries({ queryKey: [recoveryGet.name] })} />
        ))}
      <ChannelChoice
        channel={q.data.channel}
        phoneTail={q.data.phoneTail}
        emailReady={q.data.email !== null && q.data.emailVerified}
        smsOff={emailOnly}
        onDone={() => void qc.invalidateQueries({ queryKey: [recoveryGet.name] })}
      />
    </>,
  );
}

/**
 * 0157: where the code goes, SMS or e-mail (Ali 2026-11-20). E-mail only once verified, so a working route
 * always stays; the SMS choice carries the plain warning that the e-mail is safer (SIM swap). PIN again.
 */
function ChannelChoice({
  channel,
  phoneTail,
  emailReady,
  smsOff,
  onDone,
}: {
  channel: 'sms' | 'email';
  phoneTail: string | null;
  emailReady: boolean;
  /** The server has no SMS provider: the SMS choice is off (e-mail only). */
  smsOff: boolean;
  onDone: () => void;
}) {
  const { t } = useTranslation('parametres');
  const set = useOpMutation(recoverySetChannel);
  const stored = set.isPending && set.variables ? set.variables.channel : channel;
  // 0221: with no SMS on the server a verified e-mail is the route whatever was stored: shown as such.
  const chosen = smsOff ? (emailReady ? 'email' : null) : stored;
  const pick = (c: 'sms' | 'email') => {
    if (c === chosen || set.isPending) return;
    set.mutate({ channel: c }, { onSettled: onDone });
  };
  const failure = set.error instanceof ApiFailure && set.error.code === 'email_unverified' ? t('recovery.channelEmailFirst') : set.isError ? t('recovery.error') : null;
  return (
    <fieldset className="mo-admin__choices mo-admin__recovery-channel">
      <legend className="o-settings__desc">{t('recovery.channel')}</legend>
      {smsOff && !emailReady && (
        <div className="o-settings__desc mo-admin__warn" role="status">
          {t('recovery.emailNeeded')}
        </div>
      )}
      {!smsOff && stored === 'email' && !emailReady && (
        <div className="o-settings__desc mo-admin__warn" role="status">
          {t('recovery.emailPending')}
        </div>
      )}
      <label className="mo-admin__choice">
        <input type="radio" name="recovery-channel" className="o-check" checked={chosen === 'sms'} disabled={phoneTail === null || smsOff} onChange={() => pick('sms')} />
        {smsOff ? t('recovery.channelSmsOff') : phoneTail ? t('recovery.channelSms', { tail: phoneTail }) : t('recovery.channelSmsNoPhone')}
        {!smsOff && <span className="o-settings__desc mo-admin__warn">{t('recovery.smsWarning')}</span>}
      </label>
      <label className="mo-admin__choice">
        <input type="radio" name="recovery-channel" className="o-check" checked={chosen === 'email'} disabled={!emailReady} onChange={() => pick('email')} />
        {t('recovery.channelEmail')}
        {!emailReady && <span className="o-settings__desc">{t('recovery.channelEmailFirst')}</span>}
      </label>
      {failure && (
        <div className="o-settings__desc mo-voice__error" role="alert">
          {failure}
        </div>
      )}
    </fieldset>
  );
}
