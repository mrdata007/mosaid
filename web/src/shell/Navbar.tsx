// Top bar (Mosaid v1.0): deep indigo bar with always-reachable Home (app grid) button,
// visible Back button on every non-home screen (desktop + phone), app brand & section menus,
// quick search trigger, systray, and user menu with Light/Dark theme toggle.
import { lazy, Suspense, useEffect, useState } from 'react';
import { Link, useLocation, useMatch } from 'react-router';
import { useTranslation } from 'react-i18next';
import { firstAction, visibleMenu, type AppDef, type MenuNode } from '../apps/registry';
import { useSession } from '../auth/session';
import { readTheme, setTheme, type Theme } from '../lib/theme';
import { Dropdown } from '../views/Dropdown';
import { BackArrowIcon, ChatIcon, HomeGridIcon, MenuIcon, MoonIcon, MosaidMark, SearchShellIcon, SunIcon } from '../views/icons-shell';
import { CheckerBadge } from '../apps/verification/CheckerBadge';
import { ActivityMenu } from './ActivityMenu';
import { NoticeMenu } from './NoticeMenu';
import { showStubs } from '../views/replica';
import { useLabel, usePermissions, useShellConfig } from './context';
import { AppIcon } from './HomeGrid';

// the search dialog (list ops, links) loads on the first click of the magnifier
const GlobalSearch = lazy(() => import('./GlobalSearch'));

function MenuItems({ app, nodes, close, depth }: { app: AppDef; nodes: MenuNode[]; close: () => void; depth: number }) {
  const label = useLabel();
  return (
    <>
      {nodes.map((n) =>
        n.drop && !n.children ? (
          // replica build only (visibleMenu): an Odoo-only entry, drawn inert
          <span key={n.id} role="menuitem" aria-disabled="true" className={depth > 0 ? 'o-menu__item o-menu__item--indent' : 'o-menu__item'}>
            {label(n.labelKey)}
          </span>
        ) : n.action ? (
          <Link
            key={n.id}
            role="menuitem"
            className={depth > 0 ? 'o-menu__item o-menu__item--indent' : 'o-menu__item'}
            to={`/a/${app.id}/${n.action}`}
            onClick={close}
          >
            {label(n.labelKey)}
            {n.badge && <n.badge />}
          </Link>
        ) : (
          <div key={n.id} role="group" aria-label={label(n.labelKey)}>
            <div className="o-menu__header" aria-hidden="true">
              {label(n.labelKey)}
            </div>
            <MenuItems app={app} nodes={n.children ?? []} close={close} depth={depth + 1} />
          </div>
        ),
      )}
    </>
  );
}

function AppSections({ app }: { app: AppDef }) {
  const granted = usePermissions();
  const label = useLabel();
  return (
    <ul className="o-navbar__sections">
      {visibleMenu(app, granted, showStubs()).map((section) => (
        <li key={section.id}>
          {section.action ? (
            <Link className="o-navbar__item" to={`/a/${app.id}/${section.action}`}>
              {label(section.labelKey)}
            </Link>
          ) : (
            <Dropdown button={label(section.labelKey)} buttonClassName="o-navbar__item" menuClassName="o-menu">
              {(close) => <MenuItems app={app} nodes={section.children ?? []} close={close} depth={0} />}
            </Dropdown>
          )}
        </li>
      ))}
    </ul>
  );
}

/** Phones: the sections in one menu (the bar has no room for them). */
function PhoneMenu({ app }: { app: AppDef }) {
  const { t } = useTranslation('shell');
  const granted = usePermissions();
  const menu = visibleMenu(app, granted);
  return (
    <div className="o-navbar__burger">
      <Dropdown label={t('sections')} button={<MenuIcon />} buttonClassName="o-navbar__item o-navbar__icon" menuClassName="o-menu">
        {(close) => <MenuItems app={app} nodes={menu} close={close} depth={0} />}
      </Dropdown>
    </div>
  );
}

function UserMenu({ onSearch }: { onSearch: () => void }) {
  const { t } = useTranslation('shell');
  const s = useSession();
  const [theme, setThemeState] = useState<Theme>(() => readTheme());
  const initial = (s.displayName ?? '?').trim().charAt(0).toUpperCase() || '?';
  const toggleTheme = () => {
    const next: Theme = theme === 'dark' ? 'light' : 'dark';
    setTheme(document, next);
    setThemeState(next);
  };
  return (
    <Dropdown
      label={t('userMenu')}
      align="end"
      buttonClassName="o-navbar__item o-navbar__user"
      menuClassName="o-menu"
      button={
        <span className="o-avatar" aria-hidden="true">
          {initial}
        </span>
      }
    >
      {(close) => (
        <>
          {s.displayName && <div className="o-menu__header">{s.displayName}</div>}
          {/* 0194: own e-mail and password */}
          <Link role="menuitem" className="o-menu__item" to="/profil" onClick={close}>
            {t('profile')}
          </Link>
          {/* audit S2: find a record by its number or name (also Ctrl+K) */}
          <button
            type="button"
            role="menuitem"
            className="o-menu__item"
            onClick={() => {
              close();
              onSearch();
            }}
          >
            {t('search.menu')}
          </button>
          <button
            type="button"
            role="menuitem"
            className="o-menu__item"
            onClick={() => {
              toggleTheme();
              close();
            }}
          >
            {theme === 'dark' ? <SunIcon className="o-menu__icon" /> : <MoonIcon className="o-menu__icon" />}
            {theme === 'dark' ? t('theme.light') : t('theme.dark')}
          </button>
          <hr className="o-menu__sep" />
          <button
            type="button"
            role="menuitem"
            className="o-menu__item"
            onClick={() => {
              close();
              void s.logout();
            }}
          >
            {t('logout')}
          </button>
        </>
      )}
    </Dropdown>
  );
}

