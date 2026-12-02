// The sign-in gate of Mosaid's documents (1130): after the PIN, before the app opens. For each document this person
// still has to accept (terms.pending: the latest version of each kind; owner-only kinds for the owner only), one
// full page: the text in the person's language (FR / AR, switchable), big readable type, then one button at the end
// of the text: "J'accepte" / "أوافق". No PIN. "Je refuse" -> a plain message, then sign out. The AI data text is the
// only one that can wait ("Pas maintenant"): Mosaid opens, voice and AI stay off for the company until the owner
// accepts it (here at the next sign-in on another browser, or in Paramètres › Documents acceptés).
// An older server without terms.pending (404 unknown_op) or a blocked account (403 account_blocked: the shell's
// lock page says it) lets the app open; any other failure shows a retry, never the app.
import { TERMS_ACCEPT_PATH, TermsAcceptAnswer, termsPending, type TermsLangValue, type TermsPendingDocValue } from '@erp/contract';
import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { ApiFailure } from '../api/errors';
import logoUrl from '../assets/mosaid-logo.svg';
import { useSession } from '../auth/session';
import { SessionLoading } from '../auth/pages';
import { AuthLanguageToggle } from '../i18n/LanguageSwitch';
import { TermsMarkdown } from './markdown';
import '../auth/auth.css';
import './terms.css';

/** "Pas maintenant" on the AI data text, remembered on this browser per version (asked again for a new version). */
const LATER_KEY = 'mosaid.terms.later';

function laterSet(): Set<string> {
  try {
    const raw = window.localStorage.getItem(LATER_KEY);
    const list: unknown = raw ? JSON.parse(raw) : [];
    return new Set(Array.isArray(list) ? list.filter((x): x is string => typeof x === 'string') : []);
  } catch {
    return new Set();
  }
}

function rememberLater(doc: TermsPendingDocValue): void {
  try {
    const next = laterSet();
    next.add(doc.kind + ':' + String(doc.version));
    window.localStorage.setItem(LATER_KEY, JSON.stringify([...next]));
  } catch {
    // private mode: asked again next time, nothing else changes
  }
}

const isLater = (doc: TermsPendingDocValue, later: Set<string>) => doc.declinable && later.has(doc.kind + ':' + String(doc.version));

type Phase =
  | { kind: 'loading' }
  | { kind: 'error' }
  | { kind: 'open' }
  | { kind: 'ask'; docs: TermsPendingDocValue[]; total: number };

export function TermsGate({ children }: { children: ReactNode }) {
  const s = useSession();
  const { client, transport, isOwner } = s;
  const [phase, setPhase] = useState<Phase>({ kind: 'loading' });

  const load = useCallback(() => {
    setPhase({ kind: 'loading' });
    client.callOp(termsPending, {}).then(
      (docs) => {
        const later = laterSet();
        const ask = docs.filter((d) => !isLater(d, later));
        setPhase(ask.length === 0 ? { kind: 'open' } : { kind: 'ask', docs: ask, total: ask.length });
      },
      (e: unknown) => {
        if (e instanceof ApiFailure && ((e.status === 404 && e.code === 'unknown_op') || (e.status === 403 && e.code === 'account_blocked'))) {
          setPhase({ kind: 'open' });
          return;
        }
        // 401 no_session: the client already switched the session to "expired"
        setPhase({ kind: 'error' });
      },
    );
  }, [client]);

  useEffect(() => {
    // oxlint-disable-next-line react/set-state-in-effect -- load() sets state after the network answer (async)
    load();
  }, [load]);

  if (phase.kind === 'open') return <>{children}</>;
  if (phase.kind === 'loading') return <SessionLoading />;
  if (phase.kind === 'error') return <TermsLoadError onRetry={load} onSignOut={() => void s.logout()} />;

  const doc = phase.docs[0]!;
  const next = () => {
    const rest = phase.docs.slice(1);
    setPhase(rest.length === 0 ? { kind: 'open' } : { kind: 'ask', docs: rest, total: phase.total });
  };
  return (
    <TermsPage
      key={doc.kind + ':' + String(doc.version)}
      doc={doc}
      step={phase.total - phase.docs.length + 1}
      total={phase.total}
      owner={doc.requiredFor === 'owner' || isOwner === true}
      accept={(lang) =>
        client.route(() => transport.post(TERMS_ACCEPT_PATH, { kind: doc.kind, version: doc.version, lang, sha256: doc.texts[lang].sha256 }), TermsAcceptAnswer)
      }
      onAccepted={next}
      onLater={() => {
        rememberLater(doc);
        next();
      }}
      onOutdated={load}
      onSignOut={() => void s.logout()}
    />
  );
}

