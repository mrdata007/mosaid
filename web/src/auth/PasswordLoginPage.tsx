// 0193 password login, on the "no device" screen (plan docs/superpowers/plans/2026-11-20-credential-onboarding.md
// §4-§5): the identifier (phone or e-mail) and the password (an access sheet's, or the person's own). A right
// password does not open a session: this browser becomes the person's device, then the session says what comes
// next (needs_setup -> SetupPage, signed_out -> the PIN). 0691 (GA-02): 'setup_pin' = the first sign-in resumed in
// a new browser after the password was saved (step 2) but before the PIN: straight to step 3. The password lives
// in this component's state only while it is typed (cleared after every try); the browser's password manager may
// keep it (autocomplete).
import { useId, useRef, useState, type FormEvent } from 'react';
import { useTranslation } from 'react-i18next';
import { LoginIdentifier } from '@erp/contract';
import { ApiFailure } from '../api/errors';
import { BoxIcon, ColumnsIcon, EyeIcon, EyeOffIcon, GearIcon, HelmetIcon, LedgerIcon, LockIcon, MosaidMark, TableIcon } from '../views/icons-shell';
import { AuthError } from './AuthCard';
import { authErrorKey } from './messages';
import { ForgotPasswordLink } from './ForgotPasswordLink';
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

export function PasswordLoginForm({ onPrepare, onDone }: { onPrepare: (sheet: AccessSheet) => void; onDone?: () => void }) {
  const { t } = useTranslation('auth');
  const s = useSession();
  const loginId = useId();
  const passwordId = useId();
  const missingId = useId();
  const [login, setLogin] = useState('');
  const [showPassword, setShowPassword] = useState(false);
  const [password, setPassword] = useState('');
  const [error, setError] = useState<string | null>(null);
  // the refused sign-in marks both fields (the server does not say which one is wrong); a network or busy error marks none
  const [fieldsRefused, setFieldsRefused] = useState(false);
  // shown when the identifier is left half typed (the same rule that keeps Continuer off)
  const [loginHelpError, setLoginHelpError] = useState(false);
  const [busy, setBusy] = useState(false);
  const loginRef = useRef<HTMLInputElement>(null);
  const passwordRef = useRef<HTMLInputElement>(null);
  const loginValid = LoginIdentifier.safeParse(login).success;
  const ready = loginValid && password.length > 0;
  // why Continuer is off, said under it (DESIGN.md: a disabled button is never the only explanation)
  const missing = ready || busy ? null : loginValid ? 'password.needPassword' : password ? 'password.needLogin' : 'password.needBoth';

  async function submit(e: FormEvent) {
    e.preventDefault();
    if (!ready || busy) return;
    setBusy(true);
    setError(null);
    setFieldsRefused(false);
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
      onDone?.();
    } catch (err) {
      const key = passwordLoginError(err);
      setError(key ? t(key as 'password.invalid') : t(authErrorKey(err)));
      setFieldsRefused(err instanceof ApiFailure && (err.code === 'invalid_login' || err.code === 'invalid_input'));
      // never leave the focus on the (disabled) button: the identifier if it was refused as typed, else the emptied password
      (err instanceof ApiFailure && err.code === 'invalid_input' ? loginRef : passwordRef).current?.focus();
    } finally {
      setPassword('');
      setBusy(false);
    }
  }

  const loginInvalid = loginHelpError || fieldsRefused;
  return (
    <form className="mo-auth__form" onSubmit={submit} noValidate aria-busy={busy}>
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
          autoCorrect="off"
          spellCheck={false}
          enterKeyHint="next"
          maxLength={254}
          value={login}
          onChange={(e) => {
            setLogin(e.target.value);
            setFieldsRefused(false);
            if (loginHelpError && LoginIdentifier.safeParse(e.target.value).success) setLoginHelpError(false);
          }}
          onBlur={() => setLoginHelpError(login.trim() !== '' && !loginValid)}
          // the keyboard's "next" key: on to the password while it is still empty (the form cannot be sent yet)
          onKeyDown={(e) => {
            if (e.key === 'Enter' && password === '') {
              e.preventDefault();
              passwordRef.current?.focus();
            }
          }}
          aria-invalid={loginInvalid}
          aria-describedby={`${loginId}-help`}
        />
        <p id={`${loginId}-help`} className={loginHelpError ? 'mo-auth__hint mo-auth__hint--error' : 'mo-auth__hint'} aria-live="polite">
          {t(loginHelpError ? 'password.loginInvalid' : 'password.loginHelp')}
        </p>
      </div>
      <div className="mo-auth__field">
        <label htmlFor={passwordId}>{t('password.password')}</label>
        <div className="mo-auth__control">
          <input
            id={passwordId}
            ref={passwordRef}
            className="mo-auth__input"
            type={showPassword ? 'text' : 'password'}
            autoComplete="current-password"
            enterKeyHint="go"
            maxLength={512}
            value={password}
            onChange={(e) => {
              setPassword(e.target.value);
              setFieldsRefused(false);
            }}
            aria-invalid={fieldsRefused}
          />
          {/* one name, its state said by aria-pressed (the eye changes with it); text, not aria-label, so the field keeps its own label */}
          <button className="mo-auth__eye" type="button" aria-controls={passwordId} aria-pressed={showPassword} title={t('password.show')} onClick={() => setShowPassword(!showPassword)}>
            {showPassword ? <EyeOffIcon className="mo-auth__eye-icon" /> : <EyeIcon className="mo-auth__eye-icon" />}
            <span className="mo-auth__hidden">{t('password.show')}</span>
          </button>
        </div>
      </div>
      <AuthError text={error} />
      <button className="mo-auth__submit" type="submit" disabled={!ready || busy} aria-busy={busy} aria-describedby={missing ? missingId : undefined}>
        {busy && <span className="mo-auth__spinner" aria-hidden="true" />}
        {t(busy ? 'password.working' : 'password.submit')}
      </button>
      {missing && (
        <p id={missingId} className="mo-auth__hint">
          {t(missing)}
        </p>
      )}
      {/* 0194: shown only when the server can send e-mail codes */}
      <ForgotPasswordLink />
    </form>
  );
}

