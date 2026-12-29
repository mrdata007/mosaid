// 0194 S4 "Mon profil" (/profil, from the user menu), for every signed-in person: his own e-mail (it is a login
// identifier; POST /v1/web/account/email) and his password (POST /v1/web/account/password). Both ask the PIN
// again (step-up dialog, then one retry). The "Confirmez votre e-mail" box is shown only when the server says it
// can send e-mail codes (POST /v1/web/password/reset/available; any other answer: not shown). Passwords live in
// this page's state only while typed, cleared after every try.
// 1086: the accept dialog (views) and the role name of the old owner (parametres) read these catalogues.
import '../i18n/ns/views';
import '../i18n/ns/parametres';
import { accountGet, meCompany, noticesMine, ownerTransferConfirm, ownerTransferGet, PASSWORD_MAX, PASSWORD_MIN, peopleList, SetupEmail } from '@erp/contract';
import { useQueryClient } from '@tanstack/react-query';
import { useEffect, useId, useState, type FormEvent } from 'react';
import { useTranslation } from 'react-i18next';
import { ApiFailure } from '../api/errors';
import { refreshAfterWrite, useOp, useOpMutation } from '../api/query';
import '../auth/auth.css';
import { authErrorKey } from '../auth/messages';
import { useSession } from '../auth/session';
import { withStepUp } from '../auth/step-up';
import { roleLabel } from '../apps/parametres/logic';
import { Dialog } from '../views/dialog/Dialog';
import { WeakPasswordFailure } from '../auth/web-api';
import '../views/settings/settings.css';
import './profile.css';
import { ErrorState, Loading } from '../views/states/states';
import { LanguageButtons } from '../i18n/LanguageSwitch';
import { PhoneBox } from './PhoneBox';

const isPinRequired = (e: unknown) => e instanceof ApiFailure && e.code === 'pin_required';

function useMailAvailable(): boolean {
  const s = useSession();
  const [ok, setOk] = useState(false);
  useEffect(() => {
    let live = true;
    void s.auth.mailAvailable().then((v) => {
      if (live) setOk(v === true);
    });
    return () => {
      live = false;
    };
  }, [s.auth]);
  return ok;
}

function ConfirmEmail({ address, onDone }: { address: string; onDone: () => void }) {
  const { t } = useTranslation('auth');
  const s = useSession();
  const id = useId();
  const [sent, setSent] = useState(false);
  const [code, setCode] = useState('');
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<string | null>(null);

  async function send() {
    setBusy(true);
    setMsg(null);
    try {
      await withStepUp(s, () => s.auth.emailCheckStart());
      setSent(true);
    } catch (e) {
      setMsg(e instanceof ApiFailure && e.code === 'invalid_code' ? t('profile.confirmBad') : isPinRequired(e) ? t('profile.pinNeeded') : t(authErrorKey(e)));
    } finally {
      setBusy(false);
    }
  }
  async function check(e: FormEvent) {
    e.preventDefault();
    if (!/^[0-9]{6}$/.test(code) || busy) return;
    setBusy(true);
    setMsg(null);
    try {
      await s.auth.emailCheckFinish(code);
      onDone();
    } catch (err) {
      setMsg(err instanceof ApiFailure && err.code === 'invalid_code' ? t('profile.confirmBad') : t(authErrorKey(err)));
    } finally {
      setCode('');
      setBusy(false);
    }
  }

  return (
    <div className="mo-profile__confirm" role="region" aria-label={t('profile.confirmTitle')}>
      <h3 className="mo-profile__h3">{t('profile.confirmTitle')}</h3>
      <p className="mo-auth__help">{t('profile.confirmHelp', { email: address })}</p>
      {!sent ? (
        <button type="button" className="o-btn o-btn--secondary" disabled={busy} onClick={() => void send()}>
          {t('profile.confirmSend')}
        </button>
      ) : (
        <form className="mo-auth__form" onSubmit={check} noValidate>
          <label htmlFor={id}>{t('profile.confirmCode')}</label>
          <input
            id={id}
            className="mo-auth__input"
            inputMode="numeric"
            autoComplete="one-time-code"
            maxLength={6}
            value={code}
            onChange={(e) => setCode(e.target.value.replace(/[^0-9]/g, ''))}
          />
          <button type="submit" className="o-btn o-btn--primary" disabled={busy || code.length !== 6}>
            {t('profile.confirmCheck')}
          </button>
        </form>
      )}
      {msg && (
        <p className="mo-auth__error" role="alert">
          {msg}
        </p>
      )}
    </div>
  );
}

