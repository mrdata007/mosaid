// Calculateur › Articles sans valeur (calc.price + purchase_prices.view): items in stock whose cost is 0 DH or unknown.
// The calculator never uses them at 0 (the line says « Coût manquant »). There is no Inventaire cost-correction step for
// « take the last purchase price » today, so this list writes nothing to stock: it shows the last purchase price when
// one exists and sends the person to Inventaire.
import { calcUnvaluedItems } from '@erp/contract';
import { useTranslation } from 'react-i18next';
import { useOp } from '../../api/query';
import { Breadcrumbs, useAction } from '../../shell/ActionPage';
import { useLabel } from '../../shell/context';
import { ControlPanel } from '../../views/ControlPanel';
import { showStubs } from '../../views/replica';
import { Empty, ErrorState, Loading } from '../../views/states/states';
import { qtyShow } from './logic';
import { money } from './ui';
import './calc.css';

export function UnvaluedPage() {
  const { t } = useTranslation('calc');
  const a = useAction();
  const label = useLabel();
  const q = useOp(calcUnvaluedItems, {});
  let body;
  if (q.isPending) body = <Loading rows={4} />;
  else if (q.isError) body = <ErrorState error={q.error} onRetry={() => void q.refetch()} message={t('errors.load')} />;
  else if (q.data.length === 0) body = <Empty title={t('unvalued.emptyTitle')} help={t('unvalued.emptyHelp')} />;
  else
    body = (
      <section className="o-calc-panel">
        <p className="o-calc-help">{t('unvalued.help')}</p>
        <div className="o-calc-scroll">
          <table className="o-calc-sections">
            <thead><tr><th>{t('unvalued.item')}</th><th>{t('unvalued.onHand')}</th><th>{t('unvalued.lastPrice')}</th></tr></thead>
            <tbody>
              {q.data.map((i) => (
                <tr key={i.id}>
                  <td>{i.name} <bdi dir="ltr" className="o-calc-help">{i.code}</bdi></td>
                  <td><bdi dir="ltr">{qtyShow(i.qtyOnHand)}</bdi> {i.unitCode}</td>
                  <td>{i.lastPricePer100Centimes === null ? t('unvalued.never') : <bdi dir="ltr">{money(Math.round(i.lastPricePer100Centimes / 100))}</bdi>}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </section>
    );
  return (
    <div className="o-list-view o-calc" data-bureau={showStubs() ? undefined : 'page'}>
      <ControlPanel start={<Breadcrumbs crumbs={[{ label: label(a.action.titleKey) }]} />} />
      <div className="o-content">{body}</div>
    </div>
  );
}
