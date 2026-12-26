// Inventaire › Vue d'ensemble (catalogue inventaire.md I-01, "Aperçu du stock"): one card per operation type the
// person may see, in the reference's order (Réceptions · Transferts internes · Livraisons). Counts are the
// servers' list totals (receipts.list / deliveries.list with the draft filter, limit 1): "N À traiter" = drafts
// waiting to be validated, each a link to the list with that filter. A card the person may not see is not drawn
// (never a 0). Odoo's per-warehouse cards: our operation types are not per depot (gaps I-00); the subtitle is
// the company's default depot. Manufacturing links to the workshop across all locations.
// GW5: the Retours card (after Livraisons, as the reference's): the bons de retour, "N À traiter" = drafts.
// 0741: the Inventaire header (stock.view_movements): the stock value (stock_value.view) and "N produits comptés sur
// M" (stock.first_count_progress), with "Compter une zone" for stock.post: an imported company counts area by area.
import { locationLabel } from './location-label';
import { deliveriesList, deliveryReturnsList, locationsList, receiptsList, stockFirstCountProgress, stockMoves } from '@erp/contract';
import { useState } from 'react';
import { Link, useLocation } from 'react-router';
import { useOp } from '../../api/query';
import { i18n } from '../../i18n';
import { formatMoney } from '../../i18n/format';
import { Breadcrumbs, useAction } from '../../shell/ActionPage';
import { useLabel, usePermissions } from '../../shell/context';
import { fold } from '../../shell/global-search-pages';
import '../../views/bureau/bureau.css';
import { ControlPanel } from '../../views/ControlPanel';
import { Dropdown } from '../../views/Dropdown';
import { TruckIcon, InOutIcon, SwapIcon, LayersIcon, GearIcon } from '../../views/icons';
import { formatDateValue, formatQty } from '../../views/list/widgets';
import { showStubs } from '../../views/replica';
import { Empty, ErrorState, Loading } from '../../views/states/states';
import { PRODUCTION_OFFICE } from '../fabrication/app';
import { grants, RECEIPT_DRAFT_NEEDS } from '../permissions';
import type { LabelKey } from '../registry';
import { unitLabel } from '../../i18n/seed-label';

const k = (s: string) => `inventaire:overview.${s}` as LabelKey;
const BASE = '/a/inventaire';

export interface OpCard {
  id: 'receipts' | 'internal' | 'deliveries' | 'returns' | 'manufacturing';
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
  manufacturing?: boolean;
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
  if (c.manufacturing) cards.push({
    id: 'manufacturing', titleKey: k('manufacturing'), to: '/a/fabrication/ordres?f=', todo: null, links: [],
  });
  return cards;
}

/** A count: one row asked, the total read (deliveries.list takes no groupKey). */
const COUNT = { groupBy: null, search: null, offset: 0, limit: 1 } as const;

/** The card ⋮ toggle (vertical ellipsis), a glyph not a word. */
const MENU_GLYPH = '⋮';

const operationIcons = { receipts: LayersIcon, internal: SwapIcon, deliveries: TruckIcon, returns: InOutIcon, manufacturing: GearIcon };

