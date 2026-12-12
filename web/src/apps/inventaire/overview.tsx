// Inventaire › Vue d'ensemble (catalogue inventaire.md I-01, "Aperçu du stock"): one card per operation type the
// person may see, in the reference's order (Réceptions · Transferts internes · Livraisons). Counts are the
// servers' list totals (receipts.list / deliveries.list with the draft filter, limit 1): "N À traiter" = drafts
// waiting to be validated, each a link to the list with that filter. A card the person may not see is not drawn
// (never a 0). Odoo's per-warehouse cards: our operation types are not per depot (gaps I-00); the subtitle is
// the company's default depot. The ⋮ menu, Manufacturing / PdV cards and the search are stubs.
// GW5: the Retours card (after Livraisons, as the reference's): the bons de retour, "N À traiter" = drafts.
// 0741: the Inventaire header (stock.view_movements): the stock value (stock_value.view) and "N produits comptés sur
// M" (stock.first_count_progress), with "Compter une zone" for stock.post: an imported company counts area by area.
import { locationLabel } from './location-label';
import { deliveriesList, deliveryReturnsList, locationsList, receiptsList, stockFirstCountProgress, stockMoves } from '@erp/contract';
import { Link, useLocation } from 'react-router';
import { useOp } from '../../api/query';
import { i18n } from '../../i18n';
import { formatMoney } from '../../i18n/format';
import { Breadcrumbs, useAction } from '../../shell/ActionPage';
import { useLabel, usePermissions } from '../../shell/context';
import { ControlPanel } from '../../views/ControlPanel';
import { TruckIcon, InOutIcon, SwapIcon, LayersIcon } from '../../views/icons';
import { formatDateValue, formatQty } from '../../views/list/widgets';
import { showStubs } from '../../views/replica';
import { Empty, ErrorState, Loading } from '../../views/states/states';
import { grants } from '../permissions';
import type { LabelKey } from '../registry';

const k = (s: string) => `inventaire:overview.${s}` as LabelKey;
const BASE = '/a/inventaire';

export interface OpCard {
  id: 'receipts' | 'internal' | 'deliveries' | 'returns';
  titleKey: LabelKey;
  to: string;
  /** "N À traiter" (internal transfers are done at once: always 0, as the reference's card with nothing waiting). */
  todo: { count: number; to: string } | null;
  links: { id: string; text: string; to: string }[];
}

export interface OverviewCounts {
  /** null = not allowed (no card). */
  receiptsDraft: number | null;
  receiptsCheck: number | null;
  myValuations?: number;
  deliveriesDraft: number | null;
  /** stock.view_movements: the internal transfers card. */
  internal: boolean;
  /** GW5: draft bons de retour (sales.view); null or absent = no card. */
  returnsDraft?: number | null;
}

/** The cards, in the reference's order; pure (the figures are the server's totals). */
export function overviewCards(c: OverviewCounts): OpCard[] {
  const cards: OpCard[] = [];
  if (c.receiptsDraft !== null)
    cards.push({
      id: 'receipts',
      titleKey: k('receipts'),
      to: `${BASE}/receptions`,
      todo: { count: c.receiptsDraft, to: `${BASE}/receptions?f=draft` },
      links: [
        ...(c.myValuations ? [{ id: 'valuations', text: i18n.t('receipts.valuation.queue', { ns: 'inventaire', count: c.myValuations }), to: `${BASE}/receptions?f=my_valuations` }] : []),
        ...(c.receiptsCheck ? [{ id: 'check', text: i18n.t('overview.toCheck', { ns: 'inventaire', count: c.receiptsCheck }), to: `${BASE}/receptions?f=needs_check` }] : []),
      ],
    });
  if (c.internal) cards.push({ id: 'internal', titleKey: k('internal'), to: `${BASE}/interne`, todo: { count: 0, to: `${BASE}/interne` }, links: [] });
  if (c.deliveriesDraft !== null) cards.push({ id: 'deliveries', titleKey: k('deliveries'), to: `${BASE}/livraisons`, todo: { count: c.deliveriesDraft, to: `${BASE}/livraisons?f=draft` }, links: [] });
  if (c.returnsDraft !== undefined && c.returnsDraft !== null) cards.push({ id: 'returns', titleKey: k('returns'), to: `${BASE}/retours`, todo: { count: c.returnsDraft, to: `${BASE}/retours?f=draft` }, links: [] });
  return cards;
}

/** A count: one row asked, the total read (deliveries.list takes no groupKey). */
const COUNT = { groupBy: null, search: null, offset: 0, limit: 1 } as const;

