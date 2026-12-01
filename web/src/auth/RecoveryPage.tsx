// Owner recovery (0156): the owner who forgot his PIN or is locked out types the phone number or the
// e-mail of his account, gets a 6-digit code there, types it in this same browser, then chooses a new PIN
// (ChoosePinPage, through refresh: the browser is now his device with the PIN right). No other admin is
// needed. The server answers the same for any contact (it never tells whether it is an owner's).
// E-mail only (no SMS provider on the server, POST /v1/web/recovery/channels): the page asks for the
// verified e-mail, and a phone number gets the plain "add and verify an e-mail" sentence (the same for
// every number, here and on the server: 409 recovery_email_only).
import { useEffect, useState, type FormEvent } from 'react';
import { useTranslation } from 'react-i18next';
import { ApiFailure } from '../api/errors';
import { AuthCard, AuthError } from './AuthCard';
import { authErrorKey } from './messages';
import { PIN_LENGTH, PinField } from './PinField';
import { useSession } from './session';

export function RecoveryPage() {
  const { t } = useTranslation('auth');
  const s = useSession();
  const [step, setStep] = useState<'contact' | 'code'>('contact');
  const [contact, setContact] = useState('');
  const [code, setCode] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  // Until the server says otherwise (or if it cannot say): phone or e-mail, as before.
  const [emailOnly, setEmailOnly] = useState(false);

  useEffect(() => {
    let live = true;
    s.auth.recoveryChannels().then(
      (c) => live && setEmailOnly(c.email && !c.sms),
      () => undefined,
    );
    return () => {
      live = false;
    };
  }, [s.auth]);

  const fail = (err: unknown) =>
    setError(
      err instanceof ApiFailure && err.code === 'recovery_unavailable'
        ? t('recover.unavailable')
        : err instanceof ApiFailure && err.code === 'shared_device'
          ? t('password.sharedDevice')
          : err instanceof ApiFailure && err.code === 'recovery_email_only'
            ? t('recover.emailOnly')
            : t(authErrorKey(err)),
    );

  async function sendCode(e: FormEvent) {
    e.preventDefault();
    if (busy || contact.trim().length < 5) return;
    // Only the typed text decides (never whether an account exists).
    if (emailOnly && !contact.includes('@')) return setError(t('recover.emailOnly'));
    setBusy(true);
    setError(null);
    try {
      await s.auth.recoveryStart(contact.trim());
      setStep('code');
    } catch (err) {
      fail(err);
    } finally {
      setBusy(false);
    }
  }

  async function checkCode(e: FormEvent) {
    e.preventDefault();
    if (busy || code.length !== PIN_LENGTH) return;
    setBusy(true);
    setError(null);
    try {
      await s.auth.recoveryFinish(code);
      await s.refresh();
    } catch (err) {
      if (err instanceof ApiFailure && err.code === 'invalid_code') setError(t('recover.badCode'));
      else fail(err);
    } finally {
      setCode('');
      setBusy(false);
    }
  }

  function anotherCode() {
    setStep('contact');
    setError(null);
  }

  return (
    <AuthCard title={t('recover.title')}>
      {step === 'contact' ? (
        <form onSubmit={sendCode} noValidate>
          <p className="mo-auth__help">{emailOnly ? t('recover.helpEmailOnly') : t('recover.help')}</p>
          <div className="mo-auth__field">
            <label htmlFor="mo-recover-contact">{emailOnly ? t('recover.contactEmailOnly') : t('recover.contact')}</label>
            <input
              id="mo-recover-contact"
              className="mo-auth__input"
              type="text"
              inputMode="email"
              autoComplete="off"
              spellCheck={false}
              maxLength={254}
              value={contact}
              onChange={(e) => setContact(e.target.value)}
              aria-invalid={error !== null}
              autoFocus
            />
          </div>
          <AuthError text={error} />
          <button className="mo-auth__submit" type="submit" disabled={busy || contact.trim().length < 5}>
            {t('recover.send')}
          </button>
        </form>
      ) : (
        <form onSubmit={checkCode} noValidate>
          <p className="mo-auth__help">{emailOnly ? t('recover.sentEmailOnly') : t('recover.sent')}</p>
          <PinField label={t('recover.code')} value={code} onChange={setCode} invalid={error !== null} autoFocus />
          <AuthError text={error} />
          <button className="mo-auth__submit" type="submit" disabled={busy || code.length !== PIN_LENGTH}>
            {t('recover.check')}
          </button>
          <button className="mo-auth__secondary" type="button" onClick={anotherCode}>
            {t('recover.again')}
          </button>
        </form>
      )}
      <button className="mo-auth__secondary" type="button" onClick={() => void s.refresh()}>
        {t('recover.back')}
      </button>
    </AuthCard>
  );
}

/** The link to it, under the login, "no device" and "locked" screens. Only an owner can use it. */
/** 'link': a quiet text link (the split password sign-in); default: the outlined button of the PIN screens. */
export function RecoverLink({ variant = 'button' }: { variant?: 'button' | 'link' }) {
  const { t } = useTranslation('auth');
  const s = useSession();
  return (
    <button className={variant === 'link' ? 'mo-auth__textlink' : 'mo-auth__secondary'} type="button" onClick={() => s.go('recover')}>
      {t('recover.link')}
    </button>
  );
}