function CardActions({ card }: { card: OpCard }) {
  const label = useLabel();
  const rights = usePermissions();
  const links = [{ to: card.to, text: label(k('all')) }];
  if (card.id === 'manufacturing') {
    links.push({ to: '/a/fabrication/ordres?f=closed', text: label(k('closedRuns')) });
    if (rights.has('production.manage')) links.push({ to: '/a/fabrication/ordres/new', text: label(k('newRun')) });
  } else if (card.id === 'internal') {
    links.push({ to: BASE + '/historique', text: label('inventaire:menu.historique') });
    if (rights.has('stock.post')) links.push({ to: card.to + '/new', text: label(k('newTransfer')) });
  } else {
    links.push({ to: card.to + '?f=draft', text: label(k('drafts')) }, { to: card.to + '?f=posted', text: label(k('posted')) });
    if (card.id === 'receipts' && grants(rights, RECEIPT_DRAFT_NEEDS)) {
      links.push({ to: card.to + '/new', text: label(k('newReceipt')) });
    }
  }
  return (
    <Dropdown align="end" buttonClassName="o-btn o-btn--secondary o-opcard__actions" menuClassName="o-menu"
      label={i18n.t('overview.actions', { ns: 'inventaire', operation: label(card.titleKey) })}
      button={<span aria-hidden="true">{MENU_GLYPH}</span>}>
      {close => links.map(({ to, text }) => (
        <Link key={to} role="menuitem" className="o-menu__item" to={to} onClick={() => close()}>{text}</Link>
      ))}
    </Dropdown>
  );
}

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
          <div className="o-opcard__sub">{card.id === 'manufacturing' ? label(k('allStores')) : depot}</div>
        </div>
        {showStubs() ? (
          <span className="o-opcard__menu" aria-disabled="true">
            {MENU_GLYPH}
          </span>
        ) : <CardActions card={card} />}
      </div>
      <div className="o-opcard__body">
        <div className="o-opcard__left">
          {card.id === 'manufacturing' && (
            <Link className={`o-btn ${primary ? 'o-btn--primary' : 'o-btn--secondary'} o-opcard__btn`} to="/a/fabrication/ordres?f=open">
              {label(k('openRuns'))}
            </Link>
          )}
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
      <div className="o-stock-first__progress">
        <p className="o-stock-first__counted">
          {i18n.t('overview.firstCount.counted', { ns: 'inventaire', count: p.countedItems, total: p.totalItems })}
        </p>
        <progress max={Math.max(1, p.totalItems)} value={p.countedItems} aria-hidden="true" />
      </div>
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
                  {i18n.t(`moveType.${move.type}`, { ns: 'inventaire' }) + ' '}
                  <time dateTime={move.occurredAt} dir="ltr">{formatDateValue(move.occurredAt)}</time>
                </small>
              </div>
              <span className="o-stock-recent__location"><bdi>{locationLabel(move.locationName)}</bdi></span>
              <span className="o-stock-recent__qty"><bdi dir="ltr">{formatQty(move.qtyBase)} {unitLabel(move.unitCode, move.qtyBase)}</bdi></span>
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
  const [search, setSearch] = useState('');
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
      manufacturing: !showStubs() && PRODUCTION_OFFICE.some(code => granted.has(code)),
    });
    if (cards.length === 0) return <Empty help={label(k('empty'))} />;
    const depot = locationLabel(locations.data?.find((l) => l.isDefault && l.active)?.name ?? '');
    const term = fold(search.trim());
    const visible = term ? cards.filter(card =>
      [label(card.titleKey), card.id === 'manufacturing' ? label(k('allStores')) : depot, ...card.links.map(l => l.text)]
        .some(text => fold(text).includes(term))) : cards;
    if (!visible.length) return <Empty help={label(k('noMatches'))} />;
    const primary = visible.find((c) => c.todo && c.todo.count > 0) ?? (!showStubs() && grants(granted, ['stock.post']) ? null : visible[0]);
    return (
      <div className="o-opcards">
        {visible.map((c) => (
          <Card key={c.id} card={c} depot={depot} primary={c === primary} />
        ))}
      </div>
    );
  };
  return (
    <div className="o-opcards-view" data-bureau={showStubs() ? undefined : 'inventory'}>
      <ControlPanel start={<Breadcrumbs crumbs={a.crumbs} />} middle={!showStubs() && (
        <input className="o-input o-opcards-search" type="search" aria-label={label(k('search'))}
          placeholder={label(k('search'))} value={search} onChange={e => setSearch(e.target.value)} />
      )} />
      <div className="o-content o-opcards-content">
        {!showStubs() && grants(granted, ['stock.view_movements']) && <FirstCountHeader canCount={grants(granted, ['stock.post'])} />}
        {body()}
        {!showStubs() && !seeReceipts && <p className="o-settings__desc o-stock-access">{i18n.t('overview.receiptsAccess', { ns: 'inventaire' })}</p>}
        {!showStubs() && grants(granted, ['stock.view_movements']) && <RecentMovements />}
      </div>
    </div>
  );
}
