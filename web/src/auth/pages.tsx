// The login screens: enrol (from the admin's link), choose PIN, login, no device (with the 0193 password form), expired, locked.
import { useCallback, useEffect, useId, useRef, useState, type FormEvent } from 'react';
import { useTranslation } from 'react-i18next';
import { ApiFailure } from '../api/errors';
import { AuthCard, AuthError } from './AuthCard';
import { authErrorKey } from './messages';
import { useAutoRetry } from '../lib/recovery';
import { AutoRetryLine } from '../views/states/states';
import { SetupPage } from './SetupPageLazy';
import { EnrolCodeForm } from './EnrolCodeForm';
import { PasswordLoginForm, SignInAside, type AccessSheet } from './PasswordLoginPage';
import { PIN_LENGTH, PinField } from './PinField';
import { RecoverLink } from './RecoveryPage';
import { MAX_TRIES, useSession } from './session';

export function LoginPage() {
  const { t } = useTranslation('auth');
  const s = useSession();
  const [pin, setPin] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [otherAccount, setOtherAccount] = useState(false);
  const [sheet, setSheet] = useState<AccessSheet | null>(null);
  const wrong = useRef(0);

  // #145: the previous person's name is dropped before the next one types anything; going back re-reads it.
  const backToPin = () => {
    setOtherAccount(false);
    void s.refresh();
  };

  if (sheet) return <SetupPage sheet={sheet} onRestart={() => setSheet(null)} />;
  if (otherAccount) {
    return (
      <AuthCard title={t('noDevice.title')} aside={<SignInAside />}>
        <p className="mo-auth__help">{t('login.otherAccountHelp')}</p>
        <PasswordLoginForm onPrepare={setSheet} onDone={() => setOtherAccount(false)} />
        <div className="mo-auth__more">
          <button className="mo-auth__textlink" type="button" onClick={backToPin}>
            {t('login.backToPin')}
          </button>
        </div>
      </AuthCard>
    );
  }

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

  // the same split screen as the password sign-in: one main button (spinner while signing in), the rest as text links
  return (
    <AuthCard title={t('login.title')} aside={<SignInAside />}>
      <p className="mo-auth__help">{s.displayName ? t('login.hello', { name: s.displayName }) : t('login.helloNoName')}</p>
      <form className="mo-auth__form" onSubmit={submit} noValidate aria-busy={busy}>
        <PinField label={t('pin.label')} value={pin} onChange={setPin} invalid={error !== null} autoFocus />
        <AuthError text={error} />
        <button className="mo-auth__submit" type="submit" disabled={pin.length !== PIN_LENGTH || busy} aria-busy={busy}>
          {busy && <span className="mo-auth__spinner" aria-hidden="true" />}
          {t(busy ? 'password.working' : 'pin.submit')}
        </button>
      </form>
      <div className="mo-auth__more">
        <button className="mo-auth__textlink" type="button" onClick={() => { s.forgetIdentity(); setOtherAccount(true); }}>
          {t('login.otherAccount')}
        </button>
        {s.isOwner === false ? <p className="mo-auth__hint">{t('login.staffForgotPin')}</p> : <RecoverLink variant="link" />}
      </div>
    </AuthCard>
  );
}

