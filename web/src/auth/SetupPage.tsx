// 0193 first connection (session state needs_setup: the browser an access sheet made). Nothing in the app opens
// before it: step 1 the e-mail typed twice, step 2 the person's own password typed twice (POST /v1/web/setup),
// then the existing PIN screens (choose the PIN if he has none, else type his PIN). The database enforces the
// order; this page only walks it. Rules shown in plain French: 12 characters or more, a live counter, no
// strength meter; the server's weak_password reason is said in words. Values live in this component only.
import { PASSWORD_MAX, PASSWORD_MIN, SetupEmail, type PasswordProblem, type z } from '@erp/contract';
import { useEffect, useId, useRef, useState, type FormEvent } from 'react';
import { useTranslation } from 'react-i18next';
import { ApiFailure } from '../api/errors';
import { EyeIcon, EyeOffIcon } from '../views/icons-shell';
import type { AccessSheet } from './PasswordLoginPage';
import { AuthCard, AuthError } from './AuthCard';
import { authErrorKey } from './messages';
import { useSession } from './session';
import { WeakPasswordFailure } from './web-api';

type Problem = z.output<typeof PasswordProblem>;
/** Where the focus goes after a refusal: the first bad or emptied field (never left on the body). */
type Field = 'email' | 'emailAgain' | 'password' | 'again' | 'restart';

/** Characters as the server counts them (NFKC, one per code point). */
export function passwordLength(value: string): number {
  return [...value.normalize('NFKC')].length;
}

