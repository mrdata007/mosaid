// F9: the home grid's shape while the plan and the person's rights are loading, so Home never looks empty early.
// Placeholder blocks only: no app names or counts are known yet.
import { useTranslation } from 'react-i18next';
import '../views/states/states.css';

export function HomeSkeleton() {
  const { t } = useTranslation();
  return (
    <div className="o-home o-home-skeleton" role="status" aria-busy="true" aria-label={t('states.loading')}>
      <ul className="o-apps" aria-hidden="true">
        {Array.from({ length: 8 }, (_, i) => (
          <li key={i}>
            <span className="o-app">
              <span className="o-skeleton o-home-skeleton__icon" />
              <span className="o-app__caption"><span className="o-skeleton" /></span>
            </span>
          </li>
        ))}
      </ul>
    </div>
  );
}
