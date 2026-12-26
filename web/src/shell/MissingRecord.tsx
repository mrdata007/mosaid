// A record that does not exist (or is another company's): said in words, as the page's title, with the one way back.
import { useTranslation } from 'react-i18next';
import { Link } from 'react-router';
import '../views/states/states.css';

export default function MissingRecord({ to, message }: { to: string; message?: string }) {
  const { t } = useTranslation('views');
  const { t: tc } = useTranslation();
  return (
    <div className="o-content">
      <div className="o-state o-state--empty">
        <h1 className="o-state__title">{message ?? tc('errors.notFound')}</h1>
        <Link className="o-btn o-btn--outline" to={to}>{t('creation.back')}</Link>
      </div>
    </div>
  );
}
