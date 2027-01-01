import '../i18n/ns/onboarding';
import { meCompany, peopleList, type OnboardingDestination, type OnboardingStatus, type OnboardingStep } from '@erp/contract';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { useEffect, useRef } from 'react';
import { Link } from 'react-router';
import { useTranslation } from 'react-i18next';
import { ApiFailure } from '../api/errors';
import { useOp } from '../api/query';
import { usePlan } from '../plan/context';
import { useShellConfig, usePermissions } from '../shell/context';
import { BuildingIcon, ClockIcon, InvoiceIcon, LayersIcon, PersonIcon, CameraPlusIcon, StarIcon } from '../views/icons';
import { Loading } from '../views/states/states';
import { guideDestination } from './destinations';
import { clearGuideReturn, guideScopes, markGuideReturn, readGuideScroll, saveGuideScroll } from './guide-return';
import { isStaleGuide } from './eligibility';
import { LanguageButtons } from '../i18n/LanguageSwitch';
import { GuideHint } from './GuideHint';
import { IndustryPicker } from './IndustryPicker';
import { PriceBasisPicker } from './PriceBasisPicker';
import { hideGuide, setGuideLater } from './status';
import { SetupLink } from './setup/SetupCard';
import { useGuideStatus } from './useGuideStatus';

const ICONS = {
  industry: StarIcon,
  company: BuildingIcon,
  data: LayersIcon,
  team: PersonIcon,
  document: InvoiceIcon,
  phone: CameraPlusIcon,
};

function StepList({ status, blocked, busy, setLater, onOpen }: {
  status: OnboardingStatus;
  blocked: boolean;
  busy: boolean;
  setLater: (key: 'industry' | 'data' | 'team', later: boolean) => void;
  /** A step's screen is being opened: remember the way back (and where the guide was scrolled). */
  onOpen: (destination: OnboardingDestination, to: string) => void;
}) {
  const { t } = useTranslation('onboarding');
  const { apps } = useShellConfig();
  const granted = usePermissions();
  const nextStep = status.steps.find((step) => step.state !== 'done' && step.state !== 'later');
  const has = (destination: 'company' | 'phone') => !blocked && status.steps.some((step) => step.destinations.includes(destination));
  const company = useOp(meCompany, {}, { enabled: has('company') });
  const people = useOp(peopleList, {}, { enabled: has('phone') });
  const owner = people.data?.find((person) => person.active && person.isOwner && person.manageable && !person.isShopAccount);

  return (
    <ul className="mo-onboarding__steps">
      {status.steps.map((step: OnboardingStep) => {
        const Icon = ICONS[step.key];
        const laterKey = step.key === 'industry' || step.key === 'data' || step.key === 'team' ? step.key : null;
        return (
          <li className="mo-onboarding__step" key={step.key}>
            <span className="mo-onboarding__icon"><Icon /></span>
            <div className="mo-onboarding__step-body">
              <div className="mo-onboarding__step-head">
                <h2>{t(`step.${step.key}.title`)}</h2>
                <span className="mo-onboarding__state" data-state={step.state}>{t(`state.${step.state}`)}</span>
              </div>
              <GuideHint step={step.key} />
              {!blocked && step.key === 'industry' && <IndustryPicker />}
              {!blocked && step.key === 'company' && granted.has('company.edit') && <PriceBasisPicker />}
              <div className="mo-onboarding__actions">
                {!blocked && step.destinations.map((destination) => {
                  const to = guideDestination(destination, apps, granted, company.data?.id, owner?.userId);
                  return to && (
                    <Link key={destination} to={to} state={destination === 'quote' ? { onboarding: true } : undefined} onClick={() => onOpen(destination, to)} className={'o-btn mo-onboarding__button ' + (step === nextStep && destination === step.destinations[0] ? 'o-btn--primary' : 'o-btn--secondary')}>
                      {t(`destination.${destination}`)}
                    </Link>
                  );
                })}
                {!blocked && step.key === 'company' && company.isError && (
                  <button className="o-btn o-btn--secondary mo-onboarding__button" type="button" onClick={() => void company.refetch()}>{t('retry')}</button>
                )}
                {!blocked && step.key === 'phone' && people.isError && (
                  <button className="o-btn o-btn--secondary mo-onboarding__button" type="button" onClick={() => void people.refetch()}>{t('retry')}</button>
                )}
                {laterKey && step.state !== 'done' && (
                  <button className="o-btn o-btn--outline mo-onboarding__button" type="button" disabled={busy} onClick={() => setLater(laterKey, step.state !== 'later')}>
                    <ClockIcon /> {t(step.state === 'later' ? 'resume' : 'later')}
                  </button>
                )}
              </div>
            </div>
          </li>
        );
      })}
    </ul>
  );
}

