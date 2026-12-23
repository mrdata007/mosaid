// The admin shell (plan D4): the app's Odoo navbar with the Mosaid mark, the six menus, the user menu
// (name, role, logout), and one page frame (breadcrumb + content). Reuses the app's CSS and parts only:
// no customer session, router or API code is imported here.
import type { ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { Link, NavLink, useLocation } from 'react-router';
import { ControlPanel } from '../views/ControlPanel';
import { Dropdown } from '../views/Dropdown';
import { ChevronIcon, MenuIcon, MosaidMark } from '../views/icons-shell';
import { Empty } from '../views/states/states';
import { useAdminSession } from './session';
import { CommandPalette, PALETTE_EVENT } from './tenants';
import { useT } from './whatsapp/i18n';
import { useUnread } from './whatsapp/live';
import './whatsapp/whatsapp.css';

type MenuKey = 'menu.whatsapp' | 'menu.overview' | 'menu.tenants' | 'menu.renewals' | 'menu.companies' | 'menu.radar' | 'menu.trail' | 'menu.infra' | 'menu.modules' | 'menu.demo' | 'menu.ai' | 'menu.staff' | 'menu.payment' | 'menu.health' | 'menu.audit';
/** writeOnly: hidden for role lecture (the server refuses it too). */
type MenuLeaf = { path: string; key: MenuKey; adminOnly?: boolean; writeOnly?: boolean };
type MenuGroup = { group: string; key: 'menu.diagnostics' | 'menu.more'; items: readonly MenuLeaf[] };
type MenuEntry = MenuLeaf | MenuGroup;

/** The header menu: seven entries at most; the rarer screens sit in two groups (« Diagnostics », « Plus »). */
export const ADMIN_NAV: readonly MenuEntry[] = [
  { path: '/apercu', key: 'menu.overview' },
  { path: '/abonnements', key: 'menu.tenants' },
  { path: '/renouvellements', key: 'menu.renewals' },
  { path: '/entreprises', key: 'menu.companies' },
  { path: '/whatsapp', key: 'menu.whatsapp', writeOnly: true },
  {
    group: 'diagnostics',
    key: 'menu.diagnostics',
    items: [
      { path: '/diagnostics/activite', key: 'menu.radar' },
      { path: '/diagnostics/journal', key: 'menu.trail' },
      { path: '/diagnostics/infrastructure', key: 'menu.infra' },
    ],
  },
  {
    group: 'more',
    key: 'menu.more',
    items: [
      { path: '/modules', key: 'menu.modules' },
      { path: '/demandes', key: 'menu.demo' },
      { path: '/ia', key: 'menu.ai' },
      { path: '/equipe', key: 'menu.staff' },
      { path: '/paiement', key: 'menu.payment', adminOnly: true },
      { path: '/sante', key: 'menu.health' },
      { path: '/journal', key: 'menu.audit' },
    ],
  },
];

/** Every screen, flat (tests, the phone menu). */
export const ADMIN_MENU: readonly MenuLeaf[] = ADMIN_NAV.flatMap((e) => ('group' in e ? e.items : [e]));

const isGroup = (e: MenuEntry): e is MenuGroup => 'group' in e;

/** A group of screens behind one button: the button lights up when one of its screens is open. */
function NavGroup({ entry, items }: { entry: MenuGroup; items: readonly MenuLeaf[] }) {
  const { t } = useTranslation('admin');
  const { pathname } = useLocation();
  const current = items.some((i) => pathname === i.path || pathname.startsWith(`${i.path}/`));
  return (
    <Dropdown
      label={t(entry.key)}
      button={
        <>
          {t(entry.key)}
          <ChevronIcon className="mo-adm-caret" />
        </>
      }
      buttonClassName={`o-navbar__item${current ? ' mo-adm-current' : ''}`}
      menuClassName="o-menu"
    >
      {(close) =>
        items.map((m) => (
          <NavLink key={m.path} role="menuitem" className="o-menu__item" to={m.path} onClick={() => close()}>
            {t(m.key)}
          </NavLink>
        ))
      }
    </Dropdown>
  );
}

/** How many WhatsApp conversations wait: the number for the eye (the link or button says it in words). */
function UnreadBadge({ n }: { n: number }) {
  if (n === 0) return null;
  return (
    <span className="mo-wa-badge" aria-hidden="true">
      {n > 99 ? '99+' : n}
    </span>
  );
}

function UserMenu() {
  const { t } = useTranslation('admin');
  const s = useAdminSession();
  const name = s.session?.displayName ?? '';
  const initial = name.trim().charAt(0).toUpperCase() || '?';
  return (
    <Dropdown
      label={name}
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
          <div className="o-menu__header">{name}</div>
          {s.session && <div className="o-menu__header mo-adm-muted">{t(`role.${s.session.role}`)}</div>}
          <button
            type="button"
            role="menuitem"
            className="o-menu__item"
            onClick={() => {
              close();
              void s.logout();
            }}
          >
            {t('user.logout')}
          </button>
        </>
      )}
    </Dropdown>
  );
}

