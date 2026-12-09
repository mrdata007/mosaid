// The admin shell (plan D4): the app's Odoo navbar with the Mosaid mark, the six menus, the user menu
// (name, role, logout), and one page frame (breadcrumb + content). Reuses the app's CSS and parts only:
// no customer session, router or API code is imported here.
import type { ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { Link, NavLink } from 'react-router';
import { ControlPanel } from '../views/ControlPanel';
import { Dropdown } from '../views/Dropdown';
import { ChevronIcon, MenuIcon, MosaidMark } from '../views/icons-shell';
import { Empty } from '../views/states/states';
import { useAdminSession } from './session';
import { CommandPalette, PALETTE_EVENT } from './tenants';

export const ADMIN_MENU = [
  { path: '/apercu', key: 'menu.overview' },
  { path: '/abonnements', key: 'menu.tenants' },
  { path: '/renouvellements', key: 'menu.renewals' },
  { path: '/entreprises', key: 'menu.companies' },
  { path: '/demandes', key: 'menu.demo' },
  { path: '/ia', key: 'menu.ai' },
  { path: '/sante', key: 'menu.health' },
  { path: '/journal', key: 'menu.audit' },
  { path: '/diagnostics/activite', key: 'menu.radar' },
  { path: '/diagnostics/journal', key: 'menu.trail' },
  { path: '/diagnostics/infrastructure', key: 'menu.infra' },
  { path: '/modules', key: 'menu.modules' },
  { path: '/equipe', key: 'menu.staff' },
  { path: '/paiement', key: 'menu.payment', adminOnly: true },
] as const;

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
  const menu = ADMIN_MENU.filter((m) => !('adminOnly' in m) || s.isAdmin);
  return (
    <div id="admin" className="o-webclient" data-role={s.session?.role}>
      <header className="o-navbar">
        <nav className="o-navbar__nav" aria-label={t('menu.label')}>
          <NavLink className="o-navbar__item o-navbar__home" to="/apercu" aria-label={t('brand')}>
            <MosaidMark className="o-navbar__mark" />
          </NavLink>
          <span className="o-navbar__item o-navbar__brand">{t('brand')}</span>
          <ul className="o-navbar__sections mo-adm-sections">
            {menu.map((m) => (
              <li key={m.path}>
                <NavLink className="o-navbar__item" to={m.path}>
                  {t(m.key)}
                </NavLink>
              </li>
            ))}
          </ul>
          <div className="o-navbar__burger">
            <Dropdown label={t('menu.label')} button={<MenuIcon />} buttonClassName="o-navbar__item o-navbar__icon" menuClassName="o-menu">
              {(close) =>
                menu.map((m) => (
                  <NavLink key={m.path} role="menuitem" className="o-menu__item" to={m.path} onClick={() => close()}>
                    {t(m.key)}
                  </NavLink>
                ))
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
  parent,
  middle,
  end,
  children,
}: {
  title: string;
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
              {title}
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
