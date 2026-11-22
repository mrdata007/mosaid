// Home (G-01): one tile per app the person may open — a branded symbol and a caption.
// Replica build: the 33 catalogued tiles in the reference's order; apps not built are inert stubs.
// Pointer over / focus on a tile starts loading that app's screens chunk (bundle budget: apps load on demand).
import { Link } from 'react-router';
import { useTranslation } from 'react-i18next';
import { CATALOGUE_TILES } from '../apps/catalogue';
import { firstAction, visibleApps, type AppDef } from '../apps/registry';
import { AppGlyph, StubAppIcon } from '../views/icons-shell';
import { showStubs } from '../views/replica';
import { Empty } from '../views/states/states';
import { prefetchApp } from './ActionPage';
import symbols from '../assets/app-symbols.svg?no-inline';
import { appIconUrl } from './app-icons';
import { useLabel, usePermissions, useShellConfig } from './context';

/** The navigation rail and grid share one symbol per app. The visible caption names it. */
export function AppIcon({ app, className }: { app: AppDef; className?: string }) {
  if (!showStubs()) return (
    <svg className={`design-app-icon ${className ?? ''}`} viewBox="0 0 24 24" aria-hidden="true" focusable="false" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round">
      <use href={`${symbols}#${app.id}`} />
    </svg>
  );
  const url = appIconUrl(app.id);
  return url ? <img className={className ? `o-app__img ${className}` : 'o-app__img'} src={url} alt={''} draggable={false} /> : <AppGlyph icon={app.icon} className={className} />;
}

export function HomeGrid() {
  const { t } = useTranslation('shell');
  const { apps } = useShellConfig();
  const granted = usePermissions();
  const label = useLabel();
  const shown = visibleApps(apps, granted);
  if (shown.length === 0) return <Empty />;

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
