// View buttons (catalogue G-12). Built views are live; the reference's other views are stubs (replica only).
import { useSyncExternalStore } from 'react';
import { useTranslation } from 'react-i18next';
import type { ViewType } from '../apps/registry';
import { ViewIcon } from './icons';
import { Dropdown } from './Dropdown';
import { showStubs } from './replica';
import './view-switcher.css';

const PHONE = '(width < 48em)';
function subscribe(cb: () => void) {
  const m = typeof window.matchMedia === 'function' ? window.matchMedia(PHONE) : null;
  m?.addEventListener('change', cb);
  return () => m?.removeEventListener('change', cb);
}
const isPhone = () => typeof window.matchMedia === 'function' && window.matchMedia(PHONE).matches;

const ORDER: ViewType[] = ['list', 'kanban', 'calendar', 'pivot', 'graph', 'activity'];

/**
 * `order` = the reference's view buttons of this action, in its order (default: the six of the Devis action);
 * built views not in it are added at the end.
 */
export function ViewSwitcher({ views, active, onChange, order = ORDER }: { views: ViewType[]; active: ViewType | null; onChange: (v: ViewType) => void; order?: ViewType[] | undefined }) {
  const { t } = useTranslation('shell');
  const phone = useSyncExternalStore(subscribe, isPhone, () => false);
  const shown = [...order, ...views.filter((v) => !order.includes(v))].filter((v) => views.includes(v) || showStubs());
  // one view only (configuration lists): the reference draws no switcher
  if (shown.length < 2) return null;
  // phones: ONE button (active view icon + word) opening a menu of the live views; the replica build keeps the group
  if (phone && !showStubs()) {
    const cur = active && shown.includes(active) ? active : shown[0]!;
    return (
      <div className="o-switcher o-switcher--menu">
        <Dropdown
          label={`${t('views.switch')} : ${t(`views.${cur}`)}`}
          buttonClassName="o-btn o-btn--secondary o-switcher__current"
          align="end"
          button={
            <>
              <ViewIcon view={cur} />
              <span>{t(`views.${cur}`)}</span>
            </>
          }
        >
          {(close) =>
            shown.map((v) => (
              <button
                key={v}
                type="button"
                role="menuitemradio"
                aria-checked={v === cur}
                className="o-menu__item o-switcher__item"
                onClick={() => {
                  close();
                  onChange(v);
                }}
              >
                <ViewIcon view={v} />
                <span>{t(`views.${v}`)}</span>
              </button>
            ))
          }
        </Dropdown>
      </div>
    );
  }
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
