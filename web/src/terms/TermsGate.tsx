// The sign-in gate of Mosaid's documents (1130): after the PIN, before the app opens. ONE screen (fits a phone),
// built from what this person still has to accept (terms.pending: the latest version of each kind; owner-only kinds
// for the owner only). Each block: a bold heading, its 2-3 line summary, one checkbox, a "Lire" link that opens the
// full text. Headings, summaries and checkbox labels come from the published version (hashed with it).
//   - the owner ("Avant de démarrer"): 1. Conditions générales et confidentialité (one box accepts cgu AND privacy:
//     two acceptance rows), 2. Fonctions d'aide IA (ai_data, optional: unticked, AI stays off), 3. Règles
//     d'utilisation (guidelines). "Accéder à mon espace" once the required boxes are ticked.
//   - anyone else ("Bienvenue sur l'espace de {company}"): privacy, guidelines; "Commencer" once both are ticked.
// No PIN, except the ai_data box (the owner's PIN of the last hour: the usual step-up dialog). An unticked AI box
// is remembered on this browser for that version (asked again for a new version, or through the AI pop-up).
// Nothing published -> no screen at all. An older server without terms.pending (404 unknown_op), the shared shop
// device (403 forbidden_role: nothing to accept) or a blocked account (403 account_blocked: the shell's lock page
// says it) lets the app open; any other failure shows a retry,
// never the app. Once open, the AI pop-up (ai-gate.tsx) gets the same answer.
import {
  TERMS_ACCEPT_PATH,
  TermsAcceptAnswer,
  termsPending,
  type TermsLangValue,
  type TermsPendingAnswerValue,
  type TermsPendingDocValue,
} from '@erp/contract';
import { lazy, Suspense, useCallback, useEffect, useId, useRef, useState, type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { AutoRetryLine, errorKey } from '../views/states/states';
import { ApiFailure } from '../api/errors';
import { useSession } from '../auth/session';
import { SessionLoading } from '../auth/pages';
import { withStepUp } from '../auth/step-up';
import { useAutoRetry } from '../lib/recovery';
import { isStringArray, readPref, writePref } from '../lib/prefs';
import { AiGateProvider } from './ai-gate';
import { TermsMarkdown } from './markdown';
import '../auth/auth.css';
import './terms.css';

/** An unticked AI box, remembered on this browser per version (asked again for a new version). A view setting
 * (which box to show again), kept through lib/prefs like every other browser preference. */
const laterSet = (): Set<string> => new Set(readPref(`terms.aiData.noticeSeen`, [] as string[], isStringArray));

function rememberLater(doc: TermsPendingDocValue): void {
  const next = laterSet();
  next.add(doc.kind + ':' + String(doc.version));
  writePref(`terms.aiData.noticeSeen`, [...next]);
}

const isLater = (doc: TermsPendingDocValue, later: Set<string>) => doc.declinable && later.has(doc.kind + ':' + String(doc.version));

/** One block of the screen: one checkbox for one or two documents. */
export interface TermsBlock {
  id: string;
  docs: TermsPendingDocValue[];
  optional: boolean;
}

/** The owner: cgu + privacy share one block, then ai_data (optional), then guidelines; anyone else one block per document. */
export function termsBlocks(docs: readonly TermsPendingDocValue[], owner: boolean): TermsBlock[] {
  const blocks: TermsBlock[] = [];
  const legal = owner ? docs.filter((d) => d.kind === 'cgu' || d.kind === 'privacy') : [];
  if (legal.length > 0) blocks.push({ id: 'legal', docs: legal, optional: false });
  for (const kind of ['ai_data', 'privacy', 'guidelines', 'cgu'] as const) {
    for (const d of docs) if (d.kind === kind && !legal.includes(d)) blocks.push({ id: d.kind, docs: [d], optional: d.declinable });
  }
  return blocks;
}

type Phase =
  | { kind: 'loading' }
  | { kind: 'error'; reason: unknown }
  | { kind: 'open' }
  | { kind: 'ask'; blocks: TermsBlock[] };

export function TermsGate({ children }: { children: ReactNode }) {
  const s = useSession();
  const { client } = s;
  const [phase, setPhase] = useState<Phase>({ kind: 'loading' });
  const [answer, setAnswer] = useState<TermsPendingAnswerValue | null>(null);

  const load = useCallback(() => {
    setPhase({ kind: 'loading' });
    client.callOp(termsPending, {}).then(
      (a) => {
        setAnswer(a);
        const later = laterSet();
        const ask = a.docs.filter((d) => !isLater(d, later));
        setPhase(ask.length === 0 ? { kind: 'open' } : { kind: 'ask', blocks: termsBlocks(ask, a.isOwner) });
      },
      (e: unknown) => {
        // the shared shop device has nothing to accept (403 forbidden_role)
        if (e instanceof ApiFailure && ((e.status === 404 && e.code === 'unknown_op') || (e.status === 403 && (e.code === 'account_blocked' || e.code === 'forbidden_role')))) {
          setAnswer(null);
          setPhase({ kind: 'open' });
          return;
        }
        // 401 no_session: the client already switched the session to "expired"
        setPhase({ kind: 'error', reason: e });
      },
    );
  }, [client]);

  useEffect(() => {
    // oxlint-disable-next-line react/set-state-in-effect -- load() sets state after the network answer (async)
    load();
  }, [load]);

  if (phase.kind === 'open') {
    return (
      <AiGateProvider answer={answer} onAnswer={setAnswer}>
        {children}
      </AiGateProvider>
    );
  }
  if (phase.kind === 'loading') return <SessionLoading />;
  if (phase.kind === 'error') return <TermsLoadError reason={phase.reason} onRetry={load} onSignOut={() => void s.logout()} />;
  return (
    <TermsScreen
      blocks={phase.blocks}
      owner={answer?.isOwner === true}
      company={answer?.company ?? ''}
      onDone={load}
      onSignOut={() => void s.logout()}
    />
  );
}

// Load the Bureau layout only when a document or a retry screen is shown.
const TermsFrame = lazy(() => import('./TermsFrame'));

function Frame({ children, label }: { children: ReactNode; label: string }) {
  return (
    <Suspense fallback={<SessionLoading />}>
      <TermsFrame label={label}>{children}</TermsFrame>
    </Suspense>
  );
}

function TermsLoadError({ reason, onRetry, onSignOut }: { reason: unknown; onRetry: () => void; onSignOut: () => void }) {
  const { t } = useTranslation('auth');
  const { t: tc } = useTranslation();
  // "check the connection" only when nothing answered: a busy server, a refusal or a server error say their own reason
  const key = errorKey(reason);
  const auto = useAutoRetry(reason, onRetry);
  const help = key === 'errors.network' || key === 'errors.timeout' ? t('terms.errorHelp') : tc(key as 'errors.generic');
  return (
    <Frame label={t('terms.errorTitle')}>
      <section className="mo-terms__card" role="alert">
        <h1 className="mo-terms__title">{t('terms.errorTitle')}</h1>
        <p className="mo-terms__help">{help}</p>
        {auto && <AutoRetryLine />}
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

/** The full text of one document, over the screen; "Fermer" goes back to the boxes. */
export function TermsReader({ doc, lang, onClose }: { doc: TermsPendingDocValue; lang: TermsLangValue; onClose: () => void }) {
  const { t } = useTranslation('auth');
  const text = doc.texts[lang];
  const top = useRef<HTMLHeadingElement>(null);
  useEffect(() => {
    window.scrollTo?.(0, 0);
    top.current?.focus();
  }, []);
  return (
    <Frame label={text.title}>
      <article className="mo-terms__doc" lang={lang} dir={lang === 'ar' ? 'rtl' : 'ltr'}>
        {doc.draft && <p className="mo-terms__step"><span className="mo-terms__draft">{t('terms.draft')}</span></p>}
        <h1 className="mo-terms__title" ref={top} tabIndex={-1}>
          {text.title}
        </h1>
        <div className="mo-terms__body">
          <TermsMarkdown text={text.body} />
        </div>
      </article>
      <footer className="mo-terms__actions mo-terms__actions--end">
        <button type="button" className="o-btn o-btn--primary" onClick={onClose}>
          {t('terms.close')}
        </button>
      </footer>
    </Frame>
  );
}

export function TermsScreen({
  blocks,
  owner,
  company,
  onDone,
  onSignOut,
}: {
  blocks: TermsBlock[];
  owner: boolean;
  company: string;
  onDone: () => void;
  onSignOut: () => void;
}) {
  const { t, i18n } = useTranslation('auth');
  const s = useSession();
  const lang: TermsLangValue = i18n.language === 'ar' ? 'ar' : 'fr';
  const [ticked, setTicked] = useState<Set<string>>(() => new Set());
  const [reading, setReading] = useState<TermsPendingDocValue | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const baseId = useId();
  const title = owner ? t('terms.ownerTitle') : t('terms.staffTitle', { company });
  const ready = blocks.every((b) => b.optional || ticked.has(b.id));

  if (reading) return <TermsReader doc={reading} lang={lang} onClose={() => setReading(null)} />;

  const post = (d: TermsPendingDocValue) =>
    s.client.route(() => s.transport.post(TERMS_ACCEPT_PATH, { kind: d.kind, version: d.version, lang, sha256: d.texts[lang].sha256 }), TermsAcceptAnswer);

  const submit = async () => {
    if (busy || !ready) return;
    setBusy(true);
    setError(null);
    const chosen = blocks.filter((b) => ticked.has(b.id));
    try {
      // the required documents first (no PIN), the AI text last (the owner's PIN if the last one is too old)
      for (const b of chosen.filter((x) => !x.optional)) for (const d of b.docs) await post(d);
    } catch (e) {
      setBusy(false);
      if (e instanceof ApiFailure && e.code === 'terms_outdated') {
        setError(t('terms.outdated'));
        window.setTimeout(onDone, 1500);
        return;
      }
      setError(t('terms.acceptError'));
      return;
    }
    for (const b of blocks.filter((x) => x.optional && !ticked.has(x.id))) for (const d of b.docs) rememberLater(d);
    try {
      for (const b of chosen.filter((x) => x.optional)) for (const d of b.docs) await withStepUp(s, () => post(d));
    } catch {
      // the required documents are recorded; the AI box stays on the screen (the next load shows only it)
      setBusy(false);
      setError(t('terms.aiNotOn'));
      return;
    }
    onDone();
  };

  return (
    <Frame label={title}>
      <section className="mo-terms__card mo-terms__screen" lang={lang} dir={lang === 'ar' ? 'rtl' : 'ltr'}>
        <h1 className="mo-terms__title">{title}</h1>
        {blocks.some((b) => b.docs.some((d) => d.draft)) && <p className="mo-terms__step"><span className="mo-terms__draft">{t('terms.draft')}</span></p>}
        <ul className="mo-terms__blocks">
          {blocks.map((b) => {
            const first = b.docs[0]!;
            const heading = b.id === 'legal' && b.docs.length > 1 ? t('terms.legalHeading') : first.texts[lang].title;
            const boxId = `${baseId}-${b.id}`;
            return (
              <li key={b.id} className="mo-terms__block" data-block={b.id}>
                <h2 className="mo-terms__block-title">
                  {heading}
                  {b.optional && <span className="mo-terms__optional">{t('terms.optional')}</span>}
                </h2>
                {b.docs.map((d) => (
                  <p key={d.kind} className="mo-terms__summary">
                    {d.texts[lang].summary}
                  </p>
                ))}
                {b.optional && <p className="mo-terms__help">{t('terms.aiOptionalHelp')}</p>}
                <label className="mo-terms__check" htmlFor={boxId}>
                  <input
                    id={boxId}
                    type="checkbox"
                    checked={ticked.has(b.id)}
                    disabled={busy}
                    onChange={(e) => {
                      const next = new Set(ticked);
                      if (e.target.checked) next.add(b.id);
                      else next.delete(b.id);
                      setTicked(next);
                    }}
                  />
                  <span>{first.texts[lang].checkbox}</span>
                </label>
                <p className="mo-terms__links">
                  {b.docs.map((d) => (
                    <button
                      key={d.kind}
                      type="button"
                      className="o-btn o-btn--link mo-terms__read"
                      aria-label={t('terms.readTitle', { title: d.texts[lang].title })}
                      onClick={() => setReading(d)}
                    >
                      {b.docs.length > 1 ? d.texts[lang].title : t('terms.read')}
                    </button>
                  ))}
                </p>
              </li>
            );
          })}
        </ul>
        <div className="mo-terms__actions">
          {error && (
            <p className="mo-auth__error" role="alert">
              {error}
            </p>
          )}
          {!ready && <p className="mo-terms__help">{t('terms.tickHelp')}</p>}
          <button
            type="button"
            className="o-btn o-btn--primary mo-terms__accept"
            disabled={!ready || busy}
            aria-busy={busy || undefined}
            onClick={() => void submit()}
          >
            {busy ? t('terms.accepting') : owner ? t('terms.enterOwner') : t('terms.enterStaff')}
          </button>
          <button type="button" className="o-btn o-btn--link mo-terms__signout" onClick={onSignOut} disabled={busy}>
            {t('terms.signOut')}
          </button>
        </div>
      </section>
    </Frame>
  );
}