/** The card ⋮ toggle (vertical ellipsis), a glyph not a word. */
const MENU_GLYPH = '⋮';

const operationIcons = { receipts: LayersIcon, internal: SwapIcon, deliveries: TruckIcon, returns: InOutIcon };

function Card({ card, depot, primary }: { card: OpCard; depot: string; primary: boolean }) {
  const Icon = operationIcons[card.id];
  const queued = (card.todo?.count ?? 0) > 0 || showStubs();
  const label = useLabel();
  return (
    <article className="o-opcard" data-operation={card.id} aria-labelledby={`opcard-${card.id}`}>
      <div className="o-opcard__head">
        <div className="o-opcard__titles">
          <Link id={`opcard-${card.id}`} className="o-opcard__title" to={card.to}>
            {!showStubs() && <Icon />}{label(card.titleKey)}
          </Link>
          <div className="o-opcard__sub">{depot}</div>
        </div>
        {showStubs() && (
          <span className="o-opcard__menu" aria-disabled="true">
            {MENU_GLYPH}
          </span>
        )}
      </div>
      <div className="o-opcard__body">
        <div className="o-opcard__left">
          {card.todo && (
            <Link className={`o-btn ${primary || showStubs() ? 'o-btn--primary' : 'o-btn--secondary'} o-opcard__btn`} to={queued ? card.todo.to : card.to}>
              {queued ? i18n.t('overview.todo', { ns: 'inventaire', count: card.todo.count }) : label(k(`open.${card.id}`))}
            </Link>
          )}
        </div>
        <div className="o-opcard__right">
          {card.links.map((l) => (
            <Link key={l.id} className="o-opcard__link" to={l.to}>
              {l.text}
            </Link>
          ))}
        </div>
      </div>
    </article>
  );
}

/** 0741: the stock value and the first count's progress ("N produits comptés sur M"). */
export function FirstCountHeader({ canCount }: { canCount: boolean }) {
  const label = useLabel();
  const q = useOp(stockFirstCountProgress, {});
  if (q.isPending) return <Loading rows={1} />;
  if (q.isError) return <ErrorState error={q.error} onRetry={() => void q.refetch()} />;
  const p = q.data;
  return (
    <section className="o-stock-first" aria-labelledby="stock-first-heading">
      <h2 id="stock-first-heading">{label(k('firstCount.title'))}</h2>
      {p.valueCentimes !== null && (
        <div className="o-stock-first__values">
          <p className="o-stock-first__value">
            <span>{label(k('firstCount.value'))}</span>
            <strong><bdi dir="ltr">{formatMoney(p.valueCentimes)}</bdi></strong>
          </p>
          {(p.damagedValueCentimes ?? 0) > 0 && (
            <p className="o-stock-first__damaged">
              <span>{label(k('firstCount.damaged'))}</span>
              <bdi dir="ltr">{formatMoney(p.damagedValueCentimes!)}</bdi>
            </p>
          )}
        </div>
      )}
      <p className="o-stock-first__counted">
        {i18n.t('overview.firstCount.counted', { ns: 'inventaire', count: p.countedItems, total: p.totalItems })}
      </p>
      <progress max={Math.max(1, p.totalItems)} value={p.countedItems} aria-hidden="true" />
      {canCount && (
        <Link className="o-btn o-btn--primary" to={`${BASE}/ajustements/new`} state={{ scope: 'area' }}>{label(k('firstCount.start'))}</Link>
      )}
    </section>
  );
}

function RecentMovements() {
  const label = useLabel();
  const location = useLocation();
  const movements = useOp(stockMoves, { ...COUNT, limit: 5, groupKey: null, filters: [], sort: { field: 'date', dir: 'desc' } });
  return (
    <section className="o-stock-recent" aria-labelledby="stock-recent-heading">
      <header>
        <h2 id="stock-recent-heading">{label(k('recent'))}</h2>
        <Link className="o-btn o-btn--secondary" to={`${BASE}/historique`} state={{ from: location.pathname + location.search }}>
          {label('inventaire:menu.historique')}
        </Link>
      </header>
      {movements.isPending ? <Loading rows={2} /> : movements.isError ? (
        <ErrorState error={movements.error} onRetry={() => void movements.refetch()} />
      ) : movements.data.rows.length ? (
        <ul>
          {movements.data.rows.map((move) => (
            <li key={move.id}>
              <div>
                <strong><bdi>{move.itemName}</bdi></strong>
                <small>
                  {i18n.t(`moveType.${move.type}`, { ns: 'inventaire' }) + ' · '}
                  <time dateTime={move.occurredAt} dir="ltr">{formatDateValue(move.occurredAt)}</time>
                </small>
              </div>
              <span className="o-stock-recent__location"><bdi>{locationLabel(move.locationName)}</bdi></span>
              <span className="o-stock-recent__qty"><bdi dir="ltr">{formatQty(move.qtyBase)} {move.unitCode}</bdi></span>
            </li>
          ))}
        </ul>
      ) : <p>{label(k('noMovements'))}</p>}
    </section>
  );
}

