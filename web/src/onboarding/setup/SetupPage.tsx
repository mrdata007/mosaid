// « Tout activer en une fois » (Boss, 2027-01-01; docs/owner-setup.md): five screens that take the owner from their
// trade to a ready company. It only turns the existing switches, one after the other, with the owner's own rights.
// The step and the answers live in the address, so the phone's Back button and a reload both work.
import '../../i18n/ns/onboarding';
import '../../i18n/ns/accueil';
import '../../i18n/ns/views';
import { useEffect, useRef, useState, type ComponentType, type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { Link, useSearchParams } from 'react-router';
import { ApiFailure } from '../../api/errors';
import { useApiClient } from '../../api/query';
import { BuildingIcon, CameraPlusIcon, CheckIcon, CloudUpIcon, GraphViewIcon, LineChartIcon, PaperclipIcon, PersonIcon, SlidersIcon } from '../../views/icons';
import { BellIcon, ChatIcon } from '../../views/icons-shell';
import { GlobeIcon, MicIcon } from '../../apps/parametres/icons';
import { useSession } from '../../auth/session';
import { LanguageButtons } from '../../i18n/LanguageSwitch';
import { INSTALL_PATH } from '../../pwa/install';
import { usePlan } from '../../plan/context';
import { usePermissions, useShellConfig } from '../../shell/context';
import { Dialog } from '../../views/dialog/Dialog';
import { ErrorState, Loading } from '../../views/states/states';
import { NoticeDialog } from '../../voice-chat/NoticeDialog';
import { guideDestination } from '../destinations';
import { GUIDE_PATH, guideScopes, markGuideReturn } from '../guide-return';
import { IndustryPicker } from '../IndustryPicker';
import { useGuideStatus } from '../useGuideStatus';
import { answerOf, consentLines, questionsFor, RUN, safeLines, type Answers, type ConsentId, type Question, type SafeId } from './features';
import { finishSetup } from './finished';
import { useSetupFacts } from './useSetupFacts';
import './setup.css';

const STEPS = ['trade', 'questions', 'activate', 'consent', 'ready'] as const;
type Step = (typeof STEPS)[number];
type Result = 'running' | 'done' | 'failed' | 'pin';
type Id = SafeId | ConsentId;

const ICONS: Record<Id, ComponentType<{ className?: string }>> = {
  finance: LineChartIcon,
  forecast: GraphViewIcon,
  offline: CloudUpIcon,
  messages: ChatIcon,
  construction: BuildingIcon,
  hideConstruction: SlidersIcon,
  photos: CameraPlusIcon,
  text: ChatIcon,
  voice: MicIcon,
  portal: PersonIcon,
  links: PaperclipIcon,
};
const QUESTION_ICONS = { internet: CloudUpIcon, messages: ChatIcon, photos: CameraPlusIcon } as const;
/** Chosen on their own screen: each has settings or a text to read first. */
const ELSEWHERE = [
  { id: 'emails', to: '/a/parametres/general?section=emails', Icon: BellIcon },
  { id: 'assistants', to: '/a/parametres/general?section=ia', Icon: GlobeIcon },
] as const;

const YES = 'oui';
const NO = 'non';

export function SetupPage() {
  const { t } = useTranslation('onboarding');
  const plan = usePlan();
  const setup = useSetupFacts();
  const { facts, company, trades, owner } = setup;
  const client = useApiClient();
  const { refresh } = useSession();
  const [params, setParams] = useSearchParams();
  const [unticked, setUnticked] = useState<ReadonlySet<SafeId>>(new Set());
  const [ticked, setTicked] = useState<ReadonlySet<SafeId>>(new Set());
  const [results, setResults] = useState<Partial<Record<Id, Result>>>({});
  const running = useRef(false);
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState<'text' | 'voice' | null>(null);
  const scroller = useRef<HTMLDivElement>(null);
  const title = useRef<HTMLHeadingElement>(null);

  const answers: Answers = {};
  for (const q of ['internet', 'messages', 'photos'] as const) {
    const v = params.get(q);
    if (v === YES || v === NO) answers[q] = v === YES;
  }
  const questions = questionsFor(facts);
  const effective: Answers = Object.fromEntries(questions.map((q) => [q, answerOf(q, answers, facts)]));
  const answered = questions.every((q) => effective[q] !== undefined);
  const hasTrade = facts.industries.length > 0;
  // where the page opens is decided once: picking a first trade must not carry the owner away before the second
  const [first, setFirst] = useState<Step | null>(null);
  if (first === null && !setup.pending) setFirst(hasTrade ? 'questions' : 'trade');
  const wanted = STEPS.find((s) => s === params.get('etape'));
  // an address opened at « activate » without its answers goes back to the questions
  const step: Step = !wanted ? (first ?? 'trade') : (wanted === 'activate' || wanted === 'consent') && !answered ? 'questions' : wanted;
  const index = STEPS.indexOf(step);

  // a new step starts at its top, with its title read out
  const shown = useRef<Step | null>(null);
  useEffect(() => {
    if (setup.pending) return;
    if (shown.current !== null && shown.current !== step) {
      if (scroller.current) scroller.current.scrollTop = 0;
      title.current?.focus();
    }
    shown.current = step;
  }, [step, setup.pending]);
  const companyId = company.data?.id;
  useEffect(() => {
    if (step === 'ready' && owner && companyId) finishSetup(companyId);
  }, [step, owner, companyId]);

  const go = (to: Step) =>
    setParams((p) => {
      const next = new URLSearchParams(p);
      next.set('etape', to);
      return next;
    });
  const answer = (q: Question, yes: boolean) =>
    setParams((p) => {
      const next = new URLSearchParams(p);
      next.set('etape', 'questions');
      next.set(q, yes ? YES : NO);
      return next;
    }, { replace: true });

  /** One switch after the other: one that fails leaves the others on, and says so on its own line. */
  const run = async (ids: readonly Id[]) => {
    if (running.current || ids.length === 0) return;
    running.current = true;
    setBusy(true);
    const mark = (id: Id, r: Result) => setResults((all) => ({ ...all, [id]: r }));
    try {
      for (const id of ids) {
        mark(id, 'running');
        try {
          await RUN[id](client);
          mark(id, 'done');
          // this phone follows at once, the others at their next opening (as in Paramètres)
          if (id === 'offline') void refresh();
        } catch (e) {
          mark(id, e instanceof ApiFailure && e.code === 'pin_required' ? 'pin' : 'failed');
        }
      }
      await setup.reread().catch(() => undefined);
    } finally {
      running.current = false;
      setBusy(false);
    }
  };

  // the buttons stand under the scrolled part, never over it: the last line can always be reached
  const wrap = (body: ReactNode, actions?: ReactNode) => (
    <div className="mo-setup-page">
      <div className="o-content mo-onboarding-page" ref={scroller}>
        <section className="mo-onboarding mo-setup" aria-labelledby="setup-title">{body}</section>
      </div>
      {actions && <div className="mo-setup__bar"><div className="mo-setup__actions">{actions}</div></div>}
    </div>
  );
  const plainTitle = <h1 id="setup-title" className="mo-setup__title">{t('setup.name')}</h1>;

  if (setup.pending) return wrap(<>{plainTitle}<Loading rows={4} /></>);
  if (company.error) return wrap(<>{plainTitle}<ErrorState error={company.error} onRetry={() => void company.refetch()} /></>);
  if (!owner) return wrap(<>{plainTitle}<p role="alert">{t('setup.ownerOnly')}</p></>);
  if (plan?.access === 'blocked' || plan?.access === 'read_only') {
    return wrap(
      <>
        {plainTitle}
        <p className="mo-onboarding__locked">{t('setup.readOnly')}</p>
        <Link className="o-btn o-btn--primary mo-onboarding__button" to="/abonnement">{t('setup.seePlans')}</Link>
      </>,
    );
  }

  const safe = safeLines(facts, effective);
  // hidden once done, the line would vanish: it stays with its tick
  if (results.hideConstruction === 'done' && !safe.some((l) => l.id === 'hideConstruction')) safe.push({ id: 'hideConstruction', state: 'on', ticked: false });
  const isTicked = (l: (typeof safe)[number]) => l.state === 'off' && results[l.id] !== 'done' && (l.ticked ? !unticked.has(l.id) : ticked.has(l.id));
  const tick = (id: SafeId, byDefault: boolean) => {
    const [set, change] = byDefault ? [unticked, setUnticked] : [ticked, setTicked];
    const next = new Set(set);
    if (!next.delete(id)) next.add(id);
    change(next);
  };
  const tried = (id: Id) => results[id] === 'failed' || results[id] === 'pin';
  const todo = safe.filter((l) => isTicked(l) && !tried(l.id)).map((l) => l.id);
  const consents = consentLines(facts, effective);

  const back = index > 0 && (
    <button type="button" className="o-btn o-btn--outline mo-setup__back" disabled={busy} onClick={() => go(STEPS[index - 1]!)}>{t('back')}</button>
  );
  const forward = (to: Step, disabled = false) => (
    <button type="button" className="o-btn o-btn--primary" disabled={disabled || busy} onClick={() => go(to)}>{t('setup.next')}</button>
  );

  const actions: Record<Step, ReactNode> = {
    trade: forward('questions', !hasTrade && !trades.isError),
    questions: <>{back}{forward('activate', !answered)}</>,
    activate: (
      <>
        {back}
        {todo.length > 0 || busy ? (
          <button type="button" className="o-btn o-btn--primary" disabled={busy} onClick={() => void run(todo)}>
            {busy ? t('setup.activating') : t('setup.activate', { n: todo.length })}
          </button>
        ) : forward('consent')}
      </>
    ),
    consent: <>{back}{forward('ready')}</>,
    ready: (
      <>
        {back}
        <Link className="o-btn o-btn--outline" to={GUIDE_PATH}>{t('reopen')}</Link>
        <Link className="o-btn o-btn--primary" to="/">{t('setup.open')}</Link>
      </>
    ),
  };

  return wrap(
    <>
      <header className="mo-setup__head">
        <div className="mo-setup__top">
          <span className="mo-setup__name">{t('setup.name')}</span>
          <LanguageButtons />
        </div>
        <ol className="mo-setup__steps" aria-label={t('setup.steps')}>
          {STEPS.map((s, i) => (
            <li key={s} aria-current={i === index ? 'step' : undefined} data-done={i < index || undefined}>
              <span className="mo-setup__n">{i < index ? <CheckIcon /> : i + 1}</span>
              <span className="mo-setup__step-label">{t(`setup.step.${s}`)}</span>
            </li>
          ))}
        </ol>
        <h1 id="setup-title" className="mo-setup__title" ref={title} tabIndex={-1}>{t(`setup.title.${step}`)}</h1>
        <p className="mo-setup__lead">{t(`setup.lead.${step}`)}</p>
        {setup.incomplete && step !== 'ready' && (
          <div className="mo-setup__warn" role="alert">
            <span>{t('setup.incomplete')}</span>
            <button type="button" className="o-btn o-btn--secondary mo-onboarding__button" onClick={() => void setup.reread()}>{t('retry')}</button>
          </div>
        )}
      </header>

      {step === 'trade' && (
        <>
          <IndustryPicker />
        </>
      )}

      {step === 'questions' && (
        <>
          <ul className="mo-setup__list">
            {questions.map((q) => {
              const Icon = QUESTION_ICONS[q];
              return (
                <li key={q} className="mo-setup__line mo-setup__question">
                  <span className="mo-onboarding__icon"><Icon /></span>
                  <div className="mo-setup__text">
                    <strong id={`setup-q-${q}`}>{t(`setup.question.${q}.ask`)}</strong>
                    <span>{t(`setup.question.${q}.why`)}</span>
                  </div>
                  <div className="mo-setup__yesno" role="group" aria-labelledby={`setup-q-${q}`}>
                    {[true, false].map((yes) => (
                      <button key={String(yes)} type="button" className="o-btn o-btn--outline mo-setup__choice" aria-pressed={effective[q] === yes} onClick={() => answer(q, yes)}>
                        {effective[q] === yes && <CheckIcon />}
                        {t(yes ? 'setup.yes' : 'setup.no')}
                      </button>
                    ))}
                  </div>
                </li>
              );
            })}
          </ul>
        </>
      )}

      {step === 'activate' && (
        <>
          <ul className="mo-setup__list" aria-busy={busy || undefined}>
            {safe.map((l) => {
              const Icon = ICONS[l.id];
              const result = results[l.id];
              const on = l.state === 'on' || result === 'done';
              const text = (
                <span className="mo-setup__text">
                  <strong>{t(`setup.feature.${l.id}.name`)}</strong>
                  <span>{t(`setup.feature.${l.id}.what`)}</span>
                </span>
              );
              if (l.state === 'off' && !on && result === undefined) {
                return (
                  <li key={l.id}>
                    <label className="mo-setup__line mo-setup__pick">
                      <span className="mo-onboarding__icon"><Icon /></span>
                      {text}
                      <input type="checkbox" className="o-check" checked={isTicked(l)} disabled={busy} onChange={() => tick(l.id, l.ticked)} />
                    </label>
                  </li>
                );
              }
              return (
                <li key={l.id} className="mo-setup__line">
                  <span className="mo-onboarding__icon"><Icon /></span>
                  {text}
                  <LineEnd on={on} done={t(l.id === 'hideConstruction' ? 'setup.hidden' : 'setup.on')} locked={l.state === 'locked'} result={result} busy={busy} onRetry={() => void run([l.id])} />
                </li>
              );
            })}
          </ul>
          {safe.length === 0 && <p>{t('setup.nothing')}</p>}
          <p className="mo-setup__note">{t('setup.reversible')}</p>
        </>
      )}

      {step === 'consent' && (
        <>
          <ul className="mo-setup__list" aria-busy={busy || undefined}>
            {consents.map((l) => {
              const Icon = ICONS[l.id];
              const result = results[l.id];
              const on = l.state === 'on' || result === 'done';
              const ask = () => (l.id === 'text' || l.id === 'voice' ? setNotice(l.id) : void run([l.id]));
              return (
                <li key={l.id} className="mo-setup__line">
                  <span className="mo-onboarding__icon"><Icon /></span>
                  <span className="mo-setup__text">
                    <strong>{t(`setup.feature.${l.id}.name`)}</strong>
                    <span>{t(`setup.feature.${l.id}.what`)}</span>
                  </span>
                  {!on && l.state === 'off' && result === undefined ? (
                    <button type="button" className="o-btn o-btn--secondary mo-setup__accept" aria-label={t('setup.acceptNamed', { name: t(`setup.feature.${l.id}.name`) })} disabled={busy} onClick={ask}>
                      {t('setup.accept')}
                    </button>
                  ) : (
                    <LineEnd on={on} done={t('setup.on')} locked={l.state === 'locked'} result={result} busy={busy} onRetry={ask} />
                  )}
                </li>
              );
            })}
            {ELSEWHERE.map(({ id, to, Icon }) => (
              <li key={id} className="mo-setup__line">
                <span className="mo-onboarding__icon"><Icon /></span>
                <span className="mo-setup__text">
                  <strong>{t(`setup.elsewhere.${id}.name`)}</strong>
                  <span>{t(`setup.elsewhere.${id}.what`)}</span>
                </span>
                <Link className="o-btn o-btn--outline mo-setup__accept" to={to}>{t('setup.choose')}</Link>
              </li>
            ))}
          </ul>
        </>
      )}

      {step === 'ready' && <Ready active={[...safe, ...consents].filter((l) => l.state === 'on' && l.id !== 'hideConstruction').map((l) => l.id)} companyId={companyId} />}

      {notice === 'voice' && (
        <NoticeDialog acceptLabel={t('setup.accept')} onCancel={() => setNotice(null)} onAccept={() => { setNotice(null); void run(['voice']); }} />
      )}
      {notice === 'text' && <TextNotice onCancel={() => setNotice(null)} onAccept={() => { setNotice(null); void run(['text']); }} />}
    </>,
    actions[step],
  );
}

/** What stands at the end of a line that is no longer a choice: on, not in the plan, running, or to try again. */
function LineEnd({ on, done, locked, result, busy, onRetry }: { on: boolean; done: string; locked: boolean; result: Result | undefined; busy: boolean; onRetry: () => void }) {
  const { t } = useTranslation('onboarding');
  if (on) return <span className="mo-setup__state" data-state="on" role="status"><CheckIcon />{done}</span>;
  if (locked) return <Link className="mo-setup__plan" to="/abonnement">{t('setup.withPro')}</Link>;
  if (result === 'running') return <span className="mo-setup__state" role="status">{t('setup.activating')}</span>;
  return (
    <span className="mo-setup__failed" role="alert">
      <span>{t(result === 'pin' ? 'setup.pinMissing' : 'setup.failed')}</span>
      <button type="button" className="o-btn o-btn--secondary mo-onboarding__button" disabled={busy} onClick={onRetry}>{t('retry')}</button>
    </span>
  );
}

/** The full notice of the written assistant, word for word the one of Paramètres. */
function TextNotice({ onAccept, onCancel }: { onAccept: () => void; onCancel: () => void }) {
  const { t } = useTranslation('accueil');
  const { t: ts } = useTranslation('onboarding');
  return (
    <Dialog
      title={t('voice.textTitle')}
      onClose={onCancel}
      centered
      buttons={[
        { label: ts('setup.accept'), onClick: onAccept, primary: true },
        { label: t('voice.noticeCancel'), onClick: onCancel },
      ]}
    >
      <p className="mo-talk__notice"><strong>{t('voice.textNoticeTitle')}</strong> {t('voice.textNoticeBody')}</p>
    </Dialog>
  );
}

function Ready({ active, companyId }: { active: Id[]; companyId: string | undefined }) {
  const { t } = useTranslation('onboarding');
  const { apps } = useShellConfig();
  const granted = usePermissions();
  const { query } = useGuideStatus();
  // the guide's own steps, still open: the same truth as « Premiers pas »
  const left = (query.data?.steps ?? []).flatMap((s) => {
    if (s.state === 'done' || s.key === 'industry' || s.key === 'phone') return [];
    for (const destination of s.destinations) {
      const to = guideDestination(destination, apps, granted, companyId, undefined);
      if (to) return [{ key: s.key, destination, to }];
    }
    return [];
  });
  return (
    <>
      {active.length > 0 && (
        <section aria-labelledby="setup-active">
          <h2 id="setup-active" className="mo-setup__h2">{t('setup.active')}</h2>
          <ul className="mo-setup__done">
            {active.map((id) => <li key={id}><CheckIcon />{t(`setup.feature.${id}.name`)}</li>)}
          </ul>
        </section>
      )}
      <section aria-labelledby="setup-left">
        <h2 id="setup-left" className="mo-setup__h2">{t('setup.left')}</h2>
        <ul className="mo-setup__list">
          {left.map(({ key, destination, to }) => (
            <li key={key} className="mo-setup__line">
              <span className="mo-setup__text"><strong>{t(`step.${key}.title`)}</strong></span>
              <Link className="o-btn o-btn--secondary mo-setup__accept" to={to} state={destination === 'quote' ? { onboarding: true } : undefined} onClick={() => markGuideReturn({ scopes: guideScopes(destination, to) })}>
                {t(`destination.${destination}`)}
              </Link>
            </li>
          ))}
          <li className="mo-setup__line">
            <span className="mo-setup__text"><strong>{t('setup.phone.install')}</strong></span>
            <Link className="o-btn o-btn--secondary mo-setup__accept" to={INSTALL_PATH}>{t('setup.phone.installGo')}</Link>
          </li>
          <li className="mo-setup__line">
            <span className="mo-setup__text"><strong>{t('setup.phone.alerts')}</strong></span>
            <Link className="o-btn o-btn--secondary mo-setup__accept" to="/profil">{t('setup.phone.alertsGo')}</Link>
          </li>
        </ul>
        {query.isError && <p role="alert">{t('error')}</p>}
      </section>
    </>
  );
}
