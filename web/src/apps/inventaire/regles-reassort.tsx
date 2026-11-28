// GA-15: /a/inventaire/regles-reassort is hidden from pilot menus (replicaOnly); when opened directly in pilot
// builds, show a clear explanation with links to Réassort and Produits instead of "Cet écran arrive bientôt."
import { useTranslation } from 'react-i18next';
import { Link } from 'react-router';
import { Breadcrumbs, useAction } from '../../shell/ActionPage';
import { useShellConfig } from '../../shell/context';
import { ControlPanel } from '../../views/ControlPanel';
import { showStubs } from '../../views/replica';
import { Empty } from '../../views/states/states';

export function ReglesReassortPage() {
  const a = useAction();
  const { views } = useShellConfig();
  const { t } = useTranslation('inventaire');
  if (showStubs() && views.list) {
    return <>{views.list({ app: a.app, actionId: a.actionId, action: a.action })}</>;
  }
  return (
    <div className="o-list-view">
      <ControlPanel start={<Breadcrumbs crumbs={a.crumbs} />} />
      <div className="o-content">
        <Empty title={t('config.reglesReassort.guideTitle')} help={t('config.reglesReassort.guideHelp')} />
        <p className="o-state o-inv-guide__actions">
          <Link className="o-btn o-btn--primary" to="/a/inventaire/reassort">
            {t('menu.reassort')}
          </Link>
          <Link className="o-btn o-btn--secondary" to="/a/inventaire/produits">
            {t('menu.produits')}
          </Link>
        </p>
      </div>
    </div>
  );
}