function EmailSection({ email, verified, claim, mailOn, onChanged }: { email: string | null; verified: boolean; claim: string | null; mailOn: boolean; onChanged: () => void }) {
  const { t } = useTranslation('auth');
  const s = useSession();
  const id = useId();
  const [draft, setDraft] = useState('');
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<{ text: string; error: boolean } | null>(null);

  async function save(e: FormEvent) {
    e.preventDefault();
    const parsed = SetupEmail.safeParse(draft);
    if (!parsed.success) return setMsg({ text: t('setup.badEmail'), error: true });
    setBusy(true);
    setMsg(null);
    try {
      const r = await withStepUp(s, () => s.auth.accountEmail(parsed.data));
      setDraft('');
      setMsg({ text: r.status === 'claim' ? t('profile.emailClaimed') : t('profile.emailSaved'), error: false });
      onChanged();
    } catch (err) {
      const text =
        err instanceof ApiFailure && err.code === 'email_taken' ? t('setup.emailTaken') : isPinRequired(err) ? t('profile.pinNeeded') : t('profile.error');
      setMsg({ text, error: true });
    } finally {
      setBusy(false);
    }
  }

  const toConfirm = claim ?? (email && !verified ? email : null);
  return (
    <section className="o-settings__box mo-profile__box" aria-labelledby="email">
      <h2 id="email" tabIndex={-1} className="o-settings__title">
        {t('profile.emailTitle')}
      </h2>
      <p className="o-settings__desc">{t('profile.emailHelp')}</p>
      <p className="mo-profile__current" data-testid="profile-email">
        {email === null ? t('profile.emailNone') : verified ? t('profile.emailConfirmed', { email }) : t('profile.emailUnconfirmed', { email })}
      </p>
      {claim && <p className="o-settings__desc">{t('profile.emailClaim', { email: claim })}</p>}
      {/* shown only when the server can send e-mail codes */}
      {mailOn && toConfirm && <ConfirmEmail address={toConfirm} onDone={onChanged} />}
      <form className="mo-auth__form" onSubmit={save} noValidate>
        <label htmlFor={id}>{t('profile.emailLabel')}</label>
        <input
          id={id}
          className="mo-auth__input"
          type="email"
          autoComplete="email"
          maxLength={254}
          value={draft}
          onChange={(e) => (setDraft(e.target.value), setMsg(null))}
          aria-invalid={msg?.error === true}
        />
        <button type="submit" className="o-btn o-btn--primary" disabled={busy || draft.trim() === ''}>
          {t('profile.emailSave')}
        </button>
      </form>
      {msg && (
        <p className={msg.error ? 'mo-auth__error' : 'mo-auth__help'} role={msg.error ? 'alert' : 'status'}>
          {msg.text}
        </p>
      )}
    </section>
  );
}

