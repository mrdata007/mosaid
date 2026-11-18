// Home (G-01): one tile per app the person may open — white tile, our icon in the app's hue, the caption.
// Replica build: the 33 catalogued tiles in the reference's order; apps not built are inert stubs.
import { Link } from 'react-router';
import { useTranslation } from 'react-i18next';
import { CATALOGUE_TILES } from '../apps/catalogue';
import { firstAction, visibleApps, type AppDef } from '../apps/registry';
import { AppGlyph, StubAppIcon } from '../views/icons';
import { showStubs } from '../views/replica';
import { Empty } from '../views/states/states';
import { useLabel, usePermissions, useShellConfig } from './context';

export function HomeGrid() {
  const { t } = useTranslation('shell');
  const { apps } = useShellConfig();
  const granted = usePermissions();
  const label = useLabel();
  const shown = visibleApps(apps, granted);
  if (shown.length === 0) return <Empty />;

  const live = (a: AppDef) => (
    <li key={a.id}>
      <Link className="o-app" data-hue={a.hue} to={`/a/${a.id}/${firstAction(a, granted) ?? ''}`}>
        <span className="o-app__icon">
          <AppGlyph icon={a.icon} />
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
