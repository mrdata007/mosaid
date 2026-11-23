// Staff login (plan D1-bis): e-mail + password, nothing else, one request. Any failure says the same thing
// (the server answers the same bad_credentials). Nothing typed is kept: the inputs have no `name` (a native
// submit could not put them in a URL) and the password is cleared after each try.
// ChangePasswordPage: forced after a temporary password (session.mustChangePassword); nothing else answers
// before it. A new password is 12 to 128 characters (counted after NFKC, as the server does).
import { STAFF_PASSWORD_MAX, STAFF_PASSWORD_MIN } from '@erp/contract';
import { useId, useState, type FormEvent } from 'react';
import { useTranslation } from 'react-i18next';
import { AuthCardFrame as AuthCard, AuthError } from '../auth/AuthCardFrame';
import { adminErrorKey } from './api';
import { useAdminSession } from './session';

/** Characters of a password as the server counts them (code points after NFKC). */
export const passwordLength = (p: string): number => [...p.normalize('NFKC')].length;

function TextField({
  label,
  value,
  onChange,
  type,
  autoComplete,
  invalid,
}: {
  label: string;
  value: string;
  onChange: (v: string) => void;
  type: 'email' | 'password';
  autoComplete: string;
  invalid: boolean;
}) {
  const id = useId();
  return (
    <div className="mo-auth__field">
      <label htmlFor={id}>{label}</label>
      <input
        id={id}
        className="mo-auth__input"
        type={type}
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
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const ready = email.trim().includes('@') && password.length > 0 && !busy;

  async function submit(e: FormEvent) {
    e.preventDefault();
    if (!ready) return;
    setBusy(true);
    setError(null);
    try {
      await s.login(email, password);
    } catch (err) {
      setError(t(adminErrorKey(err)));
    } finally {
      setPassword('');
      setBusy(false);
    }
  }

  return (
    <AuthCard title={t('login.title')}>
      <p className="mo-auth__help">{s.expired ? t('login.expired') : t('login.help')}</p>
      <form onSubmit={submit} noValidate>
        <TextField label={t('login.email')} value={email} onChange={setEmail} type="email" autoComplete="username" invalid={error !== null} />
        <TextField label={t('login.password')} value={password} onChange={setPassword} type="password" autoComplete="current-password" invalid={error !== null} />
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
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const ready = current.length > 0 && next.length > 0 && again.length > 0 && !busy;

  async function submit(e: FormEvent) {
    e.preventDefault();
    if (!ready) return;
    const n = passwordLength(next);
    if (n < STAFF_PASSWORD_MIN) return setError(t('change.tooShort', { min: STAFF_PASSWORD_MIN }));
    if (n > STAFF_PASSWORD_MAX) return setError(t('change.tooLong', { max: STAFF_PASSWORD_MAX }));
    if (next !== again) return setError(t('change.mismatch'));
    if (next.normalize('NFKC') === current.normalize('NFKC')) return setError(t('change.same'));
    setBusy(true);
    setError(null);
    try {
      await s.changePassword(current, next);
    } catch (err) {
      setError(t(adminErrorKey(err)));
    } finally {
      setBusy(false);
    }
  }

  return (
    <AuthCard title={t('change.title')}>
      <p className="mo-auth__help">{t('change.help', { min: STAFF_PASSWORD_MIN, max: STAFF_PASSWORD_MAX })}</p>
      <form onSubmit={submit} noValidate>
        <TextField label={t('change.current')} value={current} onChange={setCurrent} type="password" autoComplete="current-password" invalid={error !== null} />
        <TextField label={t('change.next')} value={next} onChange={setNext} type="password" autoComplete="new-password" invalid={error !== null} />
        <TextField label={t('change.again')} value={again} onChange={setAgain} type="password" autoComplete="new-password" invalid={error !== null} />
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