function PasswordSection({ hasPassword }: { hasPassword: boolean }) {
  const { t } = useTranslation('auth');
  const s = useSession();
  const ids = { h: useId(), current: useId(), next: useId(), again: useId(), counter: useId() };
  const [current, setCurrent] = useState('');
  const [next, setNext] = useState('');
  const [again, setAgain] = useState('');
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<{ text: string; error: boolean } | null>(null);
  const length = [...next.normalize('NFKC')].length;
  const lengthOk = length >= PASSWORD_MIN && length <= PASSWORD_MAX;

  async function save(e: FormEvent) {
    e.preventDefault();
    if (busy || current === '' || !lengthOk) return;
    if (next !== again) return setMsg({ text: t('setup.passwordMismatch'), error: true });
    setBusy(true);
    setMsg(null);
    const typed = { current, next };
    try {
      await withStepUp(s, () => s.auth.accountPassword(typed.current, typed.next));
      setMsg({ text: t('profile.passwordSaved'), error: false });
    } catch (err) {
      const text =
        err instanceof WeakPasswordFailure
          ? t(`setup.weak.${err.reason}`)
          : err instanceof ApiFailure && err.code === 'wrong_password'
            ? t('profile.wrongPassword')
            : isPinRequired(err)
              ? t('profile.pinNeeded')
              : t('profile.error');
      setMsg({ text, error: true });
    } finally {
      setCurrent('');
      setNext('');
      setAgain('');
      setBusy(false);
    }
  }

  return (
    <section className="o-settings__box mo-profile__box" aria-labelledby={ids.h}>
      <h2 id={ids.h} className="o-settings__title">
        {t('profile.passwordTitle')}
      </h2>
      {!hasPassword ? (
        <p className="o-settings__desc">{t('profile.noPassword')}</p>
      ) : (
        <>
          <p className="o-settings__desc">{t('profile.passwordHelp')}</p>
          <form className="mo-auth__form" onSubmit={save} noValidate>
            <label htmlFor={ids.current}>{t('profile.current')}</label>
            <input
              id={ids.current}
              className="mo-auth__input"
              type="password"
              autoComplete="current-password"
              maxLength={512}
              value={current}
              onChange={(e) => setCurrent(e.target.value)}
            />
            <label htmlFor={ids.next}>{t('setup.password')}</label>
            <input
              id={ids.next}
              className="mo-auth__input"
              type="password"
              autoComplete="new-password"
              maxLength={512}
              value={next}
              onChange={(e) => setNext(e.target.value)}
              aria-describedby={ids.counter}
            />
            <p id={ids.counter} className="mo-auth__hint" data-ok={lengthOk ? 'true' : undefined} aria-live="polite">
              {t('setup.counter', { count: length, min: PASSWORD_MIN })}
            </p>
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
            <p className="mo-auth__hint">{t('setup.passwordHelp')}</p>
            <button type="submit" className="o-btn o-btn--primary" disabled={busy || current === '' || !lengthOk || again === ''}>
              {t('profile.passwordSave')}
            </button>
          </form>
        </>
      )}
      {msg && (
        <p className={msg.error ? 'mo-auth__error' : 'mo-auth__help'} role={msg.error ? 'alert' : 'status'}>
          {msg.text}
        </p>
      )}
    </section>
  );
}