export function InventaireOverview() {
  const a = useAction();
  const label = useLabel();
  const granted = usePermissions();
  const seeReceipts = grants(granted, ['purchases.view']);
  const seeDeliveries = grants(granted, ['sales.view']);
  // GA-15: one receipts.list call covers both the draft count and the needs_check count when <= 80 drafts exist;
  // only fall back to a second call when there are more than one page of draft receipts.
  const receipts = useOp(receiptsList, { ...COUNT, limit: 80, groupKey: null, purchaseOrderId: null, filters: ['draft'], sort: { field: 'date', dir: 'desc' } }, { enabled: seeReceipts });
  const needsCheckFallback = seeReceipts && receipts.data !== undefined && receipts.data.total > receipts.data.rows.length;
  const toCheck = useOp(receiptsList, { ...COUNT, groupKey: null, purchaseOrderId: null, filters: ['draft', 'needs_check'], sort: { field: 'date', dir: 'desc' } }, { enabled: needsCheckFallback });
  const valuationFallback = needsCheckFallback && grants(granted, ['costs.view', 'purchases.manage', 'purchases.post']);
  const valuations = useOp(receiptsList, { ...COUNT, groupKey: null, purchaseOrderId: null, filters: ['my_valuations'], sort: { field: 'date', dir: 'desc' } }, { enabled: valuationFallback });
  const deliveries = useOp(deliveriesList, { ...COUNT, filters: ['draft'], sort: { field: 'date', dir: 'desc' } }, { enabled: seeDeliveries });
  const returns = useOp(deliveryReturnsList, { ...COUNT, filters: ['draft'], sort: { field: 'date', dir: 'desc' } }, { enabled: seeDeliveries });
  const locations = useOp(locationsList, {});
  const used = [...(seeReceipts ? [receipts, ...(needsCheckFallback ? [toCheck] : []), ...(valuationFallback ? [valuations] : [])] : []), ...(seeDeliveries ? [deliveries, returns] : []), locations];
  const body = () => {
    if (used.some((q) => q.isPending)) return <Loading rows={4} />;
    const failed = used.find((q) => q.error);
    if (failed) return <ErrorState error={failed.error} onRetry={() => used.forEach((q) => void q.refetch())} />;
    const receiptsCheckCount = needsCheckFallback
      ? (toCheck.data?.total ?? 0)
      : (receipts.data?.rows.filter((r) => r.needsCheck).length ?? 0);
    const cards = overviewCards({
      receiptsDraft: seeReceipts ? (receipts.data?.total ?? 0) : null,
      receiptsCheck: seeReceipts ? receiptsCheckCount : null,
      myValuations: valuationFallback ? (valuations.data?.total ?? 0) : (receipts.data?.rows.filter((r) => r.valuation?.mine).length ?? 0),
      deliveriesDraft: seeDeliveries ? (deliveries.data?.total ?? 0) : null,
      internal: grants(granted, ['stock.view_movements']),
      returnsDraft: seeDeliveries ? (returns.data?.total ?? 0) : null,
    });
    if (cards.length === 0) return <Empty help={label(k('empty'))} />;
    const primary = cards.find((c) => c.todo && c.todo.count > 0) ?? cards[0];
    const depot = locations.data?.find((l) => l.isDefault && l.active)?.name ?? '';
    return (
      <div className="o-opcards">
        {cards.map((c) => (
          <Card key={c.id} card={c} depot={depot} primary={c === primary} />
        ))}
      </div>
    );
  };
  return (
    <div className="o-opcards-view">
      <ControlPanel start={<Breadcrumbs crumbs={a.crumbs} />} />
      <div className="o-content o-opcards-content">
        {body()}
        {!showStubs() && !seeReceipts && <p className="o-settings__desc o-stock-access">{i18n.t('overview.receiptsAccess', { ns: 'inventaire' })}</p>}
        {!showStubs() && grants(granted, ['stock.view_movements']) && <FirstCountHeader canCount={grants(granted, ['stock.post'])} />}
        {!showStubs() && grants(granted, ['stock.view_movements']) && <RecentMovements />}
      </div>
    </div>
  );
}
