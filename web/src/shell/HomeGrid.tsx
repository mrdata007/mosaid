// Home (G-01): one tile per app the person may open — white tile, our icon in the app's hue, the caption.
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
