// Home (G-01): one tile per app the person may open — a branded symbol and a caption.
// Replica build: the 33 catalogued tiles in the reference's order; apps not built are inert stubs.
// Pointer over / focus on a tile starts loading that app's screens chunk (bundle budget: apps load on demand).
import { withArabic } from '../i18n';
import { useQueryClient } from '@tanstack/react-query';
import { lazy, Suspense, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { Link, Navigate, useLocation } from 'react-router';
import { useTranslation } from 'react-i18next';
import { useApiClient } from '../api/query';
import { CATALOGUE_TILES } from '../apps/catalogue';
import { hiddenFinanceActions } from '../apps/comptabilite/finance/agent-menu';
import { firstAction, grantsAction, visibleApps, type AppDef } from '../apps/registry';
import { useOptionalSession } from '../auth/session';
import { readPref } from '../lib/prefs';
import { usePlan } from '../plan/context';
import { useOptionalVoiceChatContext } from '../voice-chat/context';
import { SearchIcon } from '../views/icons-nav';
import { ChevronIcon, StubAppIcon } from '../views/icons-shell';
import { showStubs } from '../views/replica';
import { Empty } from '../views/states/states';
import { useActivitySummary } from './ActivityMenu';
import { prefetchApp } from './app-screens';
import { AppIcon } from './AppIcon';
import { financeLabel, FinanceName } from './FinanceName';
import { HomeSkeleton } from './HomeSkeleton';
import { findPages } from './global-search-pages';
import { dueByApp } from './home-counts';
import { readRecent, RECENT_MAX, rememberApp, rove, tileForKey } from './home-nav';
import { domainHue, FLAT_MAX, groupByDomain, LEAD_APP } from './home-domains';
import './bureau-launcher.css';
import { legacyCodesFor, useLabel, useLegacyModules, useLegacyPending, usePermissions, useShellConfig } from './context';

// the same lazy dialog the navbar opens
const GlobalSearch = lazy(() => withArabic(import('./GlobalSearch')));
// F11: the existing "talk to Mosaid IA" mic, loaded only for who may use it
const TalkToSaid = lazy(() => withArabic(import('../voice-chat/TalkToSaid')).then((m) => ({ default: m.TalkToSaid })));
// F1: the camera shortcut (stock scanner), loaded only for who may open the stock screen
const HomeScan = lazy(() => withArabic(import('./HomeScan')).then((m) => ({ default: m.HomeScan })));
const NO_HIDDEN: ReadonlySet<string> = new Set();
const ACCUEIL_PATH = '/a/accueil/accueil';
const isStartPref = (v: unknown): v is 'apps' | 'accueil' => v === 'apps' || v === 'accueil';

export function HomeGrid() {
  const { t } = useTranslation('shell');
  const { apps } = useShellConfig();
  const granted = usePermissions();
  const loc = useLocation();
  const plan = usePlan();
  const session = useOptionalSession();
  const client = useApiClient();
  const queries = useQueryClient();
  const label = useLabel();
  const voice = useOptionalVoiceChatContext();
  const [searching, setSearching] = useState(false);
  const home = useRef<HTMLElement>(null);
  // F10: one tab stop for all the tiles, kept after every render
  useLayoutEffect(() => {
    if (home.current) rove(home.current);
  });
  const shown = visibleApps(apps, granted);
  const due = dueByApp(shown, granted, useActivitySummary().rows);
  // UX-09: Owners default to Accueil when landing on / (unless they explicitly opted out to the grid),
  // while /apps stays directly reachable from the Applications button and non-owners keep their landing.
  const canOpenAccueil = shown.some((a) => a.id === 'accueil');
  const ownerDefaultAccueil =
    !showStubs() &&
    loc.pathname === '/' &&
    plan?.isOwner === true &&
    granted.has('users.manage') &&
    canOpenAccueil &&
    !session?.welcomeRole &&
    readPref(`home.start`, null, isStartPref) !== 'apps';
  // 0424: the apps of a module the plan no longer includes, where the company has records (read only)
  const legacy = useLegacyModules();
  const legacyPending = useLegacyPending();
  const old = apps
    .filter((a) => !shown.some((s) => s.id === a.id))
    .map((a) => ({ app: a, action: firstAction(a, new Set([...granted, ...legacyCodesFor(legacy, a.id)])) }))
    .filter((x): x is { app: AppDef; action: string } => x.action !== null && legacyCodesFor(legacy, x.app.id).length > 0);
  // Share the first read with these frequently opened views. The session owns and clears this query cache.
  useEffect(() => {
    if (ownerDefaultAccueil || showStubs() || !window.requestIdleCallback || (navigator as Navigator & { connection?: { saveData?: boolean } }).connection?.saveData) return;
    let active = true;
    const idle = window.requestIdleCallback(() => {
      const targets = visibleApps(apps, granted);
      for (const app of targets) {
        const action = firstAction(app, granted);
        if (action && (app.id === 'accueil' || app.screenLoaders?.[action])) prefetchApp(app, action);
      }
      void import('./dashboard-prefetch').then(({ warmDashboardReads }) => {
        if (active) warmDashboardReads(client, queries, targets, granted);
      }).catch(() => undefined);
    });
    return () => { active = false; window.cancelIdleCallback(idle); };
  }, [ownerDefaultAccueil, apps, granted, client, queries]);
  if (ownerDefaultAccueil) return <Navigate to={loc.search ? `${ACCUEIL_PATH}${loc.search}` : ACCUEIL_PATH} replace />;
  // F5: nothing to open. Say why and what to do; no admin contact details exist to show here.
  if (shown.length === 0 && old.length === 0) {
    // F9: old-plan apps may still be on their way; do not say "nothing" before that read answers.
    if (legacyPending) return <HomeSkeleton />;
    return (
      <div className="o-home-none">
        <Empty
          title={t('noApps.title')}
          help={t('noApps.help')}
          action={{ label: t('noApps.refresh'), onClick: () => window.location.reload() }}
          secondary={session ? { label: t('logout'), onClick: () => void session.logout().catch(() => undefined) } : undefined}
        />
      </div>
    );
  }

  // Reuse the empty search's visible shortcuts. No extra finance status request on the launcher.
  const shortcuts = showStubs() ? [] : findPages(shown, granted, null, label,
    id => id === 'comptabilite' ? hiddenFinanceActions(undefined) : NO_HIDDEN)
    // A shortcut with the same name and destination as an app tile below would only repeat it.
    .filter(p => !shown.some(a => p.to === `/a/${a.id}/${firstAction(a, granted)}` && p.title === label(a.nameKey)));
  // F10: a short grid needs no shortcut to itself; a shared device would show the previous person's apps.
  // Only ids still in `shown` are drawn, so a remembered app never outlives its permission.
  const recent = showStubs() || session?.shared || shown.length <= FLAT_MAX
    ? []
    : readRecent()
        .map((id) => shown.find((a) => a.id === id))
        .filter((a): a is AppDef => a !== undefined)
        .slice(0, RECENT_MAX);
  // F1: same rule as Analyse › Stock itself (app tile + that action)
  const stock = shown.find((a) => a.id === 'inventaire')?.actions.stock;
  const canScan = !showStubs() && stock !== undefined && grantsAction(granted, stock);
  const live = (a: AppDef) => {
    const action = firstAction(a, granted) ?? '';
    const n = due.get(a.id);
    const name = a.id === 'finance' ? financeLabel(label) : label(a.nameKey);
    return (
      <li key={a.id}>
        <Link className="o-app" data-hue={domainHue(a.id)} title={name} to={`/a/${a.id}/${action}`} onClick={() => rememberApp(a.id)} onPointerEnter={() => prefetchApp(a, action)} onFocus={() => prefetchApp(a, action)}>
          <span className="o-app__icon">
            <AppIcon app={a} />
            {n !== undefined && (
              <span className="o-systray-counter o-app__count" role="img" aria-label={t('due', { count: n })}>
                {n > 99 ? '99+' : n}
              </span>
            )}
          </span>
          <span className="o-app__caption">{a.id === 'finance' ? <FinanceName /> : label(a.nameKey)}</span>
          {!showStubs() && <ChevronIcon className="mo-launch__arrow" />}
        </Link>
      </li>
    );
  };

  return (
    <section
      ref={home}
      className="o-home"
      data-density={showStubs() ? undefined : 'touch'}
      aria-label={t('apps')}
      onFocus={(e) => rove(e.currentTarget, e.target.closest('a.o-app'))}
      onKeyDown={(e) => {
        if (e.altKey || e.ctrlKey || e.metaKey || e.shiftKey) return;
        const next = tileForKey(e.currentTarget, e.target as Element, e.key);
        if (!next) return;
        e.preventDefault();
        next.focus();
      }}
    >
      {!showStubs() && (
        <button className="o-home__search" type="button" aria-haspopup="dialog" onClick={() => setSearching(true)}>
          <SearchIcon />
          <span>{t('search.title')}</span>
        </button>
      )}
      {searching && <Suspense fallback={null}><GlobalSearch onClose={() => setSearching(false)} /></Suspense>}
      {!showStubs() && voice?.shown && (
        <div className="o-home__talk">
          <Suspense fallback={null}><TalkToSaid primary={false} /></Suspense>
        </div>
      )}
      {canScan && (
        <Suspense fallback={null}><HomeScan /></Suspense>
      )}
      {shortcuts.length > 0 && (
        <nav className="mo-launch" aria-label={t('search.shortcuts')}>
          <h2>{t('search.shortcuts')}</h2>
          {shortcuts.map(p => {
            const app = shown.find(a => a.id === p.id.split('/')[0]);
            return <Link key={p.id} to={p.to} aria-label={t('search.shortcut', { page: p.title })}>
              {app && <AppIcon app={app} />}
              <span>{p.title}</span>
            </Link>;
          })}
        </nav>
      )}
      {recent.length > 0 && (
        <section className="o-home__group" aria-labelledby="o-home-recent">
          <h2 id="o-home-recent" className="o-home__group-title">
            {t('recent')}
          </h2>
          <ul className="o-apps">{recent.map(live)}</ul>
        </section>
      )}
      {!showStubs() && <h1 className="mo-launch__title">{t('apps')}</h1>}
      {!showStubs() && shown.length > FLAT_MAX ? (
        <>
          {shown.some((a) => a.id === LEAD_APP) && <ul className="o-apps">{shown.filter((a) => a.id === LEAD_APP).map(live)}</ul>}
          {groupByDomain(shown).map((g) => (
            <section key={g.id} className="o-home__group" aria-labelledby={`o-home-${g.id}`}>
              <h2 id={`o-home-${g.id}`} className="o-home__group-title">
                {t(`domains.${g.id}`)}
              </h2>
              <ul className="o-apps">{g.apps.map(live)}</ul>
            </section>
          ))}
        </>
      ) : (
        <ul className="o-apps">
          {showStubs()
            ? CATALOGUE_TILES.map((c) => {
                const built = shown.find((a) => a.id === c.id);
                return built ? (
                  live(built)
                ) : (
                  <li key={c.id}>
                    <span className="o-app" data-stub="" aria-disabled="true" title={label(c.labelKey)}>
                      <span className="o-app__icon">
                        <StubAppIcon />
                      </span>
                      <span className="o-app__caption">{label(c.labelKey)}</span>
                      <span className="o-app__soon">{t('soon')}</span>
                    </span>
                  </li>
                );
              })
            : shown.map(live)}
        </ul>
      )}
      {old.length > 0 && (
        <section className="o-home__legacy" aria-labelledby="o-home-legacy">
          <h2 id="o-home-legacy" className="o-home__legacy-title">
            {t('legacy.title')}
          </h2>
          <p className="o-home__legacy-help">{t('legacy.help')}</p>
          <ul className="o-apps">
            {old.map(({ app: a, action }) => (
              <li key={a.id}>
                <Link className="o-app" data-hue={domainHue(a.id)} data-legacy="" title={label(a.nameKey)} to={`/a/${a.id}/${action}`} onPointerEnter={() => prefetchApp(a, action)} onFocus={() => prefetchApp(a, action)}>
                  <span className="o-app__icon">
                    <AppIcon app={a} />
                  </span>
                  <span className="o-app__caption">{label(a.nameKey)}</span>
                </Link>
              </li>
            ))}
          </ul>
        </section>
      )}
    </section>
  );
}
