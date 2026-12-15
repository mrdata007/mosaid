// Top bar: home toggle, app name, the app's section menus (only granted entries), user menu.
import { lazy, Suspense, useEffect, useLayoutEffect, useRef, useState, type Ref } from 'react';
import { Link, useMatch } from 'react-router';
import { useTranslation } from 'react-i18next';
import { firstAction, visibleMenu, type AppDef, type MenuNode } from '../apps/registry';
import { useSession } from '../auth/session';
import { Dropdown } from '../views/Dropdown';
import { AppGlyph, ChatIcon, ChevronIcon, ClockIcon, LockIcon, MenuIcon, MosaidMark } from '../views/icons-shell';
import { BarChartIcon, BuildingIcon, CalendarViewIcon, GearIcon, InOutIcon, InvoiceIcon, ListViewIcon, PersonIcon, PhoneIcon, PlusBoxIcon, SmileIcon, StackIcon, TruckIcon } from '../views/icons';
import { useHiddenActions } from '../apps/comptabilite/finance/agent-menu';
import { CheckerBadge } from '../apps/verification/CheckerBadge';
import { INSTALL_PATH } from '../pwa/install';
import { currentTheme, selectTheme } from '../styles/appearance';
import { useMediaQuery } from '../styles/useMediaQuery';
import sun from '../assets/theme/sun.svg';
import moon from '../assets/theme/moon.svg';
import { ActivityMenu, useActivitySummary } from './ActivityMenu';
import { NoticeMenu } from './NoticeMenu';
import { showStubs } from '../views/replica';
import { useLabel, usePermissions, useShellConfig } from './context';
import { AppIcon } from './AppIcon';
import { CustomerNav } from './CustomerNav';
import { activeSection, fitSections } from './section-fit';
import { LanguageMenuItem } from '../i18n/LanguageSwitch';

// the search dialog (list ops, links) loads on the first click of the magnifier
const GlobalSearch = lazy(() => import('./GlobalSearch'));
// phone (< 480 px) Activités dialog loads only when opened from the Profile menu
const ActivityDialog = lazy(() => import('./ActivityDialog'));

const actionIcons: Partial<Record<string, typeof InvoiceIcon>> = {
  devis: InvoiceIcon, commandes: InvoiceIcon, factures: InvoiceIcon, paiements: InvoiceIcon,
  clients: PersonIcon, fournisseurs: PersonIcon, utilisateurs: PersonIcon,
  produits: StackIcon, stock: StackIcon, receptions: TruckIcon, livraisons: TruckIcon,
  analyse: BarChartIcon, 'tableau-de-bord': BarChartIcon, echeances: CalendarViewIcon,
  configuration: GearIcon, general: GearIcon,
  // Paramètres: one icon per entry (design review 2026-11-30: they all showed the app gear)
  roles: LockIcon, appareils: PhoneIcon, inscriptions: PlusBoxIcon, societes: BuildingIcon,
  'mes-connexions-ia': SmileIcon, 'connexions-ia': InOutIcon, 'journal-ia': ListViewIcon,
};

function MenuItems({ app, nodes, close, depth, icons = false }: { app: AppDef; nodes: MenuNode[]; close: () => void; depth: number; icons?: boolean }) {
  const label = useLabel();
  return (
    <>
      {nodes.map((n) => {
        const Icon = n.action ? actionIcons[n.action] : undefined;
        return n.drop && !n.children ? (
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
            {icons && (Icon ? <Icon className="o-menu__action-icon" /> : <AppGlyph icon={app.icon} className="o-menu__action-icon" />)}
            {label(n.labelKey)}
            {n.badge && <n.badge />}
          </Link>
        ) : (
          <div key={n.id} role="group" aria-label={label(n.labelKey)}>
            <div className="o-menu__header" aria-hidden="true">
              {label(n.labelKey)}
            </div>
            <MenuItems app={app} nodes={n.children ?? []} close={close} depth={depth + 1} icons={icons} />
          </div>
        );
      })}
    </>
  );
}

/** The row's fit from the drawn entries (null: nothing to do; 'measure': draw them all once to measure). */
function rowFit(ul: HTMLUListElement | null, more: HTMLLIElement | null, widths: { current: { signature: string; values: number[]; fonts?: boolean } | null }, signature: string, active: number): number[] | 'measure' | null {
  if (!ul || ul.clientWidth === 0) return null; // under 64rem the row is the burger menu
  if (widths.current?.signature !== signature) {
    const items = [...ul.querySelectorAll<HTMLElement>(':scope > li[data-section]')];
    if (items.some((li) => li.hidden)) return 'measure';
    widths.current = { signature, values: items.map((li) => li.getBoundingClientRect().width), fonts: document.fonts?.status === 'loaded' };
  } else {
    // an entry in the row can grow after the first measure (a badge arriving): take the drawn ones afresh
    const values = widths.current.values;
    ul.querySelectorAll<HTMLElement>(':scope > li[data-section]').forEach((li, i) => {
      if (!li.hidden) values[i] = li.getBoundingClientRect().width;
    });
  }
  const gap = parseFloat(getComputedStyle(ul).columnGap) || 0;
  return fitSections(widths.current.values, ul.clientWidth, more?.getBoundingClientRect().width ?? 0, gap, active);
}

