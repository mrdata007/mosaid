// Accueil (owner home, plan 4b Block 4 L3; Ali decision 19): big figure tiles, icon + short word, each opening the
// existing list (Stock bas: the reorder list). Only the ops this person may call are asked (logic.wanted); a null section or a figure not asked
// has no tile (never a 0). Loading: one skeleton; a failed figure: its tile is left out and one line offers
// Réessayer; no tile at all: the empty state. "Ouvrir cette page à la connexion" = a browser screen preference.
import { accountingDashboard, employeesMissingPhoto, projectsList, purchaseOrdersKpis, stockReorder, tendersList } from '@erp/contract';
import { useEffect, useState, type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { Link } from 'react-router';
import { useOp } from '../../api/query';
import { Money } from '../../i18n/Money';
import { Breadcrumbs, useAction } from '../../shell/ActionPage';
import { usePermissions, useShellConfig } from '../../shell/context';
import { ControlPanel } from '../../views/ControlPanel';
import { BuildingIcon, CheckIcon, ClockIcon, InOutIcon, InvoiceIcon, LayersIcon, PersonIcon, StackIcon, TruckIcon } from '../../views/icons';
import { formatDateValue } from '../../views/list/widgets';
import { Empty, ErrorState, Loading } from '../../views/states/states';
import { checksWaitingAny } from '../verification/logic';
import { homeTiles, markAccueilSeen, readHomeStart, TARGETS, targetUrl, TILE_ICON, wanted, writeHomeStart, type Deadline, type Sources, type Tile, type TileIcon, type TileLine } from './logic';
import './accueil.css';

const ICONS: Record<TileIcon, (p: { className?: string }) => ReactNode> = {
  invoice: InvoiceIcon,
  bill: InOutIcon,
  cash: StackIcon,
  check: CheckIcon,
  clock: ClockIcon,
  truck: TruckIcon,
  layers: LayersIcon,
  building: BuildingIcon,
  person: PersonIcon,
};

/** Tenders still being prepared (repère … préparation), soonest deadline first (the server's sort). */
const TENDERS_INPUT = {
  filters: ['repere', 'etude', 'preparation'] as ('repere' | 'etude' | 'preparation')[],
  groupBy: null,
  search: null,
  sort: { field: 'deadline' as const, dir: 'asc' as const },
  offset: 0,
  limit: 20,
  groupKey: null,
};
/** Jobs accepted (en cours): the list's total only. */
const SITES_INPUT = { filters: ['accepted'] as 'accepted'[], groupBy: null, search: null, sort: { field: 'created' as const, dir: 'desc' as const }, offset: 0, limit: 1, groupKey: null, tagId: null };

function Line({ line }: { line: TileLine }) {
  const { t } = useTranslation('accueil');
  const text = (() => {
    switch (line.key) {
      case 'bank':
        return t('line.bank', { date: line.date ? formatDateValue(line.date) : '' });
      case 'cashRegisters':
        return t('line.cashRegisters');
      default:
        return t(`line.${line.key}`, { count: line.count ?? 0 });
    }
  })();
  return (
    <li className="o-accueil__line" data-line={line.key} data-danger={line.danger || undefined}>
      <span>{text}</span>
      {line.centimes !== undefined && (
        <span className="o-accueil__amount">
          <Money centimes={line.centimes} />
        </span>
      )}
    </li>
  );
}

function Chip({ d }: { d: Deadline }) {
  const { t } = useTranslation('accueil');
  return (
    <span className="o-accueil__chip" data-chip={d.chip ?? 'neutral'}>
      {d.daysLeft === 0 ? t('line.today') : t('line.daysLeft', { count: d.daysLeft })}
    </span>
  );
}

function TileView({ tile }: { tile: Tile }) {
  const { t } = useTranslation('accueil');
  const Icon = ICONS[TILE_ICON[tile.id]];
  const title = t(`tile.${tile.id}`);
  const inner = (
    <>
      <span className="o-accueil__head">
        <span className="o-accueil__icon" aria-hidden="true">
          <Icon />
        </span>
        <span className="o-accueil__title">{title}</span>
      </span>
      {tile.big && (
        <span className="o-accueil__big" data-danger={tile.danger || undefined}>
          {tile.big.kind === 'money' ? <Money centimes={tile.big.centimes} /> : tile.big.n}
        </span>
      )}
      {tile.deadlines &&
        (tile.deadlines.length === 0 ? (
          <span className="o-accueil__none">{t('line.noDeadline')}</span>
        ) : (
          <ul className="o-accueil__dates">
            {tile.deadlines.map((d) => (
              <li key={d.id} className="o-accueil__date">
                <Chip d={d} />
                <span className="o-accueil__ref">{d.reference}</span>
                <span className="o-accueil__buyer">{d.buyerName}</span>
              </li>
            ))}
          </ul>
        ))}
      {tile.lines.length > 0 && (
        <ul className="o-accueil__lines">
          {tile.lines.map((l) => (
            <Line key={l.key} line={l} />
          ))}
        </ul>
      )}
    </>
  );
  return (
    <li className="o-accueil__cell" data-tile={tile.id}>
      {tile.to ? (
        <Link className="o-accueil__tile" to={tile.to}>
          {inner}
        </Link>
      ) : (
        <div className="o-accueil__tile" data-static="">
          {inner}
        </div>
      )}
    </li>
  );
}

function StartToggle() {
  const { t } = useTranslation('accueil');
  const [on, setOn] = useState(() => readHomeStart() === 'accueil');
  return (
    <label className="o-accueil__start">
      <input
        type="checkbox"
        className="o-check"
        checked={on}
        onChange={(e) => {
          setOn(e.target.checked);
          writeHomeStart(e.target.checked ? 'accueil' : 'apps');
        }}
      />
      {t('startHere')}
    </label>
  );
}

export function AccueilPage() {
  const { t } = useTranslation('accueil');
  const a = useAction();
  const granted = usePermissions();
  const { apps } = useShellConfig();
  const w = wanted(granted);
  useEffect(() => markAccueilSeen(), []);

  const dash = useOp(accountingDashboard, {}, { enabled: w.dashboard });
  const checks = useOp(checksWaitingAny, {}, { enabled: w.checks });
  const kpis = useOp(purchaseOrdersKpis, {}, { enabled: w.kpis });
  const tenders = useOp(tendersList, TENDERS_INPUT, { enabled: w.tenders });
  const stock = useOp(stockReorder, {}, { enabled: w.stock });
  const sites = useOp(projectsList, SITES_INPUT, { enabled: w.sites });
  const photos = useOp(employeesMissingPhoto, {}, { enabled: w.photos });
  const asked = [w.dashboard && dash, w.checks && checks, w.kpis && kpis, w.tenders && tenders, w.stock && stock, w.sites && sites, w.photos && photos].filter((q) => q !== false);

  const body = () => {
    if (asked.some((q) => q.isPending)) return <Loading rows={4} />;
    const failed = asked.filter((q) => q.isError);
    const s: Sources = {
      // a figure not asked stays undefined even if another screen cached it (no tile)
      dashboard: w.dashboard ? dash.data : undefined,
      checks: w.checks ? checks.data?.length : undefined,
      kpis: w.kpis ? kpis.data : undefined,
      tenders: w.tenders ? tenders.data?.rows : undefined,
      lowStock: w.stock ? stock.data?.length : undefined,
      sites: w.sites ? sites.data?.total : undefined,
      photos: w.photos ? photos.data?.count : undefined,
    };
    const tiles = homeTiles(s, (id) => targetUrl(apps, granted, TARGETS[id]));
    const retry = () => failed.forEach((q) => void q.refetch());
    if (tiles.length === 0 && failed.length > 0) return <ErrorState error={failed[0]!.error} onRetry={retry} />;
    if (tiles.length === 0) return <Empty title={t('empty')} help={t('emptyHelp')} />;
    return (
      <>
        {failed.length > 0 && (
          <p className="o-accueil__partial" role="alert">
            <span>{t('partial')}</span>
            <button type="button" className="o-btn o-btn--secondary o-accueil__retry" onClick={retry}>
              {t('retry')}
            </button>
          </p>
        )}
        <ul className="o-accueil__grid" aria-label={t('tiles')}>
          {tiles.map((tile) => (
            <TileView key={tile.id} tile={tile} />
          ))}
        </ul>
      </>
    );
  };

  return (
    <div className="o-accueil-view">
      <ControlPanel start={<Breadcrumbs crumbs={a.crumbs} />} end={<StartToggle />} />
      <div className="o-content o-accueil">{body()}</div>
    </div>
  );
}
