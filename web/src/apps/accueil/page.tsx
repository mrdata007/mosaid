// Accueil (owner home, plan 4b Block 4 L3; Ali decision 19): big figure tiles, icon + short word, each opening the
// existing list (Stock bas: the reorder list). Only the ops this person may call are asked (logic.wanted); a null section or a figure not asked
// has no tile (never a 0). Loading: one skeleton; a failed figure: its tile is left out and one line offers
// Réessayer; no tile at all: the empty state. "Ouvrir cette page à la connexion" = a browser screen preference.
import {
  meCompany,
  accountingDashboard,
  activitiesMySummary,
  attendanceList,
  driveDocumentsList,
  employeesMissingPhoto,
  marchesRecoDigest,
  projectsList,
  purchaseOrdersKpis,
  siteRequestsList,
  stockReorder,
  tendersList,
  type OpDef,
  type OpInput,
} from '@erp/contract';
import { lazy, Suspense, useEffect, useState, type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { Link } from 'react-router';
import { usePlan } from '../../plan/context';
import { ProfilePanel } from './ProfilePanel';
import { AccueilGuideCard } from '../../onboarding/GuideEntry';
import { showStubs } from '../../views/replica';
import { useQueryClient } from '@tanstack/react-query';
import { useOp, opKey, queryAccessRefused } from '../../api/query';
import { formatNumber0 } from '../../i18n/format';
import { Money } from '../../i18n/Money';
import { Breadcrumbs, useAction } from '../../shell/ActionPage';
import { usePermissions, useShellConfig } from '../../shell/context';
import { ControlPanel } from '../../views/ControlPanel';
import {
  BuildingIcon,
  CheckIcon,
  ClockIcon,
  InOutIcon,
  InvoiceIcon,
  LayersIcon,
  PaperclipIcon,
  PersonIcon,
  StackIcon,
  StarIcon,
  TruckIcon,
} from '../../views/icons';
import { formatDateValue } from '../../views/list/widgets';
import { Empty, ErrorBoundary, ErrorState, Loading } from '../../views/states/states';
import { TalkToSaid } from '../../voice-chat/TalkToSaid';
import { checksWaitingAny } from '../verification/logic';
import {
  dueActivities,
  homeTiles,
  SHEETS_CAP,
  markAccueilSeen,
  readHomeStart,
  TARGETS,
  targetUrl,
  TILE_ICON,
  urgentStrip,
  wanted,
  writeHomeStart,
  type Deadline,
  type Pick,
  type Sources,
  type Tile,
  type TileIcon,
  type TileLine,
} from './logic';
import { PersonalBoards } from './Boards';
import { eligibleTiles, type Board, type Slot } from './layout';
import './accueil.css';

const SalesPanel = lazy(() => import('./SalesPanel').then((m) => ({ default: m.SalesPanel })));

const ICONS: Record<TileIcon, (p: { className?: string }) => ReactNode> = {
  invoice: InvoiceIcon,
  bill: InOutIcon,
  cash: StackIcon,
  check: CheckIcon,
  clock: ClockIcon,
  star: StarIcon,
  truck: TruckIcon,
  layers: LayersIcon,
  building: BuildingIcon,
  person: PersonIcon,
  paperclip: PaperclipIcon,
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
/** Signed sheets waiting for validation: the same call as Pointage › À valider (one cache). At most 200 come back. */
const SHEETS_INPUT = { projectId: null, statuses: ['signe' as const], from: null, to: null, limit: SHEETS_CAP };
/** Material requests still 'demande': the list's total only. */
const REQUESTS_INPUT = { filters: ['demande'] as 'demande'[], groupBy: null, search: null, sort: { field: 'date' as const, dir: 'desc' as const }, offset: 0, limit: 1, groupKey: null, projectId: null };
/** Papers expiring within 30 days or expired (Pièces de la société, same filters): the total only. */
const PAPERS_INPUT = { filters: ['expiring', 'expired'] as ('expiring' | 'expired')[], groupBy: null, search: null, sort: { field: 'expires' as const, dir: 'asc' as const }, offset: 0, limit: 1, groupKey: null, folderId: null, tagIds: [], linked: null, docType: null, anyVaultType: false };
/** The same papers, already expired only: the tile's red. */
const EXPIRED_INPUT = { ...PAPERS_INPUT, filters: ['expired'] as ('expiring' | 'expired')[] };

function Line({ line }: { line: TileLine }) {
  const { t } = useTranslation('accueil');
  const text = (() => {
    switch (line.key) {
      case 'bank':
        return t('line.bank', { date: line.date ? formatDateValue(line.date) : '' });
      case 'cashRegisters':
        return t('line.cashRegisters');
      case 'cautions':
        return t('line.cautions');
      case 'cautionsBlocked':
        return t('line.cautionsBlocked');
      case 'setProfile':
        return t('line.setProfile');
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
          {line.ceilingCentimes !== undefined && (
            <>
              <span aria-hidden="true">{SLASH}</span>
              <Money centimes={line.ceilingCentimes} />
            </>
          )}
        </span>
      )}
    </li>
  );
}

const SLASH = ' / ';
const DOT = ' · ';

/** Marchés recommandés: the picks of the week, J-n · score · object. */
function Picks({ picks }: { picks: Pick[] }) {
  const { t } = useTranslation('accueil');
  if (picks.length === 0) return <span className="o-accueil__none">{t('line.noPick')}</span>;
  return (
    <ul className="o-accueil__dates" data-picks="">
      {picks.map((p) => (
        <li key={p.id} className="o-accueil__date">
          {p.daysLeft !== null && p.daysLeft >= 0 ? <Chip d={{ id: p.id, reference: '', buyerName: '', daysLeft: p.daysLeft, chip: p.chip }} /> : <span />}
          <span className="o-accueil__ref">{t('line.score', { score: p.score })}</span>
          <span className="o-accueil__buyer">{p.object}</span>
        </li>
      ))}
    </ul>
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

function TileView({ tile, size }: { tile: Tile; size?: Slot['size'] }) {
  const { t } = useTranslation('accueil');
  const Icon = ICONS[TILE_ICON[tile.id]];
  const title = t(`tile.${tile.id}`);
  if (tile.deadlines && !showStubs())
    return (
      <li className="design-panel design-records" data-tile={tile.id} data-size={size}>
        <header>
          <h2>{title}</h2>
          {tile.to && <Link to={tile.to}>{t('seeAll')}</Link>}
        </header>
        {tile.deadlines.length ? (
          <div className="design-records-scroll">
            <table>
              <thead>
                <tr>
                  <th>{t('reference')}</th>
                  <th>{t('buyer')}</th>
                  <th>{t('deadline')}</th>
                </tr>
              </thead>
              <tbody>
                {tile.deadlines.map((d) => (
                  <tr key={d.id}>
                    <th scope="row">
                      <Link to={'/a/marches/appels-offres/' + d.id}>
                        <bdi>{d.reference}</bdi>
                      </Link>
                    </th>
                    <td>{d.buyerName}</td>
                    <td>
                      <Chip d={d} />
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        ) : (
          <p>{t('line.noDeadline')}</p>
        )}
      </li>
    );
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
          {tile.big.kind === 'money' ? <Money centimes={tile.big.centimes} /> : tile.big.atLeast ? t('atLeast', { count: tile.big.n }) : <bdi dir="ltr">{formatNumber0(tile.big.n)}</bdi>}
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
                <span className="o-accueil__ref"><bdi dir="ltr">{d.reference}</bdi></span>
                <span className="o-accueil__buyer">{d.buyerName}</span>
              </li>
            ))}
          </ul>
        ))}
      {tile.picks && <Picks picks={tile.picks} />}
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
    <li className="o-accueil__cell" data-tile={tile.id} data-size={size}>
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

function useHomeOp<T extends OpDef>(op: T, input: OpInput<T>, options: { enabled: boolean }) {
  const client = useQueryClient();
  const query = useOp(op, input, options);
  const refused = queryAccessRefused(client, opKey(op, input));
  return {
    refused, data: refused ? undefined : query.data,
    isPending: query.isPending, isError: query.isError, error: query.error, refetch: query.refetch,
  };
}

export function AccueilPage() {
  const { t } = useTranslation('accueil');
  const { t: shellText } = useTranslation('shell');
  const a = useAction();
  const granted = usePermissions();
  const { apps } = useShellConfig();
  const w = wanted(granted);
  const dash = useHomeOp(accountingDashboard, {}, { enabled: w.dashboard });
  // Give the headline balance a head start over secondary lists. A slow balance cannot hold those lists up.
  const [startDetails, setStartDetails] = useState(false);
  useEffect(() => {
    if (!w.dashboard || !dash.isPending) return;
    const timer = window.setTimeout(() => setStartDetails(true), 200);
    return () => window.clearTimeout(timer);
  }, [w.dashboard, dash.isPending]);
  const details = showStubs() || !w.dashboard || !dash.isPending || startDetails;
  const company = useHomeOp(meCompany, {}, { enabled: !showStubs() });
  useEffect(() => markAccueilSeen(), []);

  const plan = usePlan();
  const guide = (plan?.isOwner || company.data?.isOwner || granted.has('users.manage')) && (
    <ErrorBoundary fallback={() => null}><AccueilGuideCard /></ErrorBoundary>
  );

  const checks = useHomeOp(checksWaitingAny, { includePartnerName: true }, { enabled: w.checks });
  const kpis = useHomeOp(purchaseOrdersKpis, {}, { enabled: w.kpis });
  const tenders = useHomeOp(tendersList, TENDERS_INPUT, { enabled: details && w.tenders });
  // Marchés recommandés: same right as the tender dates (tenders.view), one call (marches_reco.digest). A refusal
  // (e.g. 403 pack_off) only leaves its tile out: it never raises the "Réessayer" line nor the error state.
  const reco = useHomeOp(marchesRecoDigest, {}, { enabled: details && w.tenders });
  const stock = useHomeOp(stockReorder, {}, { enabled: details && w.stock });
  const sites = useHomeOp(projectsList, SITES_INPUT, { enabled: details && w.sites });
  const photos = useHomeOp(employeesMissingPhoto, {}, { enabled: details && w.photos });
  const activities = useHomeOp(activitiesMySummary, {}, { enabled: details && w.activities });
  const sheets = useHomeOp(attendanceList, SHEETS_INPUT, { enabled: details && w.attendance });
  const requests = useHomeOp(siteRequestsList, REQUESTS_INPUT, { enabled: details && w.requests });
  const papers = useHomeOp(driveDocumentsList, PAPERS_INPUT, { enabled: details && w.papers });
  // red only when one is already expired (its own total); "expiring" alone stays neutral
  const expired = useHomeOp(driveDocumentsList, EXPIRED_INPUT, { enabled: details && w.papers });
  const asked = [
    w.dashboard && dash,
    w.checks && checks,
    w.kpis && kpis,
    w.tenders && tenders,
    w.stock && stock,
    w.sites && sites,
    w.photos && photos,
    w.activities && activities,
    w.attendance && sheets,
    w.requests && requests,
    w.papers && papers,
    w.papers && expired,
  ].filter((q) => q !== false);

  const to = (id: Tile['id']) => targetUrl(apps, granted, TARGETS[id]);
  const refused: Record<Tile['id'], boolean> = {
    owed: dash.refused || dash.data?.sales === null,
    owe: dash.refused || (!!dash.data && !dash.data.bills?.unpaid),
    cash: dash.refused || dash.data?.cash === null,
    check: checks.refused, purchases: kpis.refused, tenders: tenders.refused, reco: reco.refused,
    stock: stock.refused, sites: sites.refused, photos: photos.refused, activities: activities.refused,
    attendance: sheets.refused, requests: requests.refused, papers: papers.refused || expired.refused,
  };
  const eligible = eligibleTiles(granted,to).filter(id => !refused[id]);

  const failed = asked.filter((q) => q.isError);
  const s: Sources = {
    // a figure not asked stays undefined even if another screen cached it (no tile)
    dashboard: w.dashboard ? dash.data : undefined,
    checks: w.checks ? checks.data?.length : undefined,
    kpis: w.kpis ? kpis.data : undefined,
    tenders: w.tenders ? tenders.data?.rows : undefined,
    reco: w.tenders ? reco.data : undefined,
    lowStock: w.stock ? stock.data?.length : undefined,
    sites: w.sites ? sites.data?.total : undefined,
    photos: w.photos ? photos.data?.count : undefined,
    activities: w.activities && activities.data ? dueActivities(activities.data) : undefined,
    sheets: w.attendance ? sheets.data?.length : undefined,
    requests: w.requests ? requests.data?.total : undefined,
    papers: w.papers ? papers.data?.total : undefined,
    papersExpired: w.papers ? expired.data?.total : undefined,
  };
  const available = homeTiles(s, to).filter(tile => eligible.includes(tile.id));
  const salesPanel = !showStubs() && granted.has('sales.view') ? <Suspense fallback={<Loading rows={3}/>}><SalesPanel/></Suspense> : null;
  const preview = (id: Tile['id']) => {
    const tile = available.find(item => item.id === id);
    const Icon = ICONS[TILE_ICON[id]];
    return <div className="board-preview"><span aria-hidden="true"><Icon/></span><strong>{t(`tile.${id}`)}</strong>
      {tile?.big && <span className="o-accueil__big">{tile.big.kind === 'money' ? <Money centimes={tile.big.centimes}/> : tile.big.atLeast ? t('atLeast',{count:tile.big.n}) : <bdi dir="ltr">{formatNumber0(tile.big.n)}</bdi>}</span>}
      {tile?.picks && <Picks picks={tile.picks}/>}
      {tile?.deadlines && <ul className="o-accueil__dates">{tile.deadlines.map(d => <li key={d.id}><Chip d={d}/><bdi>{d.reference}</bdi></li>)}</ul>}
    </div>;
  };
  const body = (board?: Board) => {
    const custom = board && !board.defaultPresentation ? board : undefined;
    if (custom?.layout.length === 0) return <><Empty title={t('board.empty')} help={t('board.emptyHelp')} />{salesPanel}</>;
    const tiles = custom ? custom.layout.flatMap(slot => available.filter(tile => tile.id === slot.tile)) : available;
    const headlineTiles = tiles.filter((tile) => tile.big).slice(0, 4);
    const retry = () => failed.forEach((q) => void q.refetch());
    const pending = asked.some((q) => q.isPending) || (w.tenders && reco.isPending);
    if (!tiles.length && pending) return <Loading rows={4} />;
    if (tiles.length === 0 && failed.length > 0) return <ErrorState error={failed[0]!.error} onRetry={retry} />;
    if (tiles.length === 0) return !custom ? <Empty title={t('empty')} help={t('emptyHelp')} /> : <><Empty title={t('board.empty')} help={t('board.emptyHelp')} />{salesPanel}</>;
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
        {custom ? <>
          <ul className="o-accueil__grid board-grid" aria-busy={pending} aria-label={t('tiles')}>{tiles.map(tile =>
            <TileView key={tile.id} tile={tile} size={custom.layout.find(slot => slot.tile === tile.id)?.size}/>
          )}</ul>
          {salesPanel}
        </> : showStubs() ? (
          <ul className="o-accueil__grid" aria-busy={pending} aria-label={t('tiles')}>
            {tiles.map((tile) => (
              <TileView key={tile.id} tile={tile} />
            ))}
          </ul>
        ) : (
          <>
            <ul className="o-accueil__grid design-metrics" aria-busy={pending} aria-label={t('tiles')}>
              {headlineTiles.map((tile) => (
                <TileView key={tile.id} tile={tile} />
              ))}
            </ul>
            {salesPanel}
            <ul className="o-accueil__grid design-other-tiles" aria-label={t('moreFigures')}>
              {tiles
                .filter((tile) => !headlineTiles.includes(tile))
                .map((tile) => (
                  <TileView key={tile.id} tile={tile} />
                ))}
            </ul>
          </>
        )}
      </>
    );
  };

  const urgent = eligible.includes('owed') ? urgentStrip(dash.data?.sales) : null;
  function workspace(controls: ReactNode, panel: ReactNode) {
    if (showStubs()) return <><TalkToSaid />{guide}{controls}{panel}</>;
    return (
      <div className="design-workspace">
        {controls}
        <div className="design-work-main">
          {guide}
          {(() => {
            const to = urgent ? targetUrl(apps, granted, { app: 'comptabilite', action: 'factures', query: 'f=overdue' }) : null;
            if (urgent) {
              const text = (
                <span>
                  {t('urgent', { count: urgent.count })}
                  {DOT}
                  <Money centimes={urgent.centimes} />
                </span>
              );
              return (
                <div className="design-strip" data-urgent="">
                  {text}
                  {to && <Link className="o-btn o-btn--primary" to={to}>{t('reviewOverdue')}</Link>}
                </div>
              );
            }
            return null; // Ali 2026-11-22: no greeting line, the strip only shows something urgent
          })()}
          {panel}
        </div>
        <aside className="design-work-side" aria-label={shellText('profile')}>
          <ProfilePanel canSeeActivities={w.activities} />
          <TalkToSaid card primary={!urgent} />
          {eligible.includes('owed') && dash.data?.sales && (
            <section className="design-panel design-summary">
              <h2>{t('receivables')}</h2>
              <strong>
                <Money centimes={dash.data.sales.unpaid.centimes} />
              </strong>
              <p>{t('line.invoices', { count: dash.data.sales.unpaid.count })}</p>
              <div>
                {(['overdue', 'current'] as const).map((key) => {
                  const sales = dash.data!.sales!;
                  const amount = key === 'overdue' ? sales.overdue.centimes : Math.max(0, sales.unpaid.centimes - sales.overdue.centimes);
                  return (
                    <div className="design-track" key={key}>
                      <label>
                        <span>{t(key)}</span>
                        <Money centimes={amount} />
                        <progress max={Math.max(1, sales.unpaid.centimes)} value={Math.max(0, amount)} />
                      </label>
                    </div>
                  );
                })}
              </div>
            </section>
          )}
        </aside>
      </div>
    );
  }
  return (
    <div className="o-accueil-view">
      {showStubs() && <ControlPanel start={<Breadcrumbs crumbs={a.crumbs} />} end={<StartToggle />} />}
      <div className="o-content o-accueil">
        {!showStubs() && company.isPending ? workspace(null, body()) : (
          <PersonalBoards key={company.data?.id} eligible={eligible} preview={preview} salesPanel={salesPanel}
            workspace={workspace} fallback={body}>
            {body}
          </PersonalBoards>
        )}
        {!showStubs() && <StartToggle />}
      </div>
    </div>
  );
}