function Frame({ children, label }: { children: ReactNode; label: string }) {
  const { t } = useTranslation('auth');
  return (
    <main className="mo-terms" aria-label={label}>
      <header className="mo-terms__bar">
        <img className="mo-terms__logo" src={logoUrl} alt={t('logo')} />
        <AuthLanguageToggle />
      </header>
      {children}
    </main>
  );
}

function TermsLoadError({ onRetry, onSignOut }: { onRetry: () => void; onSignOut: () => void }) {
  const { t } = useTranslation('auth');
  return (
    <Frame label={t('terms.errorTitle')}>
      <section className="mo-terms__card" role="alert">
        <h1 className="mo-terms__title">{t('terms.errorTitle')}</h1>
        <p className="mo-terms__help">{t('terms.errorHelp')}</p>
        <div className="mo-terms__actions">
          <button type="button" className="o-btn o-btn--primary mo-terms__accept" onClick={onRetry}>
            {t('terms.retry')}
          </button>
          <button type="button" className="o-btn o-btn--secondary" onClick={onSignOut}>
            {t('terms.signOut')}
          </button>
        </div>
      </section>
    </Frame>
  );
}

export function TermsPage({
  doc,
  step,
  total,
  owner,
  accept,
  onAccepted,
  onLater,
  onOutdated,
  onSignOut,
}: {
  doc: TermsPendingDocValue;
  step: number;
  total: number;
  owner: boolean;
  accept: (lang: TermsLangValue) => Promise<unknown>;
  onAccepted: () => void;
  onLater: () => void;
  onOutdated: () => void;
  onSignOut: () => void;
}) {
  const { t, i18n } = useTranslation('auth');
  const lang: TermsLangValue = i18n.language === 'ar' ? 'ar' : 'fr';
  const text = doc.texts[lang];
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [refused, setRefused] = useState(false);
  const top = useRef<HTMLHeadingElement>(null);

  // A new document (or the way back from the refusal) starts at its top, focus on its title.
  useEffect(() => {
    window.scrollTo?.(0, 0);
    top.current?.focus();
  }, [refused]);

  const onAccept = () => {
    if (busy) return;
    setBusy(true);
    setError(null);
    accept(lang).then(
      () => onAccepted(),
      (e: unknown) => {
        setBusy(false);
        if (e instanceof ApiFailure && e.code === 'terms_outdated') {
          setError(t('terms.outdated'));
          window.setTimeout(onOutdated, 1500);
          return;
        }
        setError(t('terms.acceptError'));
      },
    );
  };

  if (refused) {
    return (
      <Frame label={t('terms.refusedTitle')}>
        <section className="mo-terms__card" role="alert">
          <h1 className="mo-terms__title" ref={top} tabIndex={-1}>
            {t('terms.refusedTitle')}
          </h1>
          <p className="mo-terms__help">{t('terms.refusedHelp')}</p>
          <div className="mo-terms__actions">
            <button type="button" className="o-btn o-btn--primary mo-terms__accept" onClick={onSignOut}>
              {t('terms.signOut')}
            </button>
            <button type="button" className="o-btn o-btn--secondary" onClick={() => setRefused(false)}>
              {t('terms.back')}
            </button>
          </div>
        </section>
      </Frame>
    );
  }

  return (
    <Frame label={text.title}>
      <article className="mo-terms__doc" lang={lang} dir={lang === 'ar' ? 'rtl' : 'ltr'}>
        <p className="mo-terms__step">
          {t('terms.step', { n: step, total })}
          {doc.draft && <span className="mo-terms__draft">{t('terms.draft')}</span>}
        </p>
        <h1 className="mo-terms__title" ref={top} tabIndex={-1}>
          {text.title}
        </h1>
        <p className="mo-terms__help">{owner && doc.requiredFor === 'owner' ? t('terms.introOwner') : t('terms.intro')}</p>
        <div className="mo-terms__body">
          <TermsMarkdown text={text.body} />
        </div>
      </article>
      <footer className="mo-terms__actions mo-terms__actions--end">
        {error && (
          <p className="mo-auth__error" role="alert">
            {error}
          </p>
        )}
        {doc.declinable && <p className="mo-terms__help">{t('terms.laterHelp')}</p>}
        <button type="button" className="o-btn o-btn--primary mo-terms__accept" onClick={onAccept} aria-busy={busy || undefined} disabled={busy}>
          {busy ? t('terms.accepting') : t('terms.accept')}
        </button>
        {doc.declinable ? (
          <button type="button" className="o-btn o-btn--secondary" onClick={onLater} disabled={busy}>
            {t('terms.later')}
          </button>
        ) : (
          <button type="button" className="o-btn o-btn--secondary" onClick={() => setRefused(true)} disabled={busy}>
            {t('terms.refuse')}
          </button>
        )}
      </footer>
    </Frame>
  );
}
