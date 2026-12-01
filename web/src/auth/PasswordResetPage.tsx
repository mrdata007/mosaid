// 0194 S4 password reset by e-mail (plan §7), built and switched off: the link to it is shown only when the
// server says it can send e-mail codes (POST /v1/web/password/reset/available; any other answer: hidden).
// Step 1: the e-mail (or phone) of the account -> the server answers the same for any contact; a code goes
// only to a CONFIRMED e-mail. Step 2, same browser: the 6-digit code + the new password (typed twice).
// It gives a new password and nothing else: no device, no session, the PIN unchanged; then the usual login
// (password + PIN). Values live in this component's state only.
import { PASSWORD_MAX, PASSWORD_MIN } from '@erp/contract';
import { useEffect, useId, useRef, useState, type FormEvent } from 'react';
import { useTranslation } from 'react-i18next';
import { ApiFailure } from '../api/errors';
import { AuthCard, AuthError } from './AuthCard';
import { authErrorKey } from './messages';
import { PIN_LENGTH, PinField } from './PinField';
import { useSession } from './session';
import { WeakPasswordFailure } from './web-api';

export function PasswordResetPage() {
  const { t } = useTranslation('auth');
  const s = useSession();
  const ids = { contact: useId(), password: useId(), again: useId(), counter: useId() };
  const [step, setStep] = useState<'contact' | 'code' | 'done'>('contact');
  const [contact, setContact] = useState('');
  const [code, setCode] = useState('');
  const [password, setPassword] = useState('');
  const [again, setAgain] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const passwordRef = useRef<HTMLInputElement>(null);
  const length = [...password.normalize('NFKC')].length;
  const lengthOk = length >= PASSWORD_MIN && length <= PASSWORD_MAX;

  const unavailable = (err: unknown) => err instanceof ApiFailure && err.code === 'recovery_unavailable';

  async function sendCode(e: FormEvent) {
    e.preventDefault();
    if (busy || contact.trim().length < 5) return;
    setBusy(true);
    setError(null);
    try {
      await s.auth.resetStart(contact.trim());
      setStep('code');
    } catch (err) {
      setError(unavailable(err) ? t('reset.unavailable') : t(authErrorKey(err)));
    } finally {
      setBusy(false);
    }
  }

  async function finish(e: FormEvent) {
    e.preventDefault();
    if (busy || code.length !== PIN_LENGTH || !lengthOk) return;
    if (password !== again) {
      setError(t('setup.passwordMismatch'));
      return;
    }
    setBusy(true);
    setError(null);
    try {
      await s.auth.resetFinish(code, password);
      setStep('done');
    } catch (err) {
      if (err instanceof WeakPasswordFailure) {
        setError(t(`setup.weak.${err.reason}`));
        passwordRef.current?.focus();
      } else if (err instanceof ApiFailure && err.code === 'invalid_code') setError(t('reset.badCode'));
      else setError(unavailable(err) ? t('reset.unavailable') : t(authErrorKey(err)));
    } finally {
      setCode('');
      setPassword('');
      setAgain('');
      setBusy(false);
    }
  }

  return (
    <AuthCard title={t('reset.title')}>
      {step === 'contact' && (
        <form className="mo-auth__form" onSubmit={sendCode} noValidate>
          <p className="mo-auth__help">{t('reset.help')}</p>
          <div className="mo-auth__field">
            <label htmlFor={ids.contact}>{t('reset.contact')}</label>
            <input
              id={ids.contact}
              className="mo-auth__input"
              type="text"
              inputMode="email"
              autoComplete="username"
              autoCapitalize="none"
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
            {t('reset.send')}
          </button>
        </form>
      )}
      {step === 'code' && (
        <form className="mo-auth__form" onSubmit={finish} noValidate>
          <p className="mo-auth__help">{t('reset.sent')}</p>
          <PinField label={t('reset.code')} value={code} onChange={setCode} invalid={error !== null} autoFocus />
          <div className="mo-auth__field">
            <label htmlFor={ids.password}>{t('setup.password')}</label>
            <input
              id={ids.password}
              ref={passwordRef}
              className="mo-auth__input"
              type="password"
              autoComplete="new-password"
              maxLength={512}
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              aria-describedby={ids.counter}
            />
            <p id={ids.counter} className="mo-auth__hint" data-ok={lengthOk ? 'true' : undefined} aria-live="polite">
              {t('setup.counter', { count: length, min: PASSWORD_MIN })}
            </p>
          </div>
          <div className="mo-auth__field">
            <label htmlFor={ids.again}>{t('setup.passwordAgain')}</label>
            <input
              id={ids.again}
              className="mo-auth__input"
              type="password"
              autoComplete="new-password"
              maxLength={512}
              value={again}
              onChange={(e) => setAgain(e.target.value)}
            />
          </div>
          <p className="mo-auth__hint">{t('setup.passwordHelp')}</p>
          <AuthError text={error} />
          <button className="mo-auth__submit" type="submit" disabled={busy || code.length !== PIN_LENGTH || !lengthOk || again.length === 0}>
            {t('reset.save')}
          </button>
          <button className="mo-auth__secondary" type="button" onClick={() => (setStep('contact'), setError(null))}>
            {t('reset.again')}
          </button>
        </form>
      )}
      {step === 'done' && <p className="mo-auth__help">{t('reset.done')}</p>}
      <button className="mo-auth__secondary" type="button" onClick={() => void s.refresh()}>
        {t('reset.back')}
      </button>
    </AuthCard>
  );
}

/**
 * "Mot de passe oublié ?" under the password login. Hidden unless the server says it can send e-mail codes
 * (default hidden; an error, an odd answer or a slow network keep it hidden).
 */
export function ForgotPasswordLink() {
  const { t } = useTranslation('auth');
  const s = useSession();
  const [available, setAvailable] = useState(false);
  useEffect(() => {
    let live = true;
    void s.auth.mailAvailable().then((ok) => {
      if (live) setAvailable(ok === true);
    });
    return () => {
      live = false;
    };
  }, [s.auth]);
  if (!available) return null;
  // only under the password sign-in (split screen): a quiet text link under the one main button
  return (
    <button className="mo-auth__textlink mo-auth__forgot" type="button" onClick={() => s.go('reset')}>
      {t('reset.link')}
    </button>
  );
}