export function ChoosePinPage({ firstSignIn = false }: { firstSignIn?: boolean }) {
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
      {firstSignIn && <>
        <h2 className="mo-auth__step">{t('choosePin.step')}</h2>
        <p className="mo-auth__hint">{t('choosePin.passwordSaved')}</p>
      </>}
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

/**
 * Link from the admin. First asks who this browser already belongs to (Fable ruling, W4 review): if it is
 * already set up for someone, the person confirms before the code replaces that set-up. The code is
 * posted at most once (a link works once; StrictMode runs effects twice).
 */
export function EnrolPage() {
  const { t } = useTranslation('auth');
  const s = useSession();
  const [phase, setPhase] = useState<'checking' | 'confirm' | 'sending' | 'check_failed' | 'send_failed'>('checking');
  const [current, setCurrent] = useState<string | undefined>();
  const [error, setError] = useState<string | null>(null);
  const checked = useRef(false);
  const sent = useRef(false);
  const code = s.enrolCode;

  const send = useCallback(() => {
    if (sent.current || !code) return;
    sent.current = true;
    setPhase('sending');
    s.auth.enrol(code).then(
      // no PIN to choose: a personal browser asks its PIN, a shared device shows its faces (0155)
      (r) => (r.needsPin ? s.go('choose_pin') : void s.refresh()),
      (err: unknown) => {
        setPhase('send_failed');
        setError(t(authErrorKey(err instanceof ApiFailure && err.code === 'invalid_input' ? new ApiFailure(401, 'invalid_code') : err)));
      },
    );
  }, [code, s, t]);

  const check = useCallback(() => {
    s.auth.session().then(
      (who) => {
        if (who.state === 'no_device') return send();
        setCurrent(who.displayName);
        setPhase('confirm');
      },
      (err: unknown) => {
        setPhase('check_failed');
        setError(t(authErrorKey(err)));
      },
    );
  }, [s, send, t]);

  useEffect(() => {
    if (checked.current || !code) return; // malformed link: shown below without asking the server
    checked.current = true;
    check();
  }, [code, check]);

  if (!code) {
    return (
      <AuthCard title={t('enrol.title')}>
        <AuthError text={t('error.invalid_code')} />
      </AuthCard>
    );
  }

  if (phase === 'confirm') {
    return (
      <AuthCard title={t('enrol.replaceTitle')}>
        <p className="mo-auth__help">{current ? t('enrol.replaceNamed', { name: current }) : t('enrol.replaceUnnamed')}</p>
        <div className="mo-dialog__actions">
          <button className="mo-auth__submit" type="button" onClick={send}>
            {t('enrol.replace')}
          </button>
          <button className="mo-auth__secondary" type="button" onClick={() => void s.refresh()}>
            {t('enrol.keep')}
          </button>
        </div>
      </AuthCard>
    );
  }

  return (
    <AuthCard title={t('enrol.title')}>
      {phase === 'check_failed' || phase === 'send_failed' ? <AuthError text={error} /> : <p className="mo-auth__help">{t('enrol.working')}</p>}
      {phase === 'check_failed' && (
        <button className="mo-auth__submit" type="button" onClick={check}>
          {t('states.retry', { ns: 'common' })}
        </button>
      )}
    </AuthCard>
  );
}

export function NoDevicePage() {
  const { t } = useTranslation('auth');
  const s = useSession();
  const [sheet, setSheet] = useState<AccessSheet | null>(null);
  if (sheet) return <SetupPage sheet={sheet} onRestart={() => setSheet(null)} />;
  return (
    <AuthCard title={t('noDevice.title')} aside={<SignInAside />}>
      <p className="mo-auth__help">{t('noDevice.help')}</p>
      {/* 0193: the access sheet (first connection) or the person's own password (a new computer) */}
      <PasswordLoginForm onPrepare={setSheet} />
      {/* one help zone: the 12-digit code (#372, only when the installable app is on) stays closed until asked for,
          then the access link and the owner recovery */}
      <div className="mo-auth__more">
        {s.pwa === 'on' && <EnrolCodeChoice />}
        <p className="mo-auth__hint">{t('noDevice.linkHelp')}</p>
        <RecoverLink variant="link" />
      </div>
    </AuthCard>
  );
}

/** The typed 12-digit code as a second way in: one quiet choice that opens the same form in place (UI only). */
function EnrolCodeChoice() {
  const { t } = useTranslation('auth');
  const [open, setOpen] = useState(false);
  const panelId = useId();
  const panel = useRef<HTMLDivElement>(null);
  useEffect(() => {
    // the cursor goes to the code field when the person opens it (closing leaves it on this button)
    if (open) panel.current?.querySelector('input')?.focus();
  }, [open]);
  return (
    <div className="mo-auth__alt">
      <button className="mo-auth__alt-toggle" type="button" aria-expanded={open} aria-controls={panelId} onClick={() => setOpen(!open)}>
        <KeypadIcon className="mo-auth__alt-icon" />
        {t(open ? 'enrol.codeClose' : 'enrol.codeOpen')}
      </button>
      <div id={panelId} ref={panel} className="mo-auth__alt-panel" hidden={!open}>
        {open && <>
          <p className="mo-auth__hint">{t('enrol.codeIntro')}</p>
          <EnrolCodeForm />
        </>}
      </div>
    </div>
  );
}

/** A small keypad (the 12 digits), drawn like the shell icons. */
function KeypadIcon({ className }: { className?: string }) {
  return (
    <svg className={className} viewBox="0 0 24 24" aria-hidden="true" focusable="false" fill="currentColor">
      {[5, 12, 19].flatMap((x) => [5, 12, 19].map((y) => <circle key={`${x}-${y}`} cx={x} cy={y} r="1.9" />))}
    </svg>
  );
}

export function SessionExpiredPage() {
  const { t } = useTranslation('auth');
  const s = useSession();
  return (
    <AuthCard title={t('expired.title')}>
      <p className="mo-auth__help">{t('expired.help')}</p>
      <button className="mo-auth__submit" type="button" onClick={() => void s.refresh()}>
        {t('expired.again')}
      </button>
    </AuthCard>
  );
}

export function LockedPage() {
  const { t } = useTranslation('auth');
  const s = useSession();
  return (
    <AuthCard title={t('locked.title')}>
      <p className="mo-auth__help" role="alert">
        {t('locked.help')}
      </p>
      {s.isOwner === false ? (
        <p className="mo-auth__hint mo-auth__hint--center">{t('login.staffForgotPin')}</p>
      ) : (
        <RecoverLink />
      )}
    </AuthCard>
  );
}

export function SessionErrorPage() {
  const { t } = useTranslation('auth');
  const s = useSession();
  const auto = useAutoRetry(s.failure, () => void s.refresh());
  return (
    <AuthCard title={t('login.title')}>
      <AuthError text={t(authErrorKey(s.failure))} />
      {auto && <AutoRetryLine />}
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