function AppSections({ app }: { app: AppDef }) {
  const { t, i18n } = useTranslation('shell');
  const granted = usePermissions();
  const hidden = useHiddenActions(app.id);
  const label = useLabel();
  const sections = visibleMenu(app, granted, showStubs(), hidden);
  const current = useMatch('/a/:app/:action/*')?.params.action;
  const active = activeSection(sections, current);
  const list = useRef<HTMLUListElement>(null);
  const more = useRef<HTMLLIElement>(null);
  // the widths of the entries as drawn in one row, measured once per app / language / set of entries
  const signature = `${app.id}|${i18n.language}|${sections.map((section) => section.id).join(',')}`;
  const widths = useRef<{ signature: string; values: number[]; fonts?: boolean } | null>(null);
  const [kept, setKept] = useState<number[] | null>(null);
  useLayoutEffect(() => {
    const run = () => {
      const next = rowFit(list.current, more.current, widths, signature, active);
      if (next === 'measure') setKept(null);
      else if (next) setKept((prev) => (prev && prev.length === next.length && prev.every((v, i) => v === next[i]) ? prev : next));
    };
    run();
    // widths taken before the web font arrived are too narrow: measure again once it is there
    let live = true;
    void document.fonts?.ready.then(() => {
      if (!live || widths.current?.signature !== signature || widths.current.fonts) return;
      widths.current = null;
      run();
    });
    const row = list.current?.parentElement;
    const ro = row && typeof ResizeObserver !== 'undefined' ? new ResizeObserver(run) : null;
    if (row) ro?.observe(row);
    // and each entry: a badge that arrives late widens its entry
    list.current?.querySelectorAll(':scope > li[data-section]').forEach((li) => ro?.observe(li));
    return () => {
      live = false;
      ro?.disconnect();
    };
  }, [signature, active, kept]);
  const shown = kept ?? sections.map((_, i) => i);
  const overflow = sections.filter((_, i) => !shown.includes(i));
  return (
    <ul className="o-navbar__sections" ref={list}>
      {sections.map((section, i) => (
        <li key={section.id} data-section="" hidden={!shown.includes(i)}>
          {section.action ? (
            <Link className="o-navbar__item" to={`/a/${app.id}/${section.action}`} aria-current={i === active ? 'page' : undefined}>
              {label(section.labelKey)}
              {section.badge && <section.badge />}
            </Link>
          ) : (
            <Dropdown button={label(section.labelKey)} buttonClassName="o-navbar__item" menuClassName="o-menu">
              {(close) => <MenuItems app={app} nodes={section.children ?? []} close={close} depth={0} />}
            </Dropdown>
          )}
        </li>
      ))}
      {/* « Plus »: always drawn so its width is known, out of the row and of the tab order while nothing overflows */}
      <li ref={more} className="o-navbar__more" data-idle={overflow.length ? undefined : ''} aria-hidden={overflow.length ? undefined : true}>
        <Dropdown label={t('sectionsMoreNamed')} button={t('sectionsMore')} buttonClassName="o-navbar__item" menuClassName="o-menu" align="end">
          {(close) => <MenuItems app={app} nodes={overflow} close={close} depth={0} />}
        </Dropdown>
      </li>
    </ul>
  );
}

/** Phones: the sections in one menu (the bar has no room for them). */
function PhoneMenu({ app }: { app: AppDef }) {
  const { t } = useTranslation('shell');
  const granted = usePermissions();
  const hidden = useHiddenActions(app.id);
  const menu = visibleMenu(app, granted, false, hidden);
  return (
    <div className="o-navbar__burger">
      <Dropdown label={t('sectionsNamed')} button={<><MenuIcon />{t('sectionMenuShort')}</>} buttonClassName="o-navbar__item o-navbar__icon" menuClassName="o-menu">
        {(close) => <MenuItems app={app} nodes={menu} close={close} depth={0} icons />}
      </Dropdown>
    </div>
  );
}

/** Phone (< 480 px): Theme toggle moved out of the cramped top bar into the Profile menu (UX-09). */
function PhoneThemeMenuItem({ onDone }: { onDone: () => void }) {
  const { t } = useTranslation('shell');
  const [active, setActive] = useState(currentTheme);
  useEffect(() => {
    const observer = new MutationObserver(() => setActive(currentTheme()));
    observer.observe(document.documentElement, { attributes: true, attributeFilter: ['data-theme'] });
    return () => observer.disconnect();
  }, []);
  const next = active === 'dark' ? 'light' : 'dark';
  return (
    <button
      type="button"
      role="menuitem"
      className="o-menu__item"
      onClick={() => {
        selectTheme(next);
        setActive(next);
        onDone();
      }}
    >
      <img src={next === 'light' ? sun : moon} alt={''} className="o-menu__icon o-menu__theme-icon" />
      <span>{t(next)}</span>
    </button>
  );
}

