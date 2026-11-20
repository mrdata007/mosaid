// Staff login (plan D1): login name + passphrase + the 6-digit code of the authenticator app, one request.
// Any failure says the same thing (the server answers the same bad_credentials). Nothing typed is kept:
// the inputs have no `name` (a native submit could not put them in a URL) and are cleared after each try.
// ChangePasswordPage: forced at first login (session.mustChangePassword); nothing else answers before it.
import { STAFF_PASSPHRASE_MIN } from '@erp/contract';
import { useId, useState, type FormEvent } from 'react';
import { useTranslation } from 'react-i18next';
import { AuthCard, AuthError } from '../auth/AuthCard';
import { PIN_LENGTH, PinField } from '../auth/PinField';
import { adminErrorKey } from './api';
import { useAdminSession } from './session';

function TextField({ label, value, onChange, secret, autoComplete, invalid }: { label: string; value: string; onChange: (v: string) => void; secret?: boolean; autoComplete: string; invalid: boolean }) {
  const id = useId();
  return (
    <div className="mo-auth__field">
      <label htmlFor={id}>{label}</label>
      <input
        id={id}
        className="mo-auth__input"
        type={secret ? 'password' : 'text'}
        autoComplete={autoComplete}
        autoCapitalize="off"
        spellCheck={false}
        aria-invalid={invalid}
        value={value}
        onChange={(e) => onChange(e.target.value)}
      />
    </div>
  );
}

export function LoginPage() {
  const { t } = useTranslation('admin');
  const s = useAdminSession();
  const [login, setLogin] = useState('');
  const [password, setPassword] = useState('');
  const [code, setCode] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const ready = login.trim().length >= 2 && password.length > 0 && code.length === PIN_LENGTH && !busy;

  async function submit(e: FormEvent) {
    e.preventDefault();
    if (!ready) return;
    setBusy(true);
    setError(null);
    try {
      await s.login(login, password, code);
    } catch (err) {
      setError(t(adminErrorKey(err)));
    } finally {
      setPassword('');
      setCode('');
      setBusy(false);
    }
  }

  return (
    <AuthCard title={t('login.title')}>
      <p className="mo-auth__help">{s.expired ? t('login.expired') : t('login.help')}</p>
      <form onSubmit={submit} noValidate>
        <TextField label={t('login.login')} value={login} onChange={setLogin} autoComplete="username" invalid={error !== null} />
        <TextField label={t('login.password')} value={password} onChange={setPassword} secret autoComplete="current-password" invalid={error !== null} />
        <PinField label={t('login.code')} value={code} onChange={setCode} invalid={error !== null} />
        <AuthError text={error} />
        <button className="mo-auth__submit" type="submit" disabled={!ready}>
          {t('login.submit')}
        </button>
      </form>
    </AuthCard>
  );
}

export function ChangePasswordPage() {
  const { t } = useTranslation('admin');
  const s = useAdminSession();
  const [current, setCurrent] = useState('');
  const [next, setNext] = useState('');
  const [again, setAgain] = useState('');
  const [code, setCode] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const ready = current.length > 0 && next.length > 0 && again.length > 0 && code.length === PIN_LENGTH && !busy;

  async function submit(e: FormEvent) {
    e.preventDefault();
    if (!ready) return;
    if (next.length < STAFF_PASSPHRASE_MIN) return setError(t('change.tooShort', { min: STAFF_PASSPHRASE_MIN }));
    if (next !== again) return setError(t('change.mismatch'));
    if (next === current) return setError(t('change.same'));
    setBusy(true);
    setError(null);
    try {
      await s.changePassword(current, next, code);
    } catch (err) {
      setError(t(adminErrorKey(err)));
    } finally {
      setCode('');
      setBusy(false);
    }
  }

  return (
    <AuthCard title={t('change.title')}>
      <p className="mo-auth__help">{t('change.help', { min: STAFF_PASSPHRASE_MIN })}</p>
      <form onSubmit={submit} noValidate>
        <TextField label={t('change.current')} value={current} onChange={setCurrent} secret autoComplete="current-password" invalid={error !== null} />
        <TextField label={t('change.next')} value={next} onChange={setNext} secret autoComplete="new-password" invalid={error !== null} />
        <TextField label={t('change.again')} value={again} onChange={setAgain} secret autoComplete="new-password" invalid={error !== null} />
        <PinField label={t('change.code')} value={code} onChange={setCode} invalid={error !== null} />
        <AuthError text={error} />
        <button className="mo-auth__submit" type="submit" disabled={!ready}>
          {t('change.submit')}
        </button>
        <button className="mo-auth__secondary mo-adm-gap" type="button" onClick={() => void s.logout()}>
          {t('user.logout')}
        </button>
      </form>
    </AuthCard>
  );
}