/** Deterministic parent path for the visible Back button so a deep link never traps the user. */
function useBackTarget(): string | null {
  const location = useLocation();
  const previewMatch = useMatch('/a/:app/:action/:recordId/apercu');
  const recordMatch = useMatch('/a/:app/:action/:recordId');
  const actionMatch = useMatch('/a/:app/:action');
  if (location.pathname === '/') return null;
  if (previewMatch) return `/a/${previewMatch.params.app}/${previewMatch.params.action}/${previewMatch.params.recordId}`;
  if (recordMatch) {
    const from = (location.state as { from?: unknown } | null)?.from;
    return typeof from === 'string' && from.startsWith('/') ? from : `/a/${recordMatch.params.app}/${recordMatch.params.action}`;
  }
  if (actionMatch) return '/';
  return '/';
}

export function Navbar() {
  const { t } = useTranslation('shell');
  const match = useMatch('/a/:app/*');
  const backTo = useBackTarget();
  const { apps } = useShellConfig();
  const granted = usePermissions();
  const label = useLabel();
  const app = match ? apps.find((a) => a.id === match.params.app) : undefined;
  const first = app ? firstAction(app, granted) : null;
  const [searching, setSearching] = useState(false);

  // Ctrl+K / Cmd+K or custom 'mosaid:search' event opens GlobalSearch from any screen
  useEffect(() => {
    const openKey = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && !e.altKey && !e.shiftKey && e.key.toLowerCase() === 'k') {
        e.preventDefault();
        if (document.querySelector('[role="dialog"]')) return;
        setSearching(true);
      }
    };
    const openEvt = () => {
      if (document.querySelector('[role="dialog"]')) return;
      setSearching(true);
    };
    window.addEventListener('keydown', openKey);
    window.addEventListener('mosaid:search', openEvt);
    return () => {
      window.removeEventListener('keydown', openKey);
      window.removeEventListener('mosaid:search', openEvt);
    };
  }, []);

  return (
    <header className="o-navbar">
      <nav className="o-navbar__nav" aria-label={t('apps')}>
        {/* Visible Back button on every non-home screen (desktop + phone) */}
        {backTo && (
          <Link className="o-navbar__item o-navbar__back" to={backTo} aria-label={t('back')}>
            <BackArrowIcon className="o-navbar__back-icon" />
            <span className="o-navbar__back-label">{t('back')}</span>
          </Link>
        )}
        {/* Always-reachable Home (app grid) button; Mosaid wordmark on / */}
        <Link className="o-navbar__item o-navbar__home" to="/" aria-label={t('home')} data-hue={app?.hue} data-in-app={backTo ? 'true' : undefined}>
          {backTo ? (
            <>
              <HomeGridIcon className="o-navbar__grid-icon" />
              <span className="o-navbar__home-label">{t('homeShort')}</span>
            </>
          ) : (
            <>
              <MosaidMark className="o-navbar__mark" />
              <span className="o-navbar__wordmark mo-wordmark">{t('brand')}</span>
            </>
          )}
        </Link>
        {app && first && (
          <>
            <span className="o-navbar__sep" aria-hidden="true" />
            <Link className="o-navbar__item o-navbar__brand" to={`/a/${app.id}/${first}`} data-hue={app.hue}>
              <AppIcon app={app} className="o-navbar__app-icon" />
              <span className="o-navbar__brand-text">{label(app.nameKey)}</span>
            </Link>
          </>
        )}
        {app && <AppSections app={app} />}
        {app && <PhoneMenu app={app} />}
      </nav>
      <div className="o-navbar__systray">
        <button type="button" className="o-navbar__item o-navbar__icon" aria-label={t('search.title')} onClick={() => setSearching(true)}>
          <SearchShellIcon />
        </button>
        {showStubs() && (
          <button type="button" className="o-navbar__item o-navbar__icon" aria-disabled="true" aria-label={t('systray.messages')}>
            <ChatIcon />
          </button>
        )}
        {/* W9: the Checker's waiting checks (text.check only) */}
        <CheckerBadge />
        {/* live since W12: the person's own planned activities */}
        <ActivityMenu />
        {/* 0156: lock-outs and owner recoveries, for the owner and the admins */}
        <NoticeMenu />
        <UserMenu onSearch={() => setSearching(true)} />
      </div>
      {searching && (
        <Suspense fallback={null}>
          <GlobalSearch onClose={() => setSearching(false)} />
        </Suspense>
      )}
    </header>
  );
}
