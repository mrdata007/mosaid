import { meCompany } from '@erp/contract';
import { useEffect, useRef, useState } from 'react';
import { FLAT_MAX, groupByDomain, LEAD_APP } from './home-domains';
import { Link, useLocation, useMatch, useNavigate } from 'react-router';
import { useTranslation } from 'react-i18next';
import { useOp } from '../api/query';
import { firstAction, grantsAction, visibleApps } from '../apps/registry';
import { useSession } from '../auth/session';
import { useLabel, usePermissions, useShellConfig } from './context';
import { ChevronIcon, MosaidMark } from '../views/icons-shell';
import { AppIcon } from './AppIcon';
import { FinanceName, financeLabel } from './FinanceName';
import { GridIcon, SearchIcon, SidebarIcon } from '../views/icons-nav';
import { INSTALL_PATH } from '../pwa/install';
import { useMediaQuery } from '../styles/useMediaQuery';
import { CheckerBadge } from '../apps/verification/CheckerBadge';
import signOut from '../assets/theme/log-out.svg';
import { MosaidLogo } from './MosaidLogo';
import { inAppBack } from './in-app-history';
import type { ReactNode } from 'react';

/** Brings the open app fully into the rail: the last one needs the end of the list, the others its middle. */
function reveal(nav: HTMLElement | null) {
  const active = nav?.querySelector<HTMLElement>('[aria-current="page"]');
  if (!nav || !active) return;
  const links = nav.querySelectorAll('a');
  if (active === links[links.length - 1]) nav.scrollTop = nav.scrollHeight;
  else active.scrollIntoView?.({ block: 'center' });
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
          : loc.pathname === '/premiers-pas' || loc.pathname === '/premiers-pas/activer'
            ? t('guideTitle')
            : t('apps'));
  const [folded, setFolded] = useState(false);
  const destinationsRef = useRef<HTMLElement>(null);
  useEffect(() => {
    if (!grid && app?.id) reveal(destinationsRef.current);
  }, [grid, app?.id]);

  // Keep the edge fades in sync after navigation and after the rail finishes resizing.
  // Scrolling changes only these two attributes, without rendering the whole shell.
  useEffect(() => {
    const nav = destinationsRef.current;
    const wrap = nav?.parentElement;
    if (!nav || !wrap) return;
    const update = () => {
      const last = nav.lastElementChild;
      const box = nav.getBoundingClientRect();
      const remaining = last && box.height ? last.getBoundingClientRect().bottom - box.bottom : nav.scrollHeight - nav.scrollTop - nav.clientHeight;
      wrap.toggleAttribute('data-scroll-top', nav.scrollTop > 2);
      wrap.toggleAttribute('data-scroll-more', remaining > 2);
    };
    // the rail can still be growing when the first reveal runs (counts, the review card): look again, never on scroll
    const settle = () => {
      const active = !grid && nav.querySelector('[aria-current="page"]');
      if (active && active.getBoundingClientRect().bottom > nav.getBoundingClientRect().bottom + 1) reveal(nav);
      update();
    };
    update();
    const frame = requestAnimationFrame(update);
    const timer = setTimeout(settle, 350);
    const observer = typeof ResizeObserver !== 'undefined' && new ResizeObserver(settle);
    if (observer) observer.observe(nav);
    nav.addEventListener('scroll', update);
    return () => {
      cancelAnimationFrame(frame);
      clearTimeout(timer);
      if (observer) observer.disconnect();
      nav.removeEventListener('scroll', update);
    };
  }, [grid, app?.id, allowed.length, folded]);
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
      : (app?.id === 'verification' || app?.id === 'messages') && params.has('c')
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
  // the list under the grid's own headings (home-domains.ts), so an app is found in the same place on both
  const railApps = allowed.filter((a) => a.id !== 'parametres');
  const flat = allowed.length <= FLAT_MAX;
  const heading = (
    <>
      {/* the launcher has its own page title: do not write « Applications » above it too */}
      {!grid && <strong className="o-navbar__brand-text" title={title}>{app?.id === 'finance' ? <FinanceName /> : title}</strong>}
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
          {utilities}
        </div>
      </header>
      <nav className="design-path" aria-label={t('apps')}>
        {grid ? gridOrigin && (
          <button
            aria-label={t('back')}
            className="design-back"
            type="button"
            onClick={() => {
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
        <div className="design-destinations-wrap">
          <nav ref={destinationsRef} className="design-destinations" aria-label={t('sections')}>
            {flat ? railApps.map(renderApp) : (
              <>
                {railApps.filter((a) => a.id === LEAD_APP).map(renderApp)}
                {groupByDomain(railApps).map((g) => (
                  <div key={g.id} className="design-rail-group" role="group" aria-labelledby={`design-rail-${g.id}`}>
                    <span id={`design-rail-${g.id}`}>{t(`domains.${g.id}`)}</span>
                    {g.apps.map(renderApp)}
                  </div>
                ))}
              </>
            )}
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
