// Top bar: home toggle, app name, the app's section menus (only granted entries), user menu.
import { withArabic } from '../i18n';
import { lazy, Suspense, useEffect, useLayoutEffect, useRef, useState, type Ref } from 'react';
import { Link, useMatch } from 'react-router';
import { useTranslation } from 'react-i18next';
import { firstAction, visibleMenu, type AppDef, type MenuNode } from '../apps/registry';
import { useSession } from '../auth/session';
import { Dropdown } from '../views/Dropdown';
import { AppGlyph, ChatIcon, ChevronIcon, ClockIcon, LockIcon, MenuIcon, MosaidMark } from '../views/icons-shell';
import { BarChartIcon, BuildingIcon, CalendarViewIcon, GearIcon, InOutIcon, InvoiceIcon, ListViewIcon, PersonIcon, PhoneIcon, PlusBoxIcon, SmileIcon, StackIcon, TruckIcon } from '../views/icons-nav';
import { useHiddenActions } from '../apps/comptabilite/finance/agent-menu';
import { CheckerBadge } from '../apps/verification/CheckerBadge';
import { MessagesBadge } from '../apps/messages/MessagesBadge';
import { INSTALL_PATH } from '../pwa/install';
import { currentTheme, selectTheme } from '../styles/appearance';
import { useMediaQuery } from '../styles/useMediaQuery';
import sun from '../assets/theme/sun.svg';
import moon from '../assets/theme/moon.svg';
import { ActivityMenu, useActivitySummary } from './ActivityMenu';
import { showStubs } from '../views/replica';
import { useLabel, usePermissions, useShellConfig } from './context';
import { AppIcon } from './AppIcon';
import { FinanceName } from './FinanceName';
import { CustomerNav } from './CustomerNav';
import { activeSection } from './active-section';
import { LanguageMenuItem } from '../i18n/LanguageSwitch';

// the search dialog (list ops, links) loads on the first click of the magnifier
const GlobalSearch = lazy(() => withArabic(import('./GlobalSearch')));
// Notices already render only after their own read. Keep the menu out of the initial launcher bundle.
const NoticeMenu = lazy(() => import('./NoticeMenu').then(m => ({ default: m.NoticeMenu })));
// phone (< 480 px) Activités dialog loads only when opened from the Profile menu
const ActivityDialog = lazy(() => withArabic(import('./ActivityDialog')));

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
  const current = useMatch('/a/:app/:action/*')?.params.action;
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
            aria-current={current === n.action ? "page" : undefined}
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

// the row's measuring (row-fit.ts) is its own small chunk; once loaded it runs in the layout effect, before paint
let rowFitModule: typeof import('./row-fit') | null = null;

/** Condense the long public procurement menu after filtering permissions.
 * Alerts and the tender board stay one click away. The phone menu already stacks. */
function procurementSections(menu: MenuNode[]): MenuNode[] {
  const sections: MenuNode[] = [];
  const groups = [
    { id: 'contrats', keys: ['contrats', 'cautions', 'decomptes', 'paiements'] },
    { id: 'echeances', keys: ['echeances', 'pieces'] },
  ];
  for (const node of menu) {
    const group = groups.find(g => g.keys.includes(node.id));
    if (!group) {
      sections.push(node);
      continue;
    }
    const children = menu.filter(n => group.keys.includes(n.id));
    if (node !== children[0]) continue;
    sections.push(children.length > 1 ? { id: group.id, labelKey: node.labelKey, children } : node);
  }
  return sections;
}

function AppSections({ app }: { app: AppDef }) {
  const { t, i18n } = useTranslation('shell');
  const granted = usePermissions();
  const hidden = useHiddenActions(app.id);
  const label = useLabel();
  const menu = visibleMenu(app, granted, showStubs(), hidden);
  // screen audit (#688): Marchés publics groups its contract and deadline entries; the rest of a long row goes to « Plus »
  const sections = !showStubs() && app.id === 'marches' && menu.length > 7 ? procurementSections(menu) : menu;
  const current = useMatch('/a/:app/:action/*')?.params.action;
  const active = activeSection(sections, current);
  const list = useRef<HTMLUListElement>(null);
  const more = useRef<HTMLLIElement>(null);
  // the widths of the entries as drawn in one row, measured once per app / language / set of entries
  const signature = `${app.id}|${i18n.language}|${sections.map((section) => section.id).join(',')}`;
  const widths = useRef<{ signature: string; values: number[]; fonts?: boolean } | null>(null);
  const [kept, setKept] = useState<number[] | null>(null);
  useLayoutEffect(() => {
    let live = true;
    let stop: (() => void) | undefined;
    const start = (m: typeof import('./row-fit')) => {
      if (!live) return;
      stop = m.watchRow(list.current, more.current, widths, signature, active, (next) =>
        setKept((prev) => (next && prev && prev.length === next.length && prev.every((v, i) => v === next[i]) ? prev : next)));
    };
    if (rowFitModule) start(rowFitModule);
    else void import('./row-fit').then((m) => {
      rowFitModule = m;
      start(m);
    });
    return () => {
      live = false;
      stop?.();
    };
  }, [signature, active, kept]);
  const shown = kept ?? sections.map((_, i) => i);
  const overflow = sections.filter((_, i) => !shown.includes(i));
  return (
    // until the row is measured (row-fit.ts may still be on its way) it shows only what fits: no spill past its end
    <ul className="o-navbar__sections" ref={list} data-app={app.id} data-fitting={kept ? undefined : ''}>
      {sections.map((section, i) => (
        <li key={section.id} data-section="" data-current={i === active || undefined} hidden={!shown.includes(i)}>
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
        {(close) => <>
          {app.id === 'finance' && menu.length > 0 && <div className="o-menu__header"><FinanceName /></div>}
          <MenuItems app={app} nodes={menu} close={close} depth={0} icons />
        </>}
      </Dropdown>
    </div>
  );
}

/** Light / dark: in the Profile menu at every width, so the top bar keeps only what is used all day. */
function ThemeMenuItem({ onDone }: { onDone: () => void }) {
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
        </span>{extended && <><span className="design-user-name" title={s.displayName ?? undefined}>{s.displayName ?? t('profile')}</span><ChevronIcon /></>}</>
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
              <ThemeMenuItem onDone={close} />
              <hr className="o-menu__sep" />
            </>
          )}
          {extended && !phone && <ThemeMenuItem onDone={close} />}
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
          <MessagesBadge />
          {!phone && <ActivityMenu />}
          <Suspense fallback={null}><NoticeMenu /></Suspense>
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
        <Suspense fallback={null}><NoticeMenu /></Suspense>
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
