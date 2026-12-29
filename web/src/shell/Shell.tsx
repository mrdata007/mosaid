// The signed-in frame: the plan strip and the navbar on top, the routed page below, toasts, and a crash
// guard per page. A blocked company (plan.status access = blocked) gets the lock page instead of the frame;
// /abonnement stays reachable (without the navbar, whose reads the API refuses then).
import { withArabic } from '../i18n';
import { mePermissions } from '@erp/contract';
import { useQueryClient } from '@tanstack/react-query';
import { lazy, Suspense, useEffect, useLayoutEffect, useRef, useState, useSyncExternalStore, type RefObject } from 'react';
import { Link, Outlet, useLocation, useMatch, useRouteError } from 'react-router';
import { useTrailRecorder } from './in-app-history';
import { useTranslation } from 'react-i18next';
import { isMissingFile } from '../lib/recovery';
import { ErrorBoundary, ErrorState, ToastProvider } from '../views/states/states';
import { showStubs } from '../views/replica';
import { opKey, useApiClient } from '../api/query';
import { codeCount, LegacyPermissions, PermissionsProvider, usePermissions, useShellConfig } from './context';
import { HomeSkeleton } from './HomeSkeleton';
import { Navbar } from './Navbar';
import { AssistantWidget } from '../assistant/AssistantWidget';
import { VoiceChatProvider } from '../voice-chat/context';
import { usePlan } from '../plan/context';
import { LockPage, PlanProvider, PlanStrip, SubscriptionPage } from '../plan/PlanShell';
import { offlineEngine, watchOfflineEngine } from '../offline/slot';
import { OPS_COUNT } from './ops-count';
import './shell.css';
import './plan.css';

// the way back to Premiers pas (onboarding/GuideReturnBar): lazy too, out of the first load
const GuideReturnBar = lazy(() => import('../onboarding/GuideReturnBar').then((m) => ({ default: m.GuideReturnBar })));
// the scroll keeper (HistoryTrail): its own small chunk, the first load stays in budget
const HistoryTrail = lazy(() => import('./HistoryTrail').then((m) => ({ default: m.HistoryTrail })));

// the owner's notices: lazy, out of the first load (they ask the server first anyway)
const OwnerNotices = lazy(() => import('./OwnerNotices').then((m) => ({ default: m.OwnerNotices })));
const PhoneAlerts = lazy(() => import('../assistant/PhoneAlerts').then((m) => ({ default: m.PhoneAlerts })));
const OfflineBar = lazy(() => withArabic(import('../offline/OfflineBar')).then((m) => ({ default: m.OfflineBar })));

function RoutedContent() {
  const { pathname, search } = useLocation();
  const { apps } = useShellConfig();
  const route = useMatch('/a/:app/*');
  const taskControls = apps.find((app) => app.id === route?.params.app)?.recordActionMenu;
  const params = new URLSearchParams(search);
  const view = params.get('view');
  const importJob = params.get('import');
  const check = pathname.startsWith('/a/verification/') ? params.get('c') : null;
  const outlet = useRef<HTMLDivElement>(null);

  useLayoutEffect(() => {
    const content = outlet.current;
    if (!content) return;
    if (content.hasAttribute('data-enter')) {
      // Back or another view switch can interrupt an entrance on the same DOM node.
      // Let CSS cancel the old animation before starting the next one.
      content.removeAttribute('data-enter');
      content.getAnimations?.({ subtree: true });
    }
    content.setAttribute('data-enter', '');
  }, [pathname, view, importJob, check]);

  // The first visible view after Suspense consumes the entrance. The outlet stays mounted
  // so editing, filtering and query refreshes preserve component state and scroll.
  return (
    <div
      ref={outlet}
      className="mo-route-content"
      data-record-controls={taskControls || undefined}
      onAnimationEnd={(event) => {
        if (event.animationName === 'mo-screen-enter' && event.target instanceof Element && event.target.parentElement === event.currentTarget) {
          event.currentTarget.removeAttribute('data-enter');
        }
      }}
    >
      <Outlet />
    </div>
  );
}

/** Work without internet: the strip (offline/OfflineBar), only where this browser has the engine. */
function OfflineStrip() {
  const engine = useSyncExternalStore(watchOfflineEngine, offlineEngine);
  if (!engine) return null;
  return (
    <ErrorBoundary fallback={() => null}>
      <Suspense fallback={null}>
        <OfflineBar />
      </Suspense>
    </ErrorBoundary>
  );
}

