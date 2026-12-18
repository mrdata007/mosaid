// G12 (UI review 2026-11-30): a wrong address under /a/… says so instead of a silent trip home. "Page introuvable",
// the way home, and the app the address seemed to belong to (its first screen this person may open), if any.
import { Link, useLocation } from 'react-router';
import { useTranslation } from 'react-i18next';
import { firstAction, grantsApp, type AppDef } from '../apps/registry';
import { ArrowRightIcon } from '../views/icons-nav';
import { useLabel, usePermissions, useShellConfig } from './context';
import './not-found.css';

/** The app named by the first segment after /a/, when it exists (null for /a, /a/nope/…). */
export function appOfPath(apps: readonly AppDef[], pathname: string): AppDef | null {
  const m = /^\/a\/([^/]+)/.exec(pathname);
  if (!m) return null;
  let id: string;
  try {
    id = decodeURIComponent(m[1]!);
  } catch {
    return null;
  }
  return apps.find((a) => a.id === id) ?? null;
}

export function NotFound() {
  const { t } = useTranslation('shell');
  const label = useLabel();
  const { apps } = useShellConfig();
  const granted = usePermissions();
  const { pathname } = useLocation();
  const app = appOfPath(apps, pathname);
  const action = app && grantsApp(granted, app) ? firstAction(app, granted) : null;
  return (
    <div className="o-content mo-recovery" data-not-found="">
      <section className="mo-recovery__card" aria-labelledby="missing-title">
        <svg className="mo-recovery__icon mo-mirror" viewBox="0 0 64 64" aria-hidden="true"
          fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round">
          <path fill="var(--design-selected)" d="M13 7h22l12 12v32a5 5 0 0 1-5 5H13a5 5 0 0 1-5-5V12a5 5 0 0 1 5-5Z" />
          <path d="M35 7v9a3 3 0 0 0 3 3h9M17 24h13M17 32h8" />
          <circle cx="42" cy="40" r="12" fill="var(--design-sheet)" />
          <path d="M51 49l9 9" strokeWidth="5" />
        </svg>
        <h1 id="missing-title">{t('notFound.title')}</h1>
        <p>{t('notFound.help')}</p>
        <div className="o-not-found__links">
          {app && action && (
            <Link className="o-btn o-btn--primary" to={`/a/${app.id}/${action}`}>
              {t('notFound.openApp', { name: label(app.nameKey) })}
              <ArrowRightIcon />
            </Link>
          )}
          <Link className={app && action ? 'o-btn o-btn--link' : 'o-btn o-btn--primary'} to="/">
            {t('backHome')}
          </Link>
        </div>
      </section>
    </div>
  );
}