export function GuidePage() {
  const { t } = useTranslation('onboarding');
  const plan = usePlan();
  const businessBlocked = plan?.access === 'blocked' || plan?.access === 'read_only';
  const { query, queryKey, identity, sessionProof, transport, refresh } = useGuideStatus();
  const cache = useQueryClient();
  const save = useMutation({
    mutationFn: async (action: { key: 'industry' | 'data' | 'team'; later: boolean } | 'hide') => {
      if (!identity || !sessionProof) throw new ApiFailure(409, 'stale');
      if (action === 'hide') {
        await hideGuide(transport, identity, sessionProof, () => true);
      } else {
        await setGuideLater(transport, sessionProof, action);
      }
    },
    onSuccess: async () => {
      await cache.invalidateQueries({ queryKey });
    },
  });

  const status = !query.isError ? query.data : undefined;
  // The guide scrolls inside its own .o-content: its position is kept for the browser's Back and the return bar.
  const scroller = useRef<HTMLDivElement>(null);
  const restored = useRef(false);
  // back on the guide: the way back to it is no longer needed (the bar itself never clears here: drawn late, a lazy
  // chunk, it would wipe the marker a step link had just left)
  useEffect(() => {
    clearGuideReturn();
  }, []);
  useEffect(() => {
    if (!status || restored.current || !scroller.current) return;
    restored.current = true;
    const top = readGuideScroll();
    if (top > 0) scroller.current.scrollTop = top;
  }, [status]);
  const forbidden = query.error instanceof ApiFailure && query.error.status === 403;
  // The shell's page box (main.o-action-manager) clips, it never scrolls: every screen scrolls inside its own
  // .o-content (as ProfilePage, the lists, the forms). Without it the steps under "Votre métier" were cut off at
  // 1280 x 631 with no way to reach them (live test 2026-12-14).
  return (
    <div className="o-content mo-onboarding-page" ref={scroller} onScroll={(e) => { if (restored.current) saveGuideScroll(e.currentTarget.scrollTop); }}>
      <section className="mo-onboarding" aria-labelledby="onboarding-title">
        <div className="mo-onboarding__intro">
          {plan?.access === 'blocked' && (
            <Link className="o-btn o-btn--secondary mo-onboarding__button" to="/">{t('back')}</Link>
          )}
          <LanguageButtons />
          <h1 id="onboarding-title">{t('title')}</h1>
          {!forbidden && <p>{t('description')}</p>}
          {status && status.total > 0 && (
            <div className="mo-onboarding__overview">
              <span>{t('progress', { count: status.done, total: status.total })}</span>
              <progress className="mo-onboarding__progress" value={status.done} max={status.total} aria-label={t('progress', { count: status.done, total: status.total })} />
            </div>
          )}
        </div>
        {query.isPending && <Loading rows={3} />}
        {forbidden && <p role="alert">{t('forbidden')}</p>}
        {query.isError && !forbidden && (
          <div className="mo-onboarding__actions" role="alert">
            <p>{t('error')}</p>
            <button type="button" className="o-btn o-btn--secondary mo-onboarding__button" onClick={() => void (isStaleGuide(query.error) ? refresh() : query.refetch())}>{t('retry')}</button>
          </div>
        )}
        {status && (
          <>
            {businessBlocked && <p className="mo-onboarding__locked">{t('businessLocked')}</p>}
            {status.isOwner && !businessBlocked && <SetupLink />}
            {status.total === 0 && <p>{t('empty')}</p>}
            <StepList status={status} blocked={businessBlocked} busy={save.isPending || !sessionProof} setLater={(key, later) => save.mutate({ key, later })} onOpen={(destination, to) => {
              markGuideReturn({ scopes: guideScopes(destination, to) });
              saveGuideScroll(scroller.current?.scrollTop ?? 0);
            }} />
            {save.isError && <p role="alert">{t('saveError')}</p>}
            {status.isOwner && !status.hidden && sessionProof && (
              <button className="o-btn o-btn--outline mo-onboarding__button" type="button" disabled={save.isPending} onClick={() => save.mutate('hide')}>{t('hide')}</button>
            )}
          </>
        )}
      </section>
    </div>
  );
}
