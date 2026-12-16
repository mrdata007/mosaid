import { meCompany } from '@erp/contract';
import { useCallback, useEffect, useRef, useState } from 'react';
import { Link, useLocation, useMatch, useNavigate } from 'react-router';
import { useTranslation } from 'react-i18next';
import { useOp } from '../api/query';
import { firstAction, grantsAction, visibleApps } from '../apps/registry';
import { useSession } from '../auth/session';
import { useLabel, usePermissions, useShellConfig } from './context';
import { ChevronIcon, MosaidMark } from '../views/icons-shell';
import { AppIcon } from './AppIcon';
import { FinanceName, financeLabel } from './FinanceName';
import { GridIcon, SearchIcon, SidebarIcon } from '../views/icons';
import { INSTALL_PATH } from '../pwa/install';
import { useMediaQuery } from '../styles/useMediaQuery';
import { currentTheme, selectTheme } from '../styles/appearance';
import { CheckerBadge } from '../apps/verification/CheckerBadge';
import sun from '../assets/theme/sun.svg';
import moon from '../assets/theme/moon.svg';
import signOut from '../assets/theme/log-out.svg';
import { MosaidLogo } from './MosaidLogo';
import { inAppBack } from './in-app-history';
import type { ReactNode } from 'react';

function Appearance() {
  const { t } = useTranslation('shell');
  const [active, setActive] = useState(currentTheme);
  useEffect(() => {
    const observer = new MutationObserver(() => setActive(currentTheme()));
    observer.observe(document.documentElement, { attributes: true, attributeFilter: ['data-theme'] });
    return () => observer.disconnect();
  }, []);
  return (
    <div className="design-appearance" role="group" aria-label={t('appearance')}>
      {(['light', 'dark'] as const).map((mode) => (
        <button
          key={mode}
          type="button"
          aria-label={t(mode)}
          title={t(mode)}
          aria-pressed={mode === active}
          onClick={() => {
            selectTheme(mode);
            setActive(mode);
          }}
        >
          <img src={mode === 'light' ? sun : moon} alt={''} />
          <span className="design-hdr-label">{t(`${mode}Short`)}</span>
        </button>
      ))}
    </div>
  );
}

