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
import { useEffect, useRef, useState, type FormEvent, type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { ApiFailure } from '../../api/errors';
import { useOp, useOpMutation } from '../../api/query';
import { useSession } from '../../auth/session';
import { withStepUp } from '../../auth/step-up';
import { CheckIcon, ClockIcon, PhoneIcon, SaveIcon } from '../../views/icons';
import { base, stroke } from '../../views/icons-shell';
import { ErrorState, Loading, useToast } from '../../views/states/states';
import './recovery.css';

function MailIcon() {
  return (
    <svg {...base}>
      <rect {...stroke} x="1.5" y="3" width="13" height="10" rx="2" />
      <path {...stroke} d="m2 4 6 5 6-5" />
    </svg>
  );
}

/** Verify the saved (unverified) e-mail: send a code, type it back. */
function EmailCheck({ onDone }: { onDone: () => void }) {
  const { t } = useTranslation('parametres');
  const s = useSession();
  const [sent, setSent] = useState(false);
  const [code, setCode] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const codeInput = useRef<HTMLInputElement>(null);
  useEffect(() => {
    if (sent) codeInput.current?.focus();
  }, [sent, error]);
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
    <div className="mo-recovery__verification">
      {!sent ? (
        <>
          <p>{t('recovery.unverified')}</p>
          <button type="button" className="o-btn o-btn--primary" disabled={busy} aria-busy={busy} onClick={() => void send()}>
            <MailIcon /> {t('recovery.sendCheck')}
          </button>
        </>
      ) : (
        <form className="mo-recovery__form" onSubmit={check} noValidate>
          <label htmlFor="mo-recovery-check">{t('recovery.checkCode')}</label>
          <input
            id="mo-recovery-check"
            ref={codeInput}
            className="o-field__input"
            dir="ltr"
            inputMode="numeric"
            autoComplete="one-time-code"
            maxLength={6}
            value={code}
            required
            aria-invalid={error !== null}
            aria-describedby={error ? 'mo-recovery-check-error' : 'mo-recovery-check-hint'}
            onChange={(e) => setCode(e.target.value.replace(/[^0-9]/g, ''))}
          />
          <button type="submit" className="o-btn o-btn--primary" disabled={busy || code.length !== 6} aria-busy={busy}>
            <CheckIcon /> {t('recovery.checkConfirm')}
          </button>
          {!error && <span className="mo-recovery__hint" id="mo-recovery-check-hint">{t('recovery.checkHint')}</span>}
        </form>
      )}
      {error && <p className="mo-recovery__error" id="mo-recovery-check-error" role="alert">{error}</p>}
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

  if (q.isPending) return <Loading rows={4} />;
  if (q.error) return <ErrorState error={q.error} onRetry={() => void q.refetch()} />;
  const current = q.data.email ?? '';
  const value = draft ?? current;
  const changed = value.trim() !== current;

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

  // A slow rejection belongs to the attempted address, even if the owner has already edited it.
  const rejected = changed && save.isError && value.trim().toLowerCase() === (save.variables?.email ?? '');
  const failure = rejected ? t(save.error.code === 'email_taken' ? 'recovery.taken' : 'recovery.error') : null;
  const desc = q.data.phoneTail && !emailOnly ? t('recovery.help', { tail: q.data.phoneTail }) : t('recovery.helpNoPhone');

  return wrap(
    t('recovery.title'),
    desc,
    <>
      <div className="mo-recovery">
        <form className="mo-recovery__form" onSubmit={submit} noValidate>
          <div className="mo-recovery__label">
            <label htmlFor="mo-recovery-email">{t('recovery.email')}</label>
            {current !== '' && !changed && (
              <span className="mo-recovery__badge" data-verified={q.data.emailVerified}>
                {q.data.emailVerified ? <CheckIcon /> : <ClockIcon />}
                {q.data.emailVerified ? t('recovery.verified') : t('recovery.pending')}
              </span>
            )}
          </div>
          <input
            id="mo-recovery-email"
            className="o-field__input"
            type="email" dir="ltr"
            autoComplete="email"
            placeholder={t('recovery.example')}
            maxLength={254}
            value={value}
            onChange={(e) => {
              setDraft(e.target.value);
              setBad(false);
              if (save.isError) save.reset();
            }}
            aria-invalid={bad || failure !== null}
            aria-describedby={bad || failure ? 'mo-recovery-email-error' : undefined}
          />
          {(current === '' || changed || save.isPending) && (
            <button
              type="submit" className="o-btn o-btn--primary"
              disabled={save.isPending || !changed}
              aria-busy={save.isPending}
            >
              <SaveIcon /> {t('recovery.save')}
            </button>
          )}
          {(bad || failure) && (
            <p className="mo-recovery__error" id="mo-recovery-email-error" role="alert">
              {bad ? t('recovery.invalid') : failure}
            </p>
          )}
        </form>
        {current !== '' && !changed && !q.data.emailVerified && (
          <EmailCheck onDone={() => void qc.invalidateQueries({ queryKey: [recoveryGet.name] })} />
        )}
      </div>
      <ChannelChoice
        channel={q.data.channel}
        phoneTail={q.data.phoneTail}
        emailReady={q.data.email !== null && q.data.emailVerified}
        hasEmail={current !== ''}
        smsOff={emailOnly}
        onDone={() => qc.invalidateQueries({ queryKey: [recoveryGet.name] })}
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
  hasEmail,
  smsOff,
  onDone,
}: {
  channel: 'sms' | 'email';
  phoneTail: string | null;
  emailReady: boolean;
  hasEmail: boolean;
  /** The server has no SMS provider: the SMS choice is off (e-mail only). */
  smsOff: boolean;
  onDone: () => Promise<void>;
}) {
  const { t } = useTranslation('parametres');
  const set = useOpMutation(recoverySetChannel);
  // A successful write can finish before the query has returned the new channel.
  const [changing, setChanging] = useState<'sms' | 'email' | null>(null);
  const stored = set.isError ? channel : changing ?? channel;
  // 0221: with no SMS on the server a verified e-mail is the route whatever was stored: shown as such.
  const chosen = smsOff ? (emailReady ? 'email' : null) : stored;
  const pick = (c: 'sms' | 'email') => {
    if (c === chosen || changing !== null || set.isPending) return;
    setChanging(c);
    set.mutate({ channel: c }, {
      onSettled: () => { void onDone().finally(() => setChanging(null)); },
    });
  };
  const failure = set.error instanceof ApiFailure && set.error.code === 'email_unverified' ? t('recovery.channelEmailFirst') : set.isError ? t('recovery.error') : null;
  return (
    <fieldset className="mo-recovery__channels" aria-busy={changing !== null}>
      <legend>{t('recovery.channel')}</legend>
      {smsOff && !emailReady && (
        <p className="mo-recovery__hint" role="status">{t(hasEmail ? 'recovery.verifyNeeded' : 'recovery.emailNeeded')}</p>
      )}
      {!smsOff && stored === 'email' && !emailReady && (
        <p className="mo-recovery__hint" role="status">{t('recovery.emailPending')}</p>
      )}
      <div className="mo-recovery__options">
        <label className="mo-recovery__choice">
          <input type="radio" name="recovery-channel" checked={chosen === 'sms'} disabled={phoneTail === null || smsOff} onChange={() => pick('sms')} />
          <PhoneIcon />
          <span>
            <strong>{smsOff ? t('recovery.channelSmsOff') : phoneTail ? t('recovery.channelSms', { tail: phoneTail }) : t('recovery.channelSmsNoPhone')}</strong>
            {!smsOff && <span className="mo-recovery__hint">{t('recovery.smsWarning')}</span>}
          </span>
          <span className="mo-recovery__radio" aria-hidden="true" />
        </label>
        <label className="mo-recovery__choice">
          <input type="radio" name="recovery-channel" checked={chosen === 'email'} disabled={!emailReady} onChange={() => pick('email')} />
          <MailIcon />
          <span>
            <strong>{t('recovery.channelEmail')}</strong>
            {!emailReady && <span className="mo-recovery__hint">{t(hasEmail ? 'recovery.channelEmailFirst' : 'recovery.missing')}</span>}
          </span>
          <span className="mo-recovery__radio" aria-hidden="true" />
        </label>
      </div>
      {failure && <p className="mo-recovery__error" role="alert">{failure}</p>}
    </fieldset>
  );
}