/** The first Tab stop of every screen: past the top bar and the rail, straight to the page. */
function SkipLink({ main }: { main: RefObject<HTMLElement | null> }) {
  const { t } = useTranslation('shell');
  return (
    <a
      className="o-skip"
      href="#contenu"
      onClick={(event) => {
        event.preventDefault(); // the router owns the address: no #contenu in it
        const el = main.current;
        if (!el) return;
        el.setAttribute('tabindex', '-1'); // only for this jump: a click in the page must not focus the whole region
        el.addEventListener('blur', () => el.removeAttribute('tabindex'), { once: true });
        el.focus();
      }}
    >
      {t('skipToContent')}
    </a>
  );
}

function Frame() {
  const main = useRef<HTMLElement>(null);
  // a state, not a ref: the bar may be drawn after the assistant already knows the person's rights
  const [assistantSlot, setAssistantSlot] = useState<HTMLSpanElement | null>(null);
  const granted = usePermissions();
  const isPoste = Boolean(useMatch('/a/poste/*'));
  return (
    <VoiceChatProvider enabled={!isPoste}>
      <div id="app" className="o-webclient" data-ops={OPS_COUNT} data-permissions={codeCount(granted)}>
        {!showStubs() && <SkipLink main={main} />}
        <PlanStrip />
        <OfflineStrip />
        <LegacyPermissions>
          <Navbar assistantSlot={setAssistantSlot} />
          <main ref={main} id="contenu" className="o-action-manager">
            {/* 0194: owner / admins only (who holds an admin role; the owner who has not activated his seat) */}
            <ErrorBoundary fallback={() => null}>
              <Suspense fallback={null}>
                <OwnerNotices />
              </Suspense>
            </ErrorBoundary>
            {/* a step opened from Premiers pas: the way back to the guide (onboarding/guide-return.ts) */}
            <ErrorBoundary fallback={() => null}>
              <Suspense fallback={null}>
                <GuideReturnBar />
              </Suspense>
            </ErrorBoundary>
            <ErrorBoundary fallback={(reset, e) => <ErrorState error={isMissingFile(e) ? e : null} onRetry={reset} />}>
              {showStubs() ? <Outlet /> : <RoutedContent />}
            </ErrorBoundary>
          </main>
        </LegacyPermissions>
        <ErrorBoundary fallback={() => null}>
          <AssistantWidget slot={assistantSlot} />
          <Suspense fallback={null}>
            <PhoneAlerts />
          </Suspense>
        </ErrorBoundary>
      </div>
    </VoiceChatProvider>
  );
}

const LockedGuideLink = lazy(() => withArabic(import('../onboarding/GuideEntry')).then((m) => ({ default: m.LockedGuideLink })));

/** F9: on the two home addresses, the loading state has the shape of the app grid. */
function useHomeFallback() {
  const root = useMatch('/');
  const apps = useMatch('/apps');
  return root || apps ? <HomeSkeleton /> : undefined;
}

function PlanGate() {
  const fallback = useHomeFallback();
  const plan = usePlan();
  const offers = useMatch('/abonnement');
  const guide = useMatch('/premiers-pas');
  if (plan?.access === 'blocked') {
    if (offers) return <SubscriptionPage standalone />;
    if (guide) return <main><Outlet /></main>;
    return (
      <LockPage guideLink={
        <ErrorBoundary fallback={() => null}>
          <Suspense fallback={null}><LockedGuideLink /></Suspense>
        </ErrorBoundary>
      } />
    );
  }
  return (
    <PermissionsProvider fallback={fallback}>
      <Frame />
    </PermissionsProvider>
  );
}

/** L2: me.permissions starts with plan.status (same cache entry as PermissionsProvider), not after it. A blocked
 * company may read it too (PLAN_BLOCKED_ALLOW), so nothing is refused. */
function WarmPermissions() {
  const client = useApiClient();
  const queries = useQueryClient();
  useEffect(() => {
    void queries.prefetchQuery({ queryKey: opKey(mePermissions, {}), queryFn: () => client.callOp(mePermissions, {}) });
  }, [client, queries]);
  return null;
}

/** The in-app trail, recorded from the first navigation (in the first load: Retour must know the page behind at once). */
function TrailRecorder() {
  useTrailRecorder();
  return null;
}

export function Shell() {
  const fallback = useHomeFallback();
  return (
    <ToastProvider>
      <WarmPermissions />
      <TrailRecorder />
      <Suspense fallback={null}>
        <HistoryTrail />
      </Suspense>
      <PlanProvider fallback={fallback}>
        <PlanGate />
      </PlanProvider>
    </ToastProvider>
  );
}

/** Router-level error (a loader / render error outside a page): error state + way home. */
export function RouteError() {
  const { t } = useTranslation('shell');
  const error = useRouteError();
  return (
    <main className="o-action-manager">
      <ErrorState error={error} />
      <p className="o-state">
        <Link to="/">{t('backHome')}</Link>
      </p>
    </main>
  );
}