function OwnerTransferConfirmSection() {
  const { t } = useTranslation('auth');
  const qc = useQueryClient();
  const hId = useId();
  const q = useOp(ownerTransferGet, {}, { retry: false });
  const confirm = useOpMutation(ownerTransferConfirm);
  const [done, setDone] = useState(false);
  const [askOpen, setAskOpen] = useState(false);
  const [errMsg, setErrMsg] = useState<string | null>(null);

  const pending = q.data;
  if (!done && !pending?.canConfirm) return null;

  async function onConfirm() {
    if (!pending) return;
    setErrMsg(null);
    try {
      await confirm.mutateAsync({ transferId: pending.id });
      setDone(true);
      await refreshAfterWrite(qc, { only: [ownerTransferGet.name, meCompany.name, peopleList.name, noticesMine.name] });
    } catch (err) {
      if (err instanceof ApiFailure && err.code === 'owner_transfer_expired') {
        setErrMsg(t('profile.transferExpired'));
        await refreshAfterWrite(qc, { only: [ownerTransferGet.name, noticesMine.name] });
      } else if (err instanceof ApiFailure && err.code === 'nominee_no_pin') {
        setErrMsg(t('profile.transferNoPin'));
      } else if (err instanceof ApiFailure && err.code === 'nominee_pin_reset') {
        setErrMsg(t('profile.transferPinReset'));
      } else if (err instanceof ApiFailure && err.code === 'nominee_no_recovery') {
        setErrMsg(t('profile.transferNoRecovery'));
      } else if (err instanceof ApiFailure && (err.code === 'forbidden_role' || err.code === 'not_found' || err.code === 'already_decided')) {
        setErrMsg(t('profile.transferDecided'));
        await refreshAfterWrite(qc, { only: [ownerTransferGet.name, noticesMine.name] });
      } else if (isPinRequired(err)) {
        setErrMsg(t('profile.pinNeeded'));
      } else {
        setErrMsg(t('profile.transferError'));
      }
    }
  }

  return (
    <section className="o-settings__box mo-profile__box" aria-labelledby={hId}>
      <h2 id={hId} className="o-settings__title">
        {t('profile.transferTitle')}
      </h2>
      {done ? (
        <p className="mo-auth__help" role="status">
          {t('profile.transferDone')}
        </p>
      ) : (
        pending && (
          <>
            <p className="o-settings__desc">
              {t('profile.transferHelp', { from: pending.fromName, role: roleLabel(pending.demoteRoleName) })}
            </p>
            <button type="button" className="o-btn o-btn--primary" disabled={confirm.isPending} onClick={() => setAskOpen(true)}>
              {t('profile.transferConfirm')}
            </button>
          </>
        )
      )}
      {askOpen && pending && !done && (
        <Dialog
          title={t('profile.transferConfirmTitle')}
          onClose={() => setAskOpen(false)}
          buttons={[
            {
              label: t('profile.transferConfirm'),
              primary: true,
              disabled: confirm.isPending,
              onClick: () => {
                setAskOpen(false);
                void onConfirm();
              },
            },
            { label: t('profile.transferAskCancel'), onClick: () => setAskOpen(false) },
          ]}
        >
          <p>{t('profile.transferConfirmBody', { from: pending.fromName, role: roleLabel(pending.demoteRoleName) })}</p>
        </Dialog>
      )}
      {errMsg && (
        <p className="mo-auth__error" role="alert">
          {errMsg}
        </p>
      )}
    </section>
  );
}

export function ProfilePage() {
  const { t, i18n } = useTranslation('auth');
  const q = useOp(accountGet, {});
  const loaded = !!q.data;
  useEffect(() => {
    if (loaded && window.location.hash === '#email') document.getElementById('email')?.focus();
  }, [loaded]);
  const qc = useQueryClient();
  const mailOn = useMailAvailable();
  const refresh = () => void qc.invalidateQueries({ queryKey: [accountGet.name] });
  return (
    <div className="o-content mo-profile">
      <h1 className="mo-profile__title">{t('profile.title')}</h1>
      {q.isPending ? (
        <Loading rows={3} />
      ) : q.error ? (
        <ErrorState error={q.error} onRetry={() => void q.refetch()} />
      ) : (
        <div className="o-settings__boxes mo-profile__boxes">
          <OwnerTransferConfirmSection />
          <section className="o-settings__box mo-profile__box" aria-labelledby="mo-profile-lang">
            <h2 id="mo-profile-lang" className="o-settings__title">
              {i18n.language === 'ar' ? 'لغة الواجهة' : "Langue de l'interface"}
            </h2>
            <LanguageButtons />
          </section>
          <PhoneBox />
          <EmailSection email={q.data.email} verified={q.data.emailVerified} claim={q.data.emailClaim} mailOn={mailOn} onChanged={refresh} />
          <PasswordSection hasPassword={q.data.hasPassword} />
        </div>
      )}
    </div>
  );
}
