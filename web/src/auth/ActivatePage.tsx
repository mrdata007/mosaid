// The e-mailed activation link, the person's page (1380; contract/src/activation.ts): `/activer#t=<token>`.
// The token is read once from the address (SessionProvider wipes it from the bar and the history entry), lives only in
// this component's props / state and goes only to POST /v1/web/activate/peek and /v1/web/activate. Opening the page
// consumes NOTHING (mail scanners pre-open links): a button does. Steps:
//   1. peek: is the link alive? A dead one (expired, used, replaced, unknown, five wrong numbers) shows ONE message,
//      "ce lien n'est plus valable", whatever the reason: no way to tell them apart from here.
//   2. the person types the phone number his account was made for (06.., +212.., Arabic-Indic digits). A wrong one is
//      said plainly and counted by the server (five kill the link, the page then shows the dead message).
//   3. this browser is now his device: the existing set-up walks on (SetupPage: e-mail prefilled from the link, own
//      password, then the PIN screens). A reload from here is the normal "needs set-up" screen.
import { WebActivationAnswer, WebActivationBody, WebActivationPeekAnswer } from '@erp/contract';
import { useCallback, useEffect, useRef, useState, type FormEvent } from 'react';
import { useTranslation } from 'react-i18next';
import { request } from '../api/client';
import { ApiFailure } from '../api/errors';
import { AuthCard, AuthError } from './AuthCard';
import { authErrorKey } from './messages';
import { useSession } from './session';
import { SetupPage } from './SetupPageLazy';

type Phase = 'checking' | 'dead' | 'phone' | 'setup' | 'failed';

export function ActivatePage() {
  const { t } = useTranslation('auth');
  const s = useSession();
  const token = s.activationToken ?? '';
  const [phase, setPhase] = useState<Phase>(token === '' ? 'dead' : 'checking');
  const [company, setCompany] = useState<string | null>(null);
  const [phone, setPhone] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [person, setPerson] = useState<{ email: string; name: string } | null>(null);
  const asked = useRef(false);
  const { transport } = s;

  const check = useCallback(() => {
    setPhase('checking');
    setError(null);
    request(() => transport.post('/v1/web/activate/peek', { token }), WebActivationPeekAnswer, false).then(
      (r) => {
        setCompany(r.company);
        setPhase(r.live ? 'phone' : 'dead');
      },
      () => setPhase('failed'),
    );
  }, [transport, token]);

  useEffect(() => {
    if (asked.current || token === '') return; // no token in the link: shown as a dead link, nothing is asked
    asked.current = true;
    // oxlint-disable-next-line react/set-state-in-effect -- check() sets state only after the network answer (async)
    check();
  }, [token, check]);

  async function submit(e: FormEvent) {
    e.preventDefault();
    if (busy || phone.trim() === '') return;
    const body = WebActivationBody.safeParse({ token, phone });
    if (!body.success) {
      setError(t('activate.badPhone'));
      return;
    }
    setBusy(true);
    setError(null);
    try {
      const r = await request(() => transport.post('/v1/web/activate', body.data), WebActivationAnswer, false);
      setPhone('');
      setPerson(r);
      setPhase('setup');
    } catch (err) {
      if (err instanceof ApiFailure && err.code === 'wrong_phone') {
        setPhone('');
        setError(t('activate.wrongPhone'));
      } else if (err instanceof ApiFailure && err.code === 'activation_invalid') setPhase('dead');
      else if (err instanceof ApiFailure && err.code === 'shared_device') setError(t('activate.shared'));
      else if (err instanceof ApiFailure && (err.status === 429 || err.code === 'rate_limited')) setError(t('activate.tooMany'));
      else if (err instanceof ApiFailure && err.code === 'invalid_input') setError(t('activate.badPhone'));
      else setError(t(authErrorKey(err)));
    } finally {
      setBusy(false);
    }
  }

  if (phase === 'setup' && person) return <SetupPage initial={person} />;

  if (phase === 'dead') {
    return (
      <AuthCard title={t('activate.deadTitle')}>
        <p className="mo-auth__help">{t('activate.dead')}</p>
        <p className="mo-auth__hint">{t('activate.deadHelp')}</p>
      </AuthCard>
    );
  }

  if (phase === 'checking' || phase === 'failed') {
    return (
      <AuthCard title={t('activate.title')}>
        {phase === 'failed' ? <AuthError text={t('error.network')} /> : <p className="mo-auth__help">{t('activate.checking')}</p>}
        {phase === 'failed' && (
          <button className="mo-auth__submit" type="button" onClick={check}>
            {t('activate.retry')}
          </button>
        )}
      </AuthCard>
    );
  }

  return (
    <AuthCard title={t('activate.title')}>
      <p className="mo-auth__hello">{company ? t('activate.welcome', { company }) : t('activate.welcomeNoName')}</p>
      <form className="mo-auth__form" onSubmit={submit} noValidate aria-busy={busy}>
        <p className="mo-auth__help">{t('activate.phoneHelp')}</p>
        <div className="mo-auth__field">
          <label htmlFor="mo-activate-phone">{t('activate.phone')}</label>
          <input
            id="mo-activate-phone"
            className="mo-auth__input"
            type="tel"
            inputMode="tel"
            dir="ltr"
            autoComplete="tel"
            maxLength={40}
            value={phone}
            onChange={(e) => setPhone(e.target.value)}
            aria-invalid={error !== null}
            // oxlint-disable-next-line jsx-a11y/no-autofocus -- the only field of the only form on the card
            autoFocus
          />
          <p className="mo-auth__hint">{t('activate.phoneHint')}</p>
        </div>
        <AuthError text={error} />
        <button className="mo-auth__submit" type="submit" disabled={phone.trim() === '' || busy} aria-busy={busy}>
          {busy && <span className="mo-auth__spinner" aria-hidden="true" />}
          {t(busy ? 'activate.working' : 'activate.continue')}
        </button>
      </form>
    </AuthCard>
  );
}