export function CustomerNav({ utilities, sections, search }: { utilities: ReactNode; sections: ReactNode; search: () => void }) {
  const { t } = useTranslation('shell');
  const { apps } = useShellConfig();
  const granted = usePermissions();
  const label = useLabel();
  const session = useSession();
  const loc = useLocation();
  const navigate = useNavigate();
  const wide = !useMediaQuery('(width < 64em)');
  const phone = useMediaQuery('(width < 30em)');
  const companyName = useOp(meCompany, {}, { retry: false }).data?.name?.trim() || null;
  const match = useMatch('/a/:app/:action/*');
  const allowed = visibleApps(apps, granted);
  const app = allowed.find((a) => a.id === match?.params.app);
  const action = match?.params.action;
  const record = match?.params['*'];
  const grid = loc.pathname === '/' || loc.pathname === '/apps';
  const title =
    (app ? label(app.nameKey) : undefined) ??
    (loc.pathname === '/profil'
      ? t('profile')
      : loc.pathname === '/abonnement'
        ? t('subscription')
        : loc.pathname === INSTALL_PATH
          ? t('installApp')
          : loc.pathname === '/premiers-pas'
            ? t('guideTitle')
            : t('apps'));
  const [folded, setFolded] = useState(false);
  const destinationsRef = useRef<HTMLElement>(null);
  const [scrollCue, setScrollCue] = useState({ top: false, bottom: false });
  const syncScrollCue = useCallback(() => {
    const el = destinationsRef.current;
    if (!el) return;
    const top = el.scrollTop > 2;
    const last = el.lastElementChild;
    const elRect = el.getBoundingClientRect();
    const bottom =
      last && elRect.height > 0
        ? last.getBoundingClientRect().bottom - elRect.bottom > 2
        : el.scrollHeight - el.scrollTop - el.clientHeight > 2;
    setScrollCue((prev) => (prev.top === top && prev.bottom === bottom ? prev : { top, bottom }));
  }, []);
  useEffect(() => {
    const nav = destinationsRef.current;
    if (!nav || grid || !app?.id) return;
    const active = nav.querySelector<HTMLElement>('[aria-current="page"]');
    if (active && active === nav.lastElementChild) {
      nav.scrollTop = nav.scrollHeight;
    } else {
      active?.scrollIntoView?.({ block: 'center' });
    }
    syncScrollCue();
    const raf = window.requestAnimationFrame(syncScrollCue);
    const timer = window.setTimeout(syncScrollCue, 350);
    return () => {
      window.cancelAnimationFrame(raf);
      window.clearTimeout(timer);
    };
  }, [grid, app?.id, syncScrollCue]);
  useEffect(() => {
    const nav = destinationsRef.current;
    if (!nav) return;
    const raf = window.requestAnimationFrame(syncScrollCue);
    if (typeof ResizeObserver === 'undefined') return () => window.cancelAnimationFrame(raf);
    const ro = new ResizeObserver(syncScrollCue);
    ro.observe(nav);
    return () => {
      window.cancelAnimationFrame(raf);
      ro.disconnect();
    };
  }, [syncScrollCue, allowed.length, folded]);
  const base = app && action ? `/a/${app.id}/${action}` : '/apps';
  const from = loc.state?.from;
  // A smart button can open a record from a different app. Check its origin against current grants.
  const permittedOrigin = (value: unknown): value is string => {
    if (typeof value !== 'string') return false;
    const path = value.split(/[?#]/, 1)[0]!.split('/');
    const source = allowed.find((item) => item.id === path[2]);
    if (path[0] !== '' || path[1] !== 'a' || !source || !path[3]) return false;
    const destination = Object.hasOwn(source.actions, path[3]) && source.actions[path[3]];
    return !!destination && grantsAction(granted, destination);
  };
  const origin = permittedOrigin(from) && from !== loc.pathname + loc.search ? from : null;
  const preview = Boolean(record?.endsWith('/apercu'));
  const gridOrigin = permittedOrigin(loc.state?.gridOrigin) ? loc.state.gridOrigin : null;
  // the "up" destination: used when there is no in-app page behind this one (see the Back link below)
  function backDestination() {
    if (preview) return loc.pathname.slice(0, -'/apercu'.length);
    if (record) return origin ?? base;
    const params = new URLSearchParams(loc.search);
    // a detail opened in the address (an import, a Checker case, a Paramètres section): back closes it
    const detail = params.has('import')
      ? 'import'
      : app?.id === 'verification' && params.has('c')
        ? 'c'
        : app?.id === 'parametres' && params.has('section')
          ? 'section'
          : null;
    if (detail) {
      params.delete(detail);
      return params.size ? base + '?' + params : base;
    }
    return origin ?? '/apps';
  }
  const renderApp = (a: (typeof allowed)[number]) => (
    <Link
      key={a.id}
      to={`/a/${a.id}/${firstAction(a, granted)}`}
      title={label(a.nameKey)}
      aria-label={t('openApp', { name: a.id === 'finance' ? financeLabel(label) : label(a.nameKey) })}
      aria-current={!grid && a.id === app?.id ? 'page' : undefined}
    >
      <AppIcon app={a} />
      {a.id === 'finance' ? <FinanceName /> : <span>{label(a.nameKey)}</span>}
    </Link>
  );
  const heading = (
    <>
      <strong className="o-navbar__brand-text" title={title}>{app?.id === 'finance' ? <FinanceName /> : title}</strong>
      {companyName && (
        <span className="design-company" dir="auto" title={companyName} aria-label={companyName}>
          <bdi>{companyName}</bdi>
        </span>
      )}
    </>
  );
  return (
    <>
      <header className="o-navbar design-header">
        <div className="design-heading">
          {app ? (
            <Link className="o-navbar__brand" title={title} to={`/a/${app.id}/${firstAction(app, granted)}`}>
              {heading}
            </Link>
          ) : heading}
        </div>
        <button className="design-search" type="button" onClick={search} aria-label={t('search.menu')}>
          <SearchIcon />
          <span>{t('searchShort')}</span>
        </button>
        <div className="o-navbar__systray">
          {!phone && <Appearance />}
          {utilities}
        </div>
      </header>
      <nav className="design-path" aria-label={t('apps')}>
        {grid ? (
          <button
            aria-label={t('back')}
            className="design-back"
            disabled={!gridOrigin}
            type="button"
            onClick={() => {
              if (!gridOrigin) return;
              // the page the grid was opened from is the one behind: go back to it (no new entry, so its own
              // Retour still leads where it led before); else take its place
              if (inAppBack()?.path === gridOrigin) void navigate(-1);
              else void navigate(gridOrigin, { replace: true });
            }}
          >
            <ChevronIcon />
          </button>
        ) : (
          <Link
            className="design-back"
            aria-label={t('back')}
            title={t('back')}
            to={backDestination()}
            state={preview ? loc.state : undefined}
            onClick={(event) => {
              // owner 2026-12-15: the page he was on just before, like the browser's Back (filters, scroll, tab);
              // the "up" address above only when this tab has no in-app page behind (fresh tab, deep link, reload
              // of the first page) and for a new tab / middle click
              if (event.defaultPrevented || event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
              // A record PUSH updates the browser URL before a suspended form replaces the list.
              // During that window the visible chevron still belongs to the list. Only go back
              // early if the newly pushed record names this exact list (including its filters).
              const openingRecord = !record && loc.pathname === base && window.location.pathname.startsWith(base + '/')
                && window.history.state?.usr?.from === loc.pathname + loc.search;
              if (!openingRecord && !inAppBack()) return;
              event.preventDefault();
              void navigate(-1);
            }}
          >
            <ChevronIcon />
          </Link>
        )}
        <Link
          className="design-home"
          to="/apps"
          state={grid ? loc.state : { gridOrigin: loc.pathname + loc.search }}
          aria-current={grid ? 'page' : undefined}
          aria-label={t('homeNamed')}
        >
          {wide ? <GridIcon /> : <MosaidMark />}
          {t('apps')}
        </Link>
        {sections}
        {!wide && (
          <div className="design-mobile-checks">
            <CheckerBadge />
          </div>
        )}
      </nav>
      <aside className="design-rail" data-folded={folded || undefined} aria-label={t('apps')}>
        <div className="design-brand">
          <MosaidLogo alt={'Mosaid'} />
          <button type="button" title={t('rail')} aria-label={t('rail')} aria-expanded={!folded} onClick={() => setFolded(!folded)}>
            <SidebarIcon />
          </button>
        </div>
        <div
          className="design-destinations-wrap"
          data-scroll-top={scrollCue.top || undefined}
          data-scroll-more={scrollCue.bottom || undefined}
        >
          <nav ref={destinationsRef} className="design-destinations" aria-label={t('sections')} onScroll={syncScrollCue}>
            {allowed.filter((a) => a.id !== 'parametres').map(renderApp)}
          </nav>
        </div>
        {wide && (
          <div className="design-review">
            <CheckerBadge />
          </div>
        )}
        <div className="design-rail-foot">
          {allowed.filter((a) => a.id === 'parametres').map(renderApp)}
          <button type="button" title={t('logout')} onClick={() => void session.logout()}>
            <img src={signOut} alt={''} />
            <span>{t('logout')}</span>
          </button>
        </div>
      </aside>
    </>
  );
}