/** The modules named on mosaid.ma, with the landing page's drawings. */
const APPS = [
  ['noDevice.app1', LedgerIcon],
  ['noDevice.app2', BoxIcon],
  ['noDevice.app3', TableIcon],
  ['noDevice.app4', ColumnsIcon],
  ['noDevice.app5', HelmetIcon],
  ['noDevice.app6', GearIcon],
] as const;

/**
 * The other half of the split sign-in screen, in the mosaid.ma style (Ali, 2026-12-01): the badge with the mark, a wide
 * uppercase headline and one plain line, the modules as white tiles, the deep indigo band with the one security fact.
 * True facts only, no certification claim.
 */
export function SignInAside() {
  const { t } = useTranslation('auth');
  return (
    <aside className="mo-auth__aside" aria-labelledby="mo-auth-pitch">
      <p className="mo-auth__badge">
        <MosaidMark className="mo-auth__badge-mark" />
        {t('noDevice.badge')}
      </p>
      <div className="mo-auth__pitch">
        <h2 id="mo-auth-pitch" className="mo-auth__pitch-title">
          {t('noDevice.pitchTitle')}
        </h2>
        <p className="mo-auth__pitch-lead">{t('noDevice.langs')}</p>
        <ul className="mo-auth__apps">
          {APPS.map(([key, Icon]) => (
            <li key={key} className="mo-auth__app">
              <Icon className="mo-auth__app-icon" />
              {t(key)}
            </li>
          ))}
        </ul>
      </div>
      <div className="mo-auth__trust">
        <div className="mo-auth__band">
          <p className="mo-auth__trust-line">
            <LockIcon className="mo-auth__trust-icon" />
            {t('noDevice.trust')}
          </p>
        </div>
        <p className="mo-auth__publisher">{t('noDevice.publisher')}</p>
      </div>
    </aside>
  );
}
