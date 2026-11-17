// Home: one tile per app the person may open (Mosaid tiles in the reference grid's size and spacing).
import { Link } from 'react-router';
import { useTranslation } from 'react-i18next';
import { firstAction, visibleApps } from '../apps/registry';
import { AppGlyph } from '../views/icons';
import { Empty } from '../views/states/states';
import { useLabel, usePermissions, useShellConfig } from './context';

export function HomeGrid() {
  const { t } = useTranslation('shell');
  const { apps } = useShellConfig();
  const granted = usePermissions();
  const label = useLabel();
  const shown = visibleApps(apps, granted);
  if (shown.length === 0) return <Empty />;
  return (
    <section className="o-home" aria-label={t('apps')}>
      <ul className="o-apps">
        {shown.map((a) => (
          <li key={a.id}>
            <Link className="o-app" data-hue={a.hue} to={`/a/${a.id}/${firstAction(a, granted) ?? ''}`}>
              <span className="o-app__icon">
                <AppGlyph icon={a.icon} />
              </span>
              <span className="o-app__caption">{label(a.nameKey)}</span>
            </Link>
          </li>
        ))}
      </ul>
    </section>
  );
}