export function AdminShell({ children }: { children: ReactNode }) {
  const { t } = useTranslation('admin');
  const s = useAdminSession();
  const tw = useT();
  const unread = useUnread(s.canWrite);
  const spoken = (m: MenuLeaf) => (m.path === '/whatsapp' && unread > 0 ? tw('badge', { n: unread }) : undefined);
  const allowed = (m: MenuLeaf) => (!m.adminOnly || s.isAdmin) && (!m.writeOnly || s.canWrite);
  const nav = ADMIN_NAV.map((e) => (isGroup(e) ? { ...e, items: e.items.filter(allowed) } : e)).filter((e) => (isGroup(e) ? e.items.length > 0 : allowed(e)));
  return (
    <div id="admin" className="o-webclient" data-role={s.session?.role}>
      <header className="o-navbar">
        <nav className="o-navbar__nav" aria-label={t('menu.label')}>
          <NavLink className="o-navbar__item o-navbar__home" to="/apercu" aria-label={t('brand')}>
            <MosaidMark className="o-navbar__mark" />
          </NavLink>
          <span className="o-navbar__item o-navbar__brand">{t('brand')}</span>
          <ul className="o-navbar__sections mo-adm-sections">
            {nav.map((e) => (
              <li key={isGroup(e) ? e.group : e.path}>
                {isGroup(e) ? (
                  <NavGroup entry={e} items={e.items} />
                ) : (
                  <NavLink className="o-navbar__item" to={e.path} aria-label={spoken(e)}>
                    {t(e.key)}
                    {e.path === '/whatsapp' && <UnreadBadge n={unread} />}
                  </NavLink>
                )}
              </li>
            ))}
          </ul>
          <div className="o-navbar__burger">
            <Dropdown
              label={unread > 0 ? tw('menuBadge', { n: unread }) : t('menu.label')}
              button={
                <span className="mo-wa-burger">
                  <MenuIcon />
                  <UnreadBadge n={unread} />
                </span>
              }
              buttonClassName="o-navbar__item o-navbar__icon"
              menuClassName="o-menu"
            >
              {(close) =>
                nav.map((e) =>
                  isGroup(e) ? (
                    <div key={e.group} role="group" aria-label={t(e.key)}>
                      <div className="o-menu__header mo-adm-muted" role="presentation">
                        {t(e.key)}
                      </div>
                      {e.items.map((m) => (
                        <NavLink key={m.path} role="menuitem" className="o-menu__item" to={m.path} onClick={() => close()}>
                          {t(m.key)}
                        </NavLink>
                      ))}
                    </div>
                  ) : (
                    <NavLink key={e.path} role="menuitem" className="o-menu__item" to={e.path} aria-label={spoken(e)} onClick={() => close()}>
                      {t(e.key)}
                      {e.path === '/whatsapp' && <UnreadBadge n={unread} />}
                    </NavLink>
                  ),
                )
              }
            </Dropdown>
          </div>
        </nav>
        <div className="o-navbar__systray">
          <button type="button" className="o-navbar__item" onClick={() => window.dispatchEvent(new Event(PALETTE_EVENT))}>
            {t('menu.search')}
          </button>
          {!s.canWrite && <span className="o-navbar__item mo-adm-readonly">{t('user.readOnly')}</span>}
          <UserMenu />
        </div>
      </header>
      <CommandPalette />
      <main className="o-action-manager">{children}</main>
    </div>
  );
}

/** One screen: breadcrumb (the menu's name, or parent / record) + optional middle / end parts + content. */
export function AdminPage({
  title,
  plainTitle,
  parent,
  middle,
  end,
  children,
}: {
  title: string;
  /** The page already shows its own <h1> in the sheet (record pages): the breadcrumb is then plain text. */
  plainTitle?: boolean;
  parent?: { label: string; to: string };
  middle?: ReactNode;
  end?: ReactNode;
  children: ReactNode;
}) {
  return (
    <>
      <ControlPanel
        start={
          <ol className="o-breadcrumbs">
            {parent && (
              <li className="o-breadcrumbs__item">
                <Link to={parent.to}>{parent.label}</Link>
              </li>
            )}
            <li className="o-breadcrumbs__item" aria-current="page">
              {parent && <ChevronIcon className="o-breadcrumbs__sep" />}
              {plainTitle ? title : <h1 className="o-breadcrumbs__title">{title}</h1>}
            </li>
          </ol>
        }
        middle={middle}
        end={end}
      />
      <div className="o-content">{children}</div>
    </>
  );
}

/** A screen built by a later slice (A4-A6): the menu works, the page says so. */
export function PlaceholderPage({ title }: { title: string }) {
  const { t } = useTranslation('admin');
  return (
    <AdminPage title={title}>
      <Empty title={t('placeholder.title')} help={t('placeholder.help')} />
    </AdminPage>
  );
}
