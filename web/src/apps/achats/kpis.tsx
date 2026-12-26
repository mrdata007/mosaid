// A-01 KPI header (`.o_purchase_dashboard`): the purchase_orders.kpis figures, every one made in SQL (counts,
// sums, averages, "today" in Africa/Casablanca). A tile sets the list's filter: À envoyer = undelivered drafts; En attente
// = `waiting`, En retard = `late` (A3d: the list op's filters are the KPI counts' SQL, so the list shows exactly
// the tile's count). Loading: a quiet skeleton; error: one line with Réessayer; null figures print "—", never 0.
import { purchaseOrdersKpis } from '@erp/contract';
import { useState, type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { useOp } from '../../api/query';
import { formatNumber, formatNumber0 } from '../../i18n/format';
import { showStubs } from '../../views/replica';
import { Money } from '../../i18n/Money';
import { useAction } from '../../shell/ActionPage';
import { ErrorState } from '../../views/states/states';
import './kpis-phone.css';

type Counts = { toSend: number; waiting: number; late: number };
/** The list filter of each tile (purchase_orders.list filters). */
export const TILE_FILTER = { toSend: 'to_send', waiting: 'waiting', late: 'late' } as const;

export function PoKpis() {
  const { t } = useTranslation('achats');
  const a = useAction();
  const q = useOp(purchaseOrdersKpis, {});
  const [open, setOpen] = useState(false);
  const pick = (filters: string[]) => a.setState({ ...a.state, filters, page: 1, view: a.state.view });
  if (q.isError)
    return (
      <section className="o-po-kpis o-po-kpis--error" aria-label={t('kpis.title')}>
        <ErrorState error={q.error} onRetry={() => void q.refetch()} />
      </section>
    );
  const d = q.data;
  const selectedFilters = a.state.filters ?? [];
  const tiles = (c: Counts | undefined, mine: boolean) =>
    (['toSend', 'waiting', 'late'] as const).map((id) => {
      const filters = [...(mine ? ['mine'] : []), TILE_FILTER[id]];
      const selected = selectedFilters.length === filters.length && filters.every((f) => selectedFilters.includes(f));
      return (
        <button
          key={id}
          type="button"
          className={mine ? 'o-po-kpis__tile o-po-kpis__tile--light' : 'o-po-kpis__tile'}
          data-kpi={`${mine ? 'mine.' : ''}${id}`}
          data-some={(c && c[id] > 0) || undefined}
          aria-pressed={selected}
          aria-label={`${mine ? t('kpis.mine') : t('kpis.all')} · ${t(`kpis.${id}`)} : ${c ? c[id] : '…'}`}
          onClick={() => pick(selected ? [] : filters)}
        >
          <bdi dir="ltr" className="o-po-kpis__n">{c ? formatNumber0(c[id]) : '…'}</bdi>
          {(!mine || !showStubs()) && <span className="o-po-kpis__cap">{t(`kpis.${id}`)}</span>}
        </button>
      );
    });
  const stat = (id: string, value: ReactNode) => (
    <div className="o-po-kpis__stat" data-kpi={id}>
      <span className="o-po-kpis__label">{t(`kpis.${id}` as 'kpis.avg')}</span>
      <span className="o-po-kpis__value">{d ? value : '…'}</span>
    </div>
  );
  return (
    <section className="o-po-kpis" aria-label={t('kpis.title')} aria-busy={q.isPending || undefined}>
      <div className="o-po-kpis__left">
        <div className="o-po-kpis__row">
          <span className="o-po-kpis__rowlabel">{t('kpis.all')}</span>
          {tiles(d, false)}
        </div>
        <div className="o-po-kpis__row o-po-kpis__row--mine" id="o-po-kpis-mine" data-open={open || undefined}>
          <span className="o-po-kpis__rowlabel">{t('kpis.mine')}</span>
          {tiles(d?.mine, true)}
        </div>
      </div>
      <button
        type="button"
        className="o-po-kpis__more"
        aria-expanded={open}
        aria-controls="o-po-kpis-mine o-po-kpis-figures"
        onClick={() => setOpen((v) => !v)}
      >
        {open ? t('kpis.hideFigures') : t('kpis.showFigures')}
      </button>
      <div className="o-po-kpis__right" id="o-po-kpis-figures" data-open={open || undefined}>
        {stat('avg', d?.avgOrderCentimes === null || d?.avgOrderCentimes === undefined ? '—' : <Money centimes={d.avgOrderCentimes} />)}
        {stat('bought7d', d ? <Money centimes={d.bought7dCentimes} /> : null)}
        {stat('lead', d?.leadDays === null || d?.leadDays === undefined ? '—' : t('kpis.days', { count: d.leadDays < 2 ? 1 : 2, n: formatNumber(d.leadDays, { maximumFractionDigits: 1 }) }))}
        {stat('sent7d', d ? <bdi dir="ltr">{formatNumber0(d.sent7d)}</bdi> : null)}
      </div>
    </section>
  );
}
