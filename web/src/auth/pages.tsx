// The login screens: enrol (from the admin's link), choose PIN, login, no device, expired, locked.
import { useEffect, useRef, useState, type FormEvent } from 'react';
import { useTranslation } from 'react-i18next';
import { ApiFailure } from '../api/errors';
import { AuthCard, AuthError } from './AuthCard';
import { authErrorKey } from './messages';
import { PIN_LENGTH, PinField } from './PinField';
import { MAX_TRIES, useSession } from './session';

export function LoginPage() {
  const { t } = useTranslation('auth');
  const s = useSession();
  const [pin, setPin] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const wrong = useRef(0);

  async function submit(e: FormEvent) {
    e.preventDefault();
    if (pin.length !== PIN_LENGTH || busy) return;
    setBusy(true);
    setError(null);
    try {
      await s.auth.login(pin);
      wrong.current = 0;
      await s.signedIn();
    } catch (err) {
      if (err instanceof ApiFailure && err.code === 'new_pin_required') return s.go('choose_pin');
      if (err instanceof ApiFailure && err.code === 'invalid_login') {
        wrong.current += 1;
        if (wrong.current >= MAX_TRIES) return s.go('locked');
      }
      setError(t(authErrorKey(err)));
    } finally {
      setPin('');
      setBusy(false);
    }
  }

  return (
    <AuthCard title={t('login.title')}>
      <p className="mo-auth__hello">{s.displayName ? t('login.hello', { name: s.displayName }) : t('login.helloNoName')}</p>
      <form onSubmit={submit} noValidate>
        <PinField label={t('pin.label')} value={pin} onChange={setPin} invalid={error !== null} autoFocus />
        <AuthError text={error} />
        <button className="mo-auth__submit" type="submit" disabled={pin.length !== PIN_LENGTH || busy}>
          {t('pin.submit')}
        </button>
      </form>
    </AuthCard>
  );
}

export function ChoosePinPage() {
  const { t } = useTranslation('auth');
  const s = useSession();
  const [pin, setPin] = useState('');
  const [again, setAgain] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  async function submit(e: FormEvent) {
    e.preventDefault();
    if (pin.length !== PIN_LENGTH || again.length !== PIN_LENGTH || busy) return;
    if (pin !== again) {
      setError(t('choosePin.mismatch'));
      setAgain('');
      return;
    }
    setBusy(true);
    setError(null);
    try {
      await s.auth.choosePin(pin);
      await s.auth.login(pin);
      await s.signedIn();
    } catch (err) {
      setError(t(authErrorKey(err)));
    } finally {
      setPin('');
      setAgain('');
      setBusy(false);
    }
  }

  return (
    <AuthCard title={t('choosePin.title')}>
      <p className="mo-auth__help">{t('choosePin.help')}</p>
      <form onSubmit={submit} noValidate>
        <PinField label={t('pin.label')} value={pin} onChange={setPin} invalid={error !== null} autoFocus />
        <PinField label={t('pin.again')} value={again} onChange={setAgain} invalid={error !== null} />
        <AuthError text={error} />
        <button className="mo-auth__submit" type="submit" disabled={pin.length !== PIN_LENGTH || again.length !== PIN_LENGTH || busy}>
          {t('choosePin.submit')}
        </button>
      </form>
    </AuthCard>
  );
}

export function EnrolPage() {
  const { t } = useTranslation('auth');
  const s = useSession();
  const [error, setError] = useState<string | null>(null);
  const sent = useRef(false);

  useEffect(() => {
    if (sent.current) return; // a link code works once: never post it twice (StrictMode runs effects twice)
    sent.current = true;
    const code = s.enrolCode;
    if (!code) return; // malformed link: shown below without asking the server
    s.auth.enrol(code).then(
      (r) => s.go(r.needsPin ? 'choose_pin' : 'login'),
      (err: unknown) => setError(t(authErrorKey(err instanceof ApiFailure && err.code === 'invalid_input' ? new ApiFailure(401, 'invalid_code') : err))),
    );
  }, [s, t]);

  return (
    <AuthCard title={t('enrol.title')}>
      {error || !s.enrolCode ? <AuthError text={error ?? t('error.invalid_code')} /> : <p className="mo-auth__help">{t('enrol.working')}</p>}
    </AuthCard>
  );
}

export function NoDevicePage() {
  const { t } = useTranslation('auth');
  return (
    <AuthCard title={t('noDevice.title')}>
      <p className="mo-auth__help">{t('noDevice.help')}</p>
    </AuthCard>
  );
}

export function SessionExpiredPage() {
  const { t } = useTranslation('auth');
  const s = useSession();
  return (
    <AuthCard title={t('expired.title')}>
      <p className="mo-auth__help">{t('expired.help')}</p>
      <button className="mo-auth__submit" type="button" onClick={() => s.go('login')}>
        {t('expired.again')}
      </button>
    </AuthCard>
  );
}

export function LockedPage() {
  const { t } = useTranslation('auth');
  return (
    <AuthCard title={t('locked.title')}>
      <p className="mo-auth__help" role="alert">
        {t('locked.help')}
      </p>
    </AuthCard>
  );
}

export function SessionErrorPage() {
  const { t } = useTranslation('auth');
  const s = useSession();
  return (
    <AuthCard title={t('login.title')}>
      <AuthError text={t(authErrorKey(s.failure))} />
      <button className="mo-auth__submit" type="button" onClick={() => void s.refresh()}>
        {t('states.retry', { ns: 'common' })}
      </button>
    </AuthCard>
  );
}

export function SessionLoading() {
  const { t } = useTranslation('auth');
  return (
    <main className="mo-auth" aria-busy="true">
      <p className="mo-auth__help">{t('loading')}</p>
    </main>
  );
}
