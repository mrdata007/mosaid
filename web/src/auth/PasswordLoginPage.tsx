// 0193 password login, on the "no device" screen (plan docs/superpowers/plans/2026-11-20-credential-onboarding.md
// §4-§5): the identifier (phone or e-mail) and the password (an access sheet's, or the person's own). A right
// password does not open a session: this browser becomes the person's device, then the session says what comes
// next (needs_setup -> SetupPage, signed_out -> the PIN). 0691 (GA-02): 'setup_pin' = the first sign-in resumed in
// a new browser after the password was saved (step 2) but before the PIN: straight to step 3. The password lives
// in this component's state only while it is typed (cleared after every try); the browser's password manager may
// keep it (autocomplete).
import { useId, useRef, useState, type FormEvent, type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { LoginIdentifier } from '@erp/contract';
import { ApiFailure } from '../api/errors';
import { AuthCard, AuthError } from './AuthCard';
import { SetupPage } from './SetupPage';
import { authErrorKey } from './messages';
import { ForgotPasswordLink } from './PasswordResetPage';
import { useSession } from './session';

/** The sentence of a refused password login (the server's code; anything else: the shared auth messages). */
const PASSWORD_ERRORS: Record<string, string> = {
  invalid_login: 'password.invalid',
  invalid_input: 'password.malformed',
  shared_device: 'password.sharedDevice',
  too_many: 'password.tooMany',
  pin_not_allowed: 'password.noPin',
  // 0691: an owner has no administrator to ask
  pin_not_allowed_owner: 'password.noPinOwner',
  busy: 'password.busy',
};

export function passwordLoginError(e: unknown): string | null {
  return e instanceof ApiFailure ? (PASSWORD_ERRORS[e.code] ?? null) : null;
}

export interface AccessSheet { login: string; password: string }

/** The password form and its prepared-sheet transition arrive in the same lazy screen. */
export function PasswordAccountPage({ help, children, onRestart }: { help: string; children: ReactNode; onRestart?: () => void }) {
  const { t } = useTranslation('auth');
  const [sheet, setSheet] = useState<AccessSheet | null>(null);
  if (sheet) return <SetupPage sheet={sheet} onRestart={() => { setSheet(null); onRestart?.(); }} />;
  return (
    <AuthCard title={t('noDevice.title')}>
      <p className="mo-auth__help">{help}</p>
      <PasswordLoginForm onPrepare={setSheet} />
      {children}
    </AuthCard>
  );
}

export function PasswordLoginForm({ onPrepare }: { onPrepare: (sheet: AccessSheet) => void }) {
  const { t } = useTranslation('auth');
  const s = useSession();
  const loginId = useId();
  const passwordId = useId();
  const [login, setLogin] = useState('');
  const [showPassword, setShowPassword] = useState(false);
  const [password, setPassword] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const loginRef = useRef<HTMLInputElement>(null);
  const passwordRef = useRef<HTMLInputElement>(null);
  const ready = LoginIdentifier.safeParse(login).success && password.length > 0;

  async function submit(e: FormEvent) {
    e.preventDefault();
    if (!ready || busy) return;
    setBusy(true);
    setError(null);
    try {
      const result = await s.auth.passwordLogin(login.trim(), password);
      if (result.next === 'prepare') {
        onPrepare({ login: login.trim(), password });
        return;
      }
      if (result.next === 'setup_pin') {
        s.go('setup_pin');
        return;
      }
      // needs_setup (an access sheet) or signed_out (type the PIN): the session says which
      await s.refresh();
    } catch (err) {
      const key = passwordLoginError(err);
      setError(key ? t(key as 'password.invalid') : t(authErrorKey(err)));
      // never leave the focus on the (disabled) button: the identifier if it was refused as typed, else the emptied password
      (err instanceof ApiFailure && err.code === 'invalid_input' ? loginRef : passwordRef).current?.focus();
    } finally {
      setPassword('');
      setBusy(false);
    }
  }

  return (
    <form className="mo-auth__form" onSubmit={submit} noValidate>
      <div className="mo-auth__field">
        <label htmlFor={loginId}>{t('password.login')}</label>
        <input
          id={loginId}
          ref={loginRef}
          className="mo-auth__input"
          type="text"
          dir="ltr"
          inputMode="email"
          autoComplete="username"
          autoCapitalize="none"
          spellCheck={false}
          maxLength={254}
          value={login}
          onChange={(e) => setLogin(e.target.value)}
          aria-invalid={error !== null}
          aria-describedby={`${loginId}-help`}
        />
        <p id={`${loginId}-help`} className="mo-auth__hint">
          {t('password.loginHelp')}
        </p>
      </div>
      <div className="mo-auth__field">
        <label htmlFor={passwordId}>{t('password.password')}</label>
        <input
          id={passwordId}
          ref={passwordRef}
          className="mo-auth__input"
          type={showPassword ? 'text' : 'password'}
          autoComplete="current-password"
          maxLength={512}
          value={password}
          onChange={(e) => setPassword(e.target.value)}
          aria-invalid={error !== null}
        />
      </div>
      <button className="mo-auth__reveal" type="button" aria-controls={passwordId} aria-pressed={showPassword} onClick={() => setShowPassword(!showPassword)}>
        {t(showPassword ? 'password.hide' : 'password.show')}
      </button>
      <AuthError text={error} />
      <button className="mo-auth__submit" type="submit" disabled={!ready || busy}>
        {t('password.submit')}
      </button>
      {/* 0194: shown only when the server can send e-mail codes */}
      <ForgotPasswordLink />
    </form>
  );
}
