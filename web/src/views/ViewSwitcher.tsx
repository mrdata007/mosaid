// View buttons (catalogue G-12). Built views are live; the reference's other views are stubs (replica only).
import { useTranslation } from 'react-i18next';
import type { ViewType } from '../apps/registry';
import { ViewIcon } from './icons';
import { showStubs } from './replica';

const ORDER: ViewType[] = ['list', 'kanban', 'calendar', 'pivot', 'graph', 'activity'];

/**
 * `order` = the reference's view buttons of this action, in its order (default: the six of the Devis action);
 * built views not in it are added at the end.
 */
export function ViewSwitcher({ views, active, onChange, order = ORDER }: { views: ViewType[]; active: ViewType | null; onChange: (v: ViewType) => void; order?: ViewType[] | undefined }) {
  const { t } = useTranslation('shell');
  const shown = [...order, ...views.filter((v) => !order.includes(v))].filter((v) => views.includes(v) || showStubs());
  // one view only (configuration lists): the reference draws no switcher
  if (shown.length < 2) return null;
  return (
    <div className="o-switcher" role="group" aria-label={t('views.list')}>
      {shown.map((v) => {
        const live = views.includes(v);
        return (
          <button
            key={v}
            type="button"
            className="o-btn o-btn--secondary o-switcher__btn"
            aria-label={t(`views.${v}`)}
            title={t(`views.${v}`)}
            aria-pressed={v === active}
            aria-disabled={!live || undefined}
            onClick={() => live && onChange(v)}
          >
            <ViewIcon view={v} />
          </button>
        );
      })}
    </div>
  );
}
