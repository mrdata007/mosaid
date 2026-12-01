// G12 (UI review 2026-11-30): a wrong address under /a/… says so instead of a silent trip home. "Page introuvable",
// the way home, and the app the address seemed to belong to (its first screen this person may open), if any.
import { Link, useLocation } from 'react-router';
import { useTranslation } from 'react-i18next';
import { firstAction, grantsApp, type AppDef } from '../apps/registry';
import { Empty } from '../views/states/states';
import { useLabel, usePermissions, useShellConfig } from './context';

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
    <div className="o-content" data-not-found="">
      <Empty title={t('notFound.title')} help={t('notFound.help')} />
      <p className="o-state o-not-found__links">
        {app && action && (
          <Link className="o-btn o-btn--secondary" to={`/a/${app.id}/${action}`}>
            {t('notFound.openApp', { name: label(app.nameKey) })}
          </Link>
        )}
        <Link className="o-btn o-btn--link" to="/">
          {t('backHome')}
        </Link>
      </p>
    </div>
  );
}