/** Phone (< 480 px): Activités / History moved out of the cramped top bar into the Profile menu (UX-09). */
function PhoneActivitiesMenuItem({ onOpen }: { onOpen: () => void }) {
  const { t } = useTranslation('shell');
  const { due } = useActivitySummary();
  return (
    <button type="button" role="menuitem" className="o-menu__item" onClick={onOpen}>
      <ClockIcon className="o-menu__icon" />
      <span>{t('systray.activities')}</span>
      {due > 0 && <span className="o-menu__badge">{due}</span>}
    </button>
  );
}

function UserMenu({
  onSearch,
  extended = false,
  phone = false,
  onActivities,
}: {
  onSearch: () => void;
  extended?: boolean;
  phone?: boolean;
  onActivities?: () => void;
}) {
  const { t } = useTranslation('shell');
  const s = useSession();
  const initial = (s.displayName ?? '?').trim().charAt(0).toUpperCase() || '?';
  return (
    <Dropdown
      label={extended && s.displayName ? t('userMenuNamed', { name: s.displayName }) : t('userMenu')}
      align="end"
      buttonClassName="o-navbar__item o-navbar__user"
      menuClassName="o-menu"
      button={
        <>{/* the initial is drawn by CSS (data-initial), not text: the visible text of the button is the name only (label in name, MOS-UI-008) */}<span className="o-avatar" aria-hidden="true" data-initial={initial}>
        </span>{extended && <><span className="design-user-name">{s.displayName ?? t('profile')}</span><ChevronIcon /></>}</>
      }
    >
      {(close) => (
        <>
          {s.displayName && <div className="o-menu__header">{s.displayName}</div>}
          {/* 0194: own e-mail and password */}
          <Link role="menuitem" className="o-menu__item" to="/profil" onClick={close}>
            {t('profile')}
          </Link>
          <Link role="menuitem" className="o-menu__item" to={INSTALL_PATH} onClick={close}>
            {t('installApp')}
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
          {phone && (
            <>
              <hr className="o-menu__sep" />
              <PhoneActivitiesMenuItem
                onOpen={() => {
                  close();
                  onActivities?.();
                }}
              />
              <PhoneThemeMenuItem onDone={close} />
              <hr className="o-menu__sep" />
            </>
          )}
          <LanguageMenuItem onDone={close} />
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

export function Navbar({ assistantSlot }: { assistantSlot?: Ref<HTMLSpanElement> }) {
  const { t } = useTranslation('shell');
  const match = useMatch('/a/:app/*');
  const { apps } = useShellConfig();
  const granted = usePermissions();
  const label = useLabel();
  const app = match ? apps.find((a) => a.id === match.params.app) : undefined;
  const first = app ? firstAction(app, granted) : null;
  const phone = useMediaQuery('(width < 30em)');
  const [searching, setSearching] = useState(false);
  const [activitiesOpen, setActivitiesOpen] = useState(false);
  // Ctrl+K / Cmd+K opens the search from any screen
  useEffect(() => {
    const open = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && !e.altKey && !e.shiftKey && e.key.toLowerCase() === 'k') {
        e.preventDefault();
        // another dialog is open (a PIN, a confirmation): never stack the search on top of it
        if (document.querySelector('[role="dialog"]')) return;
        setSearching(true);
      }
    };
    window.addEventListener('keydown', open);
    return () => window.removeEventListener('keydown', open);
  }, []);

  if (!showStubs()) return <>
    <CustomerNav search={() => setSearching(true)}
      sections={app && app.id !== 'accueil' && <><AppSections app={app} /><PhoneMenu app={app} /></>}
      utilities={
        <>
          <span ref={assistantSlot} className="o-assistant-slot" />
          {!phone && <ActivityMenu />}
          <NoticeMenu />
          <UserMenu
            extended
            phone={phone}
            onSearch={() => setSearching(true)}
            onActivities={() => setActivitiesOpen(true)}
          />
        </>
      } />
    {phone && activitiesOpen && <Suspense fallback={null}><ActivityDialog onClose={() => setActivitiesOpen(false)} /></Suspense>}
    {searching && <Suspense fallback={null}><GlobalSearch onClose={() => setSearching(false)} /></Suspense>}
  </>;
  return (
    <header className="o-navbar">
      <nav className="o-navbar__nav" aria-label={t('apps')}>
        {/* G-02: the open app's icon (ours, 26 x 26, in its hue); on the home grid the Mosaid mark */}
        <Link className="o-navbar__item o-navbar__home" to="/" aria-label={t('home')} data-hue={app?.hue}>
          {app ? <AppIcon app={app} className="o-navbar__app-icon" /> : <MosaidMark className="o-navbar__mark" />}
        </Link>
        {app && first && (
          <Link className="o-navbar__item o-navbar__brand" to={`/a/${app.id}/${first}`}>
            {label(app.nameKey)}
          </Link>
        )}
        {app && <AppSections app={app} />}
        {app && <PhoneMenu app={app} />}
      </nav>
      <div className="o-navbar__systray">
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
