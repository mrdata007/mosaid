// Home (Mosaid v1.0): warm greeting + quick-search bar above bordered app tiles on --mo-ground.
// Pointer over / focus on a tile starts loading that app's screens chunk (bundle budget: apps load on demand).
import { Link } from 'react-router';
import { useTranslation } from 'react-i18next';
import { CATALOGUE_TILES } from '../apps/catalogue';
import { firstAction, visibleApps, type AppDef } from '../apps/registry';
import { useSession } from '../auth/session';
import { AppGlyph, SearchShellIcon, StubAppIcon } from '../views/icons-shell';
import { showStubs } from '../views/replica';
import { Empty } from '../views/states/states';
import { prefetchApp } from './ActionPage';
import { appIconUrl } from './app-icons';
import { useLabel, usePermissions, useShellConfig } from './context';

/** Our drawn icon of the app (W10c-5), else the generic glyph. Decorative: the caption names the app. */
export function AppIcon({ app, className }: { app: AppDef; className?: string }) {
  const url = appIconUrl(app.id);
  return url ? <img className={className ? `o-app__img ${className}` : 'o-app__img'} src={url} alt={''} draggable={false} /> : <AppGlyph icon={app.icon} className={className} />;
}

export function HomeGrid() {
  const { t } = useTranslation('shell');
  const { apps } = useShellConfig();
  const granted = usePermissions();
  const label = useLabel();
  const session = useSession();
  const shown = visibleApps(apps, granted);
  if (shown.length === 0) return <Empty />;

  const firstName = session.displayName?.trim().split(/\s+/)[0];

  const live = (a: AppDef) => (
    <li key={a.id}>
      <Link className="o-app" data-hue={a.hue} to={`/a/${a.id}/${firstAction(a, granted) ?? ''}`} onPointerEnter={() => prefetchApp(a)} onFocus={() => prefetchApp(a)}>
        <span className="o-app__icon">
          <AppIcon app={a} />
        </span>
        <span className="o-app__caption">{label(a.nameKey)}</span>
      </Link>
    </li>
  );

  return (
    <section className="o-home" aria-label={t('apps')}>
      <div className="o-home__hero">
        <h1 className="o-home__greeting">{firstName ? t('greeting', { name: firstName }) : t('greetingGeneric')}</h1>
        <button
          type="button"
          className="o-home__search"
          onClick={() => window.dispatchEvent(new CustomEvent('mosaid:search'))}
        >
          <SearchShellIcon className="o-home__search-icon" />
          <span className="o-home__search-text">{t('search.placeholder')}</span>
          <kbd className="o-home__search-kbd">{t('shortcut')}</kbd>
        </button>
      </div>
      <ul className="o-apps">
        {showStubs()
          ? CATALOGUE_TILES.map((c) => {
              const built = shown.find((a) => a.id === c.id);
              return built ? (
                live(built)
              ) : (
                <li key={c.id}>
                  <span className="o-app" data-hue={c.hue} data-stub="" aria-disabled="true">
                    <span className="o-app__icon">
                      <StubAppIcon />
                    </span>
                    <span className="o-app__caption">{label(c.labelKey)}</span>
                  </span>
                </li>
              );
            })
          : shown.map(live)}
      </ul>
    </section>
  );
}
