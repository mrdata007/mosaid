import { Link } from 'react-router';
import { useTranslation } from 'react-i18next';

export function Availability({ title, reason }: { title: string; reason: string }) {
  const { t } = useTranslation('compta');
  return <div className="mo-fin-page" data-bureau="journal">
    <h1>{title}</h1>
    <section className="mo-fin-card"><p>{reason}</p>
      <Link className="o-link" to="/a/comptabilite/tableau-de-bord">{t('financeBack')}</Link>
    </section>
  </div>;
}
