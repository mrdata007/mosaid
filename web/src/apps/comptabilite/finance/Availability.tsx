import { Link } from 'react-router';
import { useTranslation } from 'react-i18next';
import { PageTitle } from '../../page-title';

export function Availability({ title, reason }: { title: string; reason: string }) {
  const { t } = useTranslation('compta');
  return <div className="mo-fin-page" data-bureau="journal">
    <PageTitle>{title}</PageTitle>
    <section className="mo-fin-card"><p>{reason}</p>
      <Link className="o-link" to="/a/comptabilite/tableau-de-bord">{t('financeBack')}</Link>
    </section>
  </div>;
}