/** `initial` (1380, the e-mailed activation link): the address the link went to and the person's name, already in the fields (he may change it). */
export function SetupPage({ sheet, onRestart, initial }: { sheet?: AccessSheet; onRestart?: () => void; initial?: { email: string; name: string } }) {
  const { t } = useTranslation('auth');
  const s = useSession();
  const [step, setStep] = useState<'email' | 'password'>('email');
  // a prefilled address goes in both fields only when it passes the same check the form applies (else the person types it)
  const startEmail = initial && SetupEmail.safeParse(initial.email).success ? initial.email : '';
  const [email, setEmail] = useState(startEmail);
  const [emailAgain, setEmailAgain] = useState(startEmail);
  const [showPassword, setShowPassword] = useState(false);
  const [password, setPassword] = useState('');
  const [again, setAgain] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [dead, setDead] = useState(false);
  const [busy, setBusy] = useState(false);
  const ids = { email: useId(), emailAgain: useId(), password: useId(), again: useId(), counter: useId() };
  const emailRef = useRef<HTMLInputElement>(null);
  const emailAgainRef = useRef<HTMLInputElement>(null);
  const passwordRef = useRef<HTMLInputElement>(null);
  const againRef = useRef<HTMLInputElement>(null);
  const restartRef = useRef<HTMLButtonElement>(null);
  // a new object each time, so the same field is focused again after a second refusal
  const [focusTo, setFocusTo] = useState<{ field: Field } | null>(null);

  useEffect(() => {
    if (!focusTo) return;
    const refs = { email: emailRef, emailAgain: emailAgainRef, password: passwordRef, again: againRef, restart: restartRef };
    refs[focusTo.field].current?.focus();
  }, [focusTo]);

  const refuse = (text: string, field: Field) => {
    setError(text);
    setFocusTo({ field });
  };

  function nextStep(e: FormEvent) {
    e.preventDefault();
    const a = SetupEmail.safeParse(email);
    if (!a.success) return refuse(t('setup.badEmail'), 'email');
    if (a.data !== SetupEmail.safeParse(emailAgain).data) {
      setEmailAgain('');
      return refuse(t('setup.emailMismatch'), 'emailAgain');
    }
    setError(null);
    setStep('password');
  }

  const length = passwordLength(password);
  const lengthOk = length >= PASSWORD_MIN && length <= PASSWORD_MAX;

  async function save(e: FormEvent) {
    e.preventDefault();
    if (busy || !lengthOk || again.length === 0) return;
    if (password !== again) {
      setAgain('');
      refuse(t('setup.passwordMismatch'), 'again');
      return;
    }
    setBusy(true);
    setError(null);
    try {
      const r = sheet ? await s.auth.activate(sheet.login, sheet.password, email, password) : await s.auth.setup(email, password);
      setPassword('');
      setAgain('');
      // a person with no PIN chooses it now; someone who had one types it (the login screen)
      if (r.needsPin) s.go('setup_pin');
      else await s.refresh();
    } catch (err) {
      setAgain('');
      if (err instanceof WeakPasswordFailure) refuse(t(`setup.weak.${err.reason satisfies Problem}`), 'password');
      else if (err instanceof ApiFailure && err.code === 'email_taken') {
        setStep('email');
        refuse(t('setup.emailTaken'), 'email');
      } else if (err instanceof ApiFailure && err.code === 'invalid_input') {
        setStep('email');
        refuse(t('setup.badEmail'), 'email');
      } else if (err instanceof ApiFailure && (err.code === 'setup_not_allowed' || err.code === 'invalid_login')) {
        setPassword('');
        setDead(true);
        refuse(t('setup.notAllowed'), 'restart');
      } else refuse(t(authErrorKey(err)), 'again');
    } finally {
      setBusy(false);
    }
  }

  if (dead) {
    return (
      <AuthCard title={t('setup.title')}>
        <AuthError text={error} />
        <button ref={restartRef} className="mo-auth__submit" type="button" onClick={onRestart ?? (() => void s.refresh())}>
          {t('setup.restart')}
        </button>
      </AuthCard>
    );
  }

  return (
    <AuthCard title={t('setup.title')}>
      <p className="mo-auth__hello">{(initial?.name || s.displayName) ? t('login.hello', { name: initial?.name || s.displayName }) : t('login.helloNoName')}</p>
      {step === 'email' ? (
        <form onSubmit={nextStep} noValidate>
          <h2 className="mo-auth__step">{t('setup.emailStep')}</h2>
          <p className="mo-auth__help">{t('setup.emailHelp')}</p>
          <div className="mo-auth__field">
            <label htmlFor={ids.email}>{t('setup.email')}</label>
            <input
              id={ids.email}
              ref={emailRef}
              className="mo-auth__input"
              type="email"
              dir="ltr"
              autoComplete="email"
              autoCapitalize="none"
              spellCheck={false}
              maxLength={254}
              value={email}
              onChange={(e) => setEmail(e.target.value)}
              aria-invalid={error !== null}
              // oxlint-disable-next-line jsx-a11y/no-autofocus -- the first field of the only form on the card
              autoFocus
            />
          </div>
          <div className="mo-auth__field">
            <label htmlFor={ids.emailAgain}>{t('setup.emailAgain')}</label>
            <input
              id={ids.emailAgain}
              ref={emailAgainRef}
              className="mo-auth__input"
              type="email"
              dir="ltr"
              autoComplete="off"
              autoCapitalize="none"
              spellCheck={false}
              maxLength={254}
              value={emailAgain}
              onChange={(e) => setEmailAgain(e.target.value)}
              aria-invalid={error !== null}
            />
          </div>
          <AuthError text={error} />
          <button className="mo-auth__submit" type="submit" disabled={email.trim() === '' || emailAgain.trim() === ''}>
            {t('setup.next')}
          </button>
        </form>
      ) : (
        <form onSubmit={save} noValidate>
          <h2 className="mo-auth__step">{t('setup.passwordStep')}</h2>
          <p className="mo-auth__help">{t('setup.passwordHelp')}</p>
          {sheet && <p className="mo-auth__hint mo-auth__hint--lead">{t('setup.resumeSheet')}</p>}
          {/* hidden username so the browser's password manager files the new password under the right account */}
          <input type="text" className="mo-auth__hidden" autoComplete="username" value={email} readOnly tabIndex={-1} aria-hidden="true" />
          <div className="mo-auth__field">
            <label htmlFor={ids.password}>{t('setup.password')}</label>
            <div className="mo-auth__control">
              <input
                id={ids.password}
                ref={passwordRef}
                className="mo-auth__input"
                type={showPassword ? 'text' : 'password'}
                autoComplete="new-password"
                maxLength={512}
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                aria-invalid={error !== null}
                aria-describedby={ids.counter}
                // oxlint-disable-next-line jsx-a11y/no-autofocus -- the first field of the step
                autoFocus
              />
              <button className="mo-auth__eye" type="button" aria-controls={ids.password + ' ' + ids.again} aria-pressed={showPassword} title={t('password.show')} onClick={() => setShowPassword(!showPassword)}>
                {showPassword ? <EyeOffIcon className="mo-auth__eye-icon" /> : <EyeIcon className="mo-auth__eye-icon" />}
                <span className="mo-auth__hidden">{t('password.show')}</span>
              </button>
            </div>
            <p id={ids.counter} className="mo-auth__hint" data-ok={lengthOk ? 'true' : undefined} aria-live="polite">
              {t('setup.counter', { count: length, min: PASSWORD_MIN })}
            </p>
          </div>
          <div className="mo-auth__field">
            <label htmlFor={ids.again}>{t('setup.passwordAgain')}</label>
            <input
              id={ids.again}
              ref={againRef}
              className="mo-auth__input"
              type={showPassword ? 'text' : 'password'}
              autoComplete="new-password"
              maxLength={512}
              value={again}
              onChange={(e) => setAgain(e.target.value)}
              aria-invalid={error !== null}
            />
          </div>
          <AuthError text={error} />
          <div className="mo-dialog__actions">
            <button className="mo-auth__submit" type="submit" disabled={busy || !lengthOk || again.length === 0}>
              {t('setup.save')}
            </button>
            <button
              className="mo-auth__secondary"
              type="button"
              disabled={busy}
              onClick={() => {
                setPassword('');
                setAgain('');
                setError(null);
                setStep('email');
              }}
            >
              {t('setup.back')}
            </button>
          </div>
        </form>
      )}
    </AuthCard>
  );
}
