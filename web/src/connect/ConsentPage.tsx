// /connecteurs/autoriser?req=… — the consent screen of the AI connector (MCP plan §3.1 steps 3-5, §3.3
// "consent phishing"). Only reached signed in (SessionGate: enrolled browser + PIN). Shows who asks (the
// assistant from the redirect URI's host; the client's own name only as "declared, not verified"), for which
// company and person, the two ticks, what the assistant can never do and the warning sentence. "Autoriser"
// asks the PIN again (the existing step-up dialog) before the approval; the browser then leaves for the
// assistant, and only for an https: address. Nothing is stored, logged or measured; the handle stays in the
// address bar only (a reload after a login finds it again).
import { useCallback, useEffect, useId, useMemo, useRef, useState, type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { useLocation } from 'react-router';
import { MosaidLogo } from '../shell/MosaidLogo';
import { ApiFailure } from '../api/errors';
import { AuthError } from '../auth/AuthCard';
import { useSession } from '../auth/session';
import { AuthLanguageToggle } from '../i18n/LanguageSwitch';
import '../auth/auth.css';
import './consent.css';
import { ConsentNext, ConsentPicture } from './ConsentNoDevice';
import { consentApi, consentErrorKey, isFinal, readHandle, safeRedirect, type ConsentErrorKey, type ConsentRequest } from './consent-api';

/** The one way out of the page (a module object so the tests can watch it; jsdom cannot navigate). */
export const browser = {
  assign(url: string): void {
    window.location.assign(url);
  },
};

type Phase = { kind: 'loading' } | { kind: 'final'; key: ConsentErrorKey } | { kind: 'load_failed'; key: ConsentErrorKey } | { kind: 'ready'; data: ConsentRequest };

function ConsentCard({ title, busy, children }: { title: string; busy?: boolean; children: ReactNode }) {
  const { t } = useTranslation('auth');
  return (
    <main className="mo-auth mo-consent" aria-busy={busy || undefined}>
      <section className="mo-auth__card mo-consent__card" aria-labelledby="mo-consent-title">
        <AuthLanguageToggle />
        <MosaidLogo className="mo-auth__logo mo-consent__logo" alt={t('logo')} />
        <h1 id="mo-consent-title" className="mo-auth__title">
          {title}
        </h1>
        {children}
      </section>
    </main>
  );
}

export function ConsentPage() {
  const { t } = useTranslation('auth');
  const s = useSession();
  const { search } = useLocation();
  const req = useMemo(() => readHandle(search), [search]);
  const api = useMemo(() => consentApi(s.transport), [s.transport]);
  const [phase, setPhase] = useState<Phase>(() => (req ? { kind: 'loading' } : { kind: 'final', key: 'expired' }));
  const [drafts, setDrafts] = useState(false);
  const [error, setError] = useState<ConsentErrorKey | null>(null);
  const [busy, setBusy] = useState(false);
  const [leaving, setLeaving] = useState(false);
  const running = useRef(false);
  const loadedFor = useRef<string | null>(null);
  const draftsHelp = useId();
  const { go } = s;

  /** A failure: the session is gone -> the "session expired" card; a final one -> that card; else a line. */
  const fail = useCallback(
    (e: unknown, during: 'load' | 'action') => {
      if (e instanceof ApiFailure && e.status === 401 && e.code === 'no_session') return go('expired');
      const key = consentErrorKey(e);
      if (isFinal(key)) return setPhase({ kind: 'final', key });
      if (during === 'load') return setPhase({ kind: 'load_failed', key });
      setError(key);
    },
    [go],
  );

  const load = useCallback(() => {
    if (!req) return;
    setPhase({ kind: 'loading' });
    api.load(req).then(
      (data) => setPhase({ kind: 'ready', data }),
      (e: unknown) => fail(e, 'load'),
    );
  }, [api, req, fail]);

  useEffect(() => {
    // once per handle (StrictMode runs effects twice; the API binds the request to this browser anyway)
    if (!req || loadedFor.current === req) return;
    loadedFor.current = req;
    load();
  }, [req, load]);

  function leave(url: string) {
    const safe = safeRedirect(url);
    if (!safe) return setError('bad_redirect');
    setLeaving(true);
    browser.assign(safe);
  }

  /** Blocked from the first click (a double click sends one request); stays blocked while leaving. */
  async function run(work: () => Promise<string | null>) {
    if (running.current || !req) return;
    running.current = true;
    setBusy(true);
    setError(null);
    let left = false;
    try {
      const url = await work();
      if (url !== null) {
        leave(url);
        left = safeRedirect(url) !== null;
      }
    } catch (e) {
      fail(e, 'action');
    } finally {
      if (!left) {
        running.current = false;
        setBusy(false);
      }
    }
  }

  const approve = () =>
    run(async () => {
      if (!req) return null;
      // the PIN again, always (consent phishing: a link someone else sent is stopped here)
      if (!(await s.requestStepUp())) {
        setError('pin_cancelled');
        return null;
      }
      try {
        return await api.approve(req, drafts);
      } catch (e) {
        // the 5-minute window closed between the PIN and the call: once more
        if (!(e instanceof ApiFailure && e.code === 'pin_required')) throw e;
        if (!(await s.requestStepUp())) {
          setError('pin_cancelled');
          return null;
        }
        return await api.approve(req, drafts);
      }
    });

  const deny = () => run(() => (req ? api.deny(req) : Promise.resolve(null)));

  if (phase.kind === 'loading') {
    return (
      <ConsentCard title={t('connect.titleGeneric')} busy>
        <p className="mo-auth__help">{t('connect.loading')}</p>
      </ConsentCard>
    );
  }

  if (phase.kind === 'final') {
    return (
      <ConsentCard title={t('connect.titleGeneric')}>
        <ConsentPicture kind={phase.key === 'expired' ? 'expired' : 'locked'} />
        <AuthError text={t(`connect.error.${phase.key}`)} />
        <ConsentNext label={t('connect.backToApp')} />
      </ConsentCard>
    );
  }

  if (phase.kind === 'load_failed') {
    return (
      <ConsentCard title={t('connect.titleGeneric')}>
        <AuthError text={t(`connect.error.${phase.key}`)} />
        <button className="mo-auth__submit" type="button" onClick={load}>
          {t('states.retry', { ns: 'common' })}
        </button>
      </ConsentCard>
    );
  }

  const d = phase.data;
  const declared = d.clientNameUnverified.trim();
  return (
    <ConsentCard title={t('connect.title', { assistant: d.assistant })} busy={busy}>
      <dl className="mo-consent__facts">
        <div className="mo-consent__fact">
          <dt>{t('connect.assistant')}</dt>
          <dd>
            <span className="mo-consent__strong">{d.assistant}</span>
            {declared !== '' && <span className="mo-consent__declared">{t('connect.declaredName', { name: declared })}</span>}
          </dd>
        </div>
        <div className="mo-consent__fact">
          <dt>{t('connect.company')}</dt>
          <dd className="mo-consent__strong">{d.companyName}</dd>
        </div>
        <div className="mo-consent__fact">
          <dt>{t('connect.person')}</dt>
          <dd>
            {t('connect.personLine', {
              name: d.displayName,
              role: t(`owner.roleNames.${d.roleName.toLowerCase()}`, { ns: 'shell', defaultValue: d.roleName }),
            })}
          </dd>
        </div>
      </dl>

      <fieldset className="mo-consent__scopes">
        <legend className="mo-consent__heading">{t('connect.canDo', { assistant: d.assistant })}</legend>
        <label className="mo-consent__tick">
          <input type="checkbox" checked disabled readOnly />
          <span>
            <span className="mo-consent__strong">{t('connect.read')}</span>
            <span className="mo-consent__note">{t('connect.readHelp')}</span>
          </span>
        </label>
        <label className="mo-consent__tick">
          <input
            type="checkbox"
            checked={d.draftsAllowed && drafts}
            disabled={!d.draftsAllowed || busy}
            aria-describedby={draftsHelp}
            onChange={(e) => setDrafts(e.target.checked)}
          />
          <span>
            <span className="mo-consent__strong">{t('connect.drafts')}</span>
            <span id={draftsHelp} className="mo-consent__note">
              {d.draftsAllowed ? t('connect.draftsHelp') : t('connect.draftsOffReason')}
            </span>
          </span>
        </label>
      </fieldset>

      <section className="mo-consent__never" aria-labelledby="mo-consent-never">
        <h2 id="mo-consent-never" className="mo-consent__heading">
          {t('connect.never')}
        </h2>
        <p className="mo-consent__note">{t('connect.neverList')}</p>
      </section>

      <p className="mo-consent__warning">{t('connect.warning')}</p>
      <p className="mo-consent__abroad">{t('connect.abroad')}</p>

      <AuthError text={error ? t(`connect.error.${error}`) : null} />
      {leaving ? (
        <p className="mo-auth__help" role="status">
          {t('connect.leaving')}
        </p>
      ) : (
        <div className="mo-consent__actions">
          <button className="mo-auth__submit" type="button" disabled={busy} onClick={() => void approve()}>
            {t('connect.approve')}
          </button>
          <button className="mo-auth__secondary" type="button" disabled={busy} onClick={() => void deny()}>
            {t('connect.deny')}
          </button>
        </div>
      )}
    </ConsentCard>
  );
}
