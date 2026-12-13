// Accueil (owner home, plan 4b Block 4 L3; Ali decision 19): big figure tiles, icon + short word, each opening the
// existing list (Stock bas: the reorder list). Only the ops this person may call are asked (logic.wanted); a null section or a figure not asked
// has no tile (never a 0). Loading: one skeleton; a failed figure: its tile is left out and one line offers
// Réessayer; no tile at all: the empty state. "Ouvrir cette page à la connexion" = a browser screen preference.
// 0742: the owner's notice "Facturation officielle activée" (me.company.invoicingAutoNotice) until he closes it
// (company.ack_invoicing_notice).
import {
  companyAckInvoicingNotice,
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
  stockLotsList,
  stockReorder,
  tendersList,
} from '@erp/contract';
import { lazy, Suspense, useEffect, useState, type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { Link, useNavigate } from 'react-router';
import { usePlan } from '../../plan/context';
import { ProfilePanel } from './ProfilePanel';
import { CostBasisNotice } from './CostBasisNotice';
import { AccueilGuideCard } from '../../onboarding/GuideEntry';
import { AccueilInstallCard } from '../../pwa/InstallCard';
import { FinanceWeekTile } from './FinanceWeekTile';
import { CashForecastTile } from './CashForecastTile';
import { CalcTiles } from './CalcTiles';
import { FitMoney, FitText, fitStyle } from './Fit';
import { NextReceipts } from './NextReceipts';
import { showStubs } from '../../views/replica';
import { useApiClient, useOp } from '../../api/query';
import { useQueryClient } from '@tanstack/react-query';
import { formatMoney, formatNumber0 } from '../../i18n/format';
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
  PlusIcon,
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
/** Papers expiring within 30 days or expired (Pièces de la société, same filters): sorted by expires ASC so row 0 is expired if any are expired (GA-15: 1 call instead of 2). */
const PAPERS_INPUT = { filters: ['expiring', 'expired'] as ('expiring' | 'expired')[], groupBy: null, search: null, sort: { field: 'expires' as const, dir: 'asc' as const }, offset: 0, limit: 1, groupKey: null, folderId: null, tagIds: [], linked: null, docType: null, anyVaultType: false };
/** EPI-005: lots about to expire (30 days) and already expired, sellable places only (0665); only the totals are read. */
const LOTS_EXPIRING_INPUT = { filters: ['expiring'] as ('expiring' | 'expired')[], groupBy: null, search: null, sort: { field: 'expiry' as const, dir: 'asc' as const }, offset: 0, limit: 1, groupKey: null };
const LOTS_EXPIRED_INPUT = { ...LOTS_EXPIRING_INPUT, filters: ['expired'] as ('expiring' | 'expired')[] };

function Line({ line }: { line: TileLine }) {
  const { t } = useTranslation('accueil');
  const text = (() => {
    switch (line.key) {
      case 'bank':
        return t('line.bank');
      case 'bankAsOf':
        return t('line.bankAsOf', { date: line.date ? formatDateValue(line.date) : '' });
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
    <li className="o-accueil__line" data-line={line.key} data-danger={line.danger || undefined} title={text}>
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

/** '2026-11-18T05:00' -> '18/11 05:00' (the server's Casablanca wall clock, never converted here). */
const wall = (local: string) => `${local.slice(8, 10)}/${local.slice(5, 7)} ${local.slice(11, 16)}`;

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
          <span className="o-accueil__buyer">
            {p.object}
            {p.ia && (
              <span className="o-accueil__ia" title={t('line.iaChipTitle')}>
                {t('line.iaChip')}
              </span>
            )}
            {p.readAtLocal && <small className="o-accueil__read">{p.rereadAtLocal ? t('line.rereadAt', { at: wall(p.rereadAtLocal) }) : t('line.readAt', { at: wall(p.readAtLocal) })}</small>}
          </span>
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

function TileView({ tile }: { tile: Tile }) {
  const { t } = useTranslation('accueil');
  const Icon = ICONS[TILE_ICON[tile.id]];
  const title = t(`tile.${tile.id}`);
  if (tile.deadlines && !showStubs())
    return (
      <li className="design-panel design-records" data-tile={tile.id}>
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
          {tile.big.kind === 'money' ? <FitMoney centimes={tile.big.centimes} /> : <FitText text={tile.big.atLeast ? t('atLeast', { count: tile.big.n }) : formatNumber0(tile.big.n)} />}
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

function RecoveryNumberingNotice() {
  const { t } = useTranslation('common');
  return <div className="design-strip o-accueil__invoicing" role="status">{t('errors.recoveryNumberingHold')}</div>;
}

/** 0742: official invoicing switched itself on after the owner's legal details were approved: said once, closed by Compris. */
export function InvoicingAutoNotice({ show }: { show: boolean }) {
  const { t } = useTranslation('accueil');
  const client = useApiClient();
  const queryClient = useQueryClient();
  const { apps } = useShellConfig();
  const granted = usePermissions();
  const [busy, setBusy] = useState(false);
  if (!show) return null;
  const to = targetUrl(apps, granted, { app: 'comptabilite', action: 'parametres' });
  async function close() {
    setBusy(true);
    try {
      await client.callOp(companyAckInvoicingNotice, {});
    } catch {
      // the notice stays; the next visit says it again
    } finally {
      setBusy(false);
      await queryClient.invalidateQueries({ queryKey: [meCompany.name] });
    }
  }
  return (
    <div className="design-strip o-accueil__invoicing" role="status">
      <span>
        <strong>{t('invoicingAuto.title')}</strong>
        {DOT}
        {t('invoicingAuto.body')}
      </span>
      {to && <Link className="o-btn o-btn--secondary" to={to}>{t('invoicingAuto.open')}</Link>}
      <button type="button" className="o-btn o-btn--primary" disabled={busy} onClick={() => void close()}>{t('invoicingAuto.ok')}</button>
    </div>
  );
}

/** The clock and stacked invoices identify the collection task in either language. */
function InvoiceStack() {
  return (
    <svg className="o-home-print" viewBox="0 0 174 136" aria-hidden="true" fill="none" strokeLinejoin="round" strokeLinecap="round">
      <g transform="rotate(-16 78 70)">
        <rect x="33" y="14" width="78" height="98" rx="8" fill="var(--mo-indigo)" stroke="var(--mo-indigo-300)" />
        <path d="M39 35v60" stroke="var(--mo-indigo-300)" strokeWidth="2" />
      </g>
      <g transform="rotate(9 90 68)">
        <path d="M56 14h57l18 18v78a7 7 0 0 1-7 7H56a7 7 0 0 1-7-7V21a7 7 0 0 1 7-7Z" fill="var(--mo-indigo-100)" />
        <path d="M113 14v12q0 6 6 6h12" fill="var(--mo-indigo-300)" />
        <path d="M63 34h17m-17 8h27" stroke="var(--mo-indigo)" strokeWidth="4" />
        <path d="M63 59h28m14 0h11M63 69h23m19 0h11M63 79h34m8 0h11" stroke="var(--mo-indigo-300)" strokeWidth="3" />
        <path d="M63 98h22" stroke="var(--mo-ink)" strokeWidth="4" />
      </g>
      <circle cx="128" cy="97" r="31" fill="var(--mo-ink)" />
      <circle cx="128" cy="97" r="26" fill="var(--mo-indigo)" stroke="var(--mo-indigo-300)" strokeWidth="2" />
      <path d="M128 82v15l11 6" stroke="var(--design-on-ink)" strokeWidth="4" />
      <path d="M146 30l8-9m-4 19 12-1M20 58l-9-5" stroke="var(--mo-indigo-300)" strokeWidth="3" />
    </svg>
  );
}

function Today({ tiles, receipts, hasUrgentAction }: { tiles: Tile[]; receipts: boolean; hasUrgentAction: boolean }) {
  const { t } = useTranslation('accueil');
  const granted = usePermissions();
  const { apps } = useShellConfig();
  const path = (app: string, action: string) => targetUrl(apps, granted, { app, action });
  const quotes = granted.has('sales.manage') && path('ventes', 'devis');
  const stock = granted.has('stock.post') && path('inventaire', 'ajustements');
  const inbox = path('inbox', 'boite');
  const attendance = path('pointage', 'appel');
  const calculator = path('calculateur', 'calculs');
  const purchases = tiles.find(tile => tile.id === 'purchases');
  const waiting = purchases?.big?.kind === 'count' ? purchases.big.n : 0;
  const checks = tiles.find(tile => tile.id === 'check');
  const pending = checks?.big?.kind === 'count' ? checks.big.n : 0;
  const tasks = (waiting > 0 && purchases?.to) || (pending > 0 && checks?.to);
  if (!receipts && !tasks && !quotes && !stock && !inbox && !attendance && !calculator) return null;
  return (
    <section className="o-accueil-today" aria-label={t('today.title')}>
      <header>
        <h2>{t('today.title')}</h2>
        {quotes && <Link className={hasUrgentAction ? 'o-btn o-btn--secondary' : 'o-btn o-btn--primary'} to={quotes + '/new'}><PlusIcon />{t('today.quote')}</Link>}
      </header>
      <div className="o-accueil-today__grid">
        {(receipts || tasks) && (
          <div className="o-accueil-today__tasks">
            {waiting > 0 && purchases?.to && (
              <Link to={purchases.to}><TruckIcon /><strong>{formatNumber0(waiting)}</strong>{t('line.orders', { count: waiting })}</Link>
            )}
            {pending > 0 && checks?.to && (
              <Link to={checks.to}><CheckIcon />{t('line.checks', { count: pending })}{DOT}{t('tile.check')}</Link>
            )}
            {receipts && <NextReceipts to={targetUrl(apps, granted, TARGETS.owed)} />}
          </div>
        )}
        {(stock || inbox || attendance || calculator) && (
          <nav aria-label={t('today.shortcuts')}>
            {stock && <Link to={stock + '/new'} state={{ scope: 'area' }}><LayersIcon />{t('today.stock')}</Link>}
            {inbox && <Link to={inbox}><PaperclipIcon />{t('today.inbox')}</Link>}
            {attendance && <Link to={attendance}><PersonIcon />{t('today.attendance')}</Link>}
            {calculator && <Link to={calculator}><InvoiceIcon />{t('today.calculate')}</Link>}
          </nav>
        )}
      </div>
    </section>
  );
}

export function AccueilPage() {
  const { t } = useTranslation('accueil');
  const { t: shellText } = useTranslation('shell');
  const navigate = useNavigate();
  const a = useAction();
  const granted = usePermissions();
  const { apps } = useShellConfig();
  const w = wanted(granted);
  const dash = useOp(accountingDashboard, {}, { enabled: w.dashboard });
  // Give the headline balance a head start over secondary lists. A slow balance cannot hold those lists up.
  const [startDetails, setStartDetails] = useState(false);
  useEffect(() => {
    if (!w.dashboard || !dash.isPending) return;
    const timer = window.setTimeout(() => setStartDetails(true), 200);
    return () => window.clearTimeout(timer);
  }, [w.dashboard, dash.isPending]);
  const details = showStubs() || !w.dashboard || !dash.isPending || startDetails;
  const company = useOp(meCompany, {}, { enabled: !showStubs() });
  // W2-E PACK-01: "Chantiers en cours" only with the Construction Pack on (off hides Chantiers everywhere)
  const sitesOn = w.sites && (showStubs() || company.data?.constructionPack === true);
  useEffect(() => markAccueilSeen(), []);

  const plan = usePlan();
  const guide = (plan?.isOwner || company.data?.isOwner || granted.has('users.manage')) && (
    <ErrorBoundary fallback={() => null}><AccueilGuideCard /></ErrorBoundary>
  );

  const install = <ErrorBoundary fallback={() => null}><AccueilInstallCard /></ErrorBoundary>;

  const checks = useOp(checksWaitingAny, { includePartnerName: true }, { enabled: w.checks });
  const kpis = useOp(purchaseOrdersKpis, {}, { enabled: w.kpis });
  const tenders = useOp(tendersList, TENDERS_INPUT, { enabled: details && w.tenders });
  // Marchés recommandés: same right as the tender dates (tenders.view), one call (marches_reco.digest). A refusal
  // (e.g. 403 pack_off) only leaves its tile out: it never raises the "Réessayer" line nor the error state.
  const reco = useOp(marchesRecoDigest, {}, { enabled: details && w.tenders });
  const stock = useOp(stockReorder, {}, { enabled: details && w.stock });
  const sites = useOp(projectsList, SITES_INPUT, { enabled: details && sitesOn });
  const photos = useOp(employeesMissingPhoto, {}, { enabled: details && w.photos });
  const activities = useOp(activitiesMySummary, {}, { enabled: details && w.activities });
  const sheets = useOp(attendanceList, SHEETS_INPUT, { enabled: details && w.attendance });
  const requests = useOp(siteRequestsList, REQUESTS_INPUT, { enabled: details && w.requests });
  const papers = useOp(driveDocumentsList, PAPERS_INPUT, { enabled: details && w.papers });
  const lotsExpiring = useOp(stockLotsList, LOTS_EXPIRING_INPUT, { enabled: details && w.expiry });
  const lotsExpired = useOp(stockLotsList, LOTS_EXPIRED_INPUT, { enabled: details && w.expiry });
  const asked = [
    w.dashboard && dash,
    w.checks && checks,
    w.kpis && kpis,
    w.tenders && tenders,
    w.stock && stock,
    sitesOn && sites,
    w.photos && photos,
    w.activities && activities,
    w.attendance && sheets,
    w.requests && requests,
    w.papers && papers,
    w.expiry && lotsExpiring,
    w.expiry && lotsExpired,
  ].filter((q) => q !== false);

  const s: Sources = {
    // a figure not asked stays undefined even if another screen cached it (no tile)
    dashboard: w.dashboard ? dash.data : undefined,
    checks: w.checks ? checks.data?.length : undefined,
    kpis: w.kpis ? kpis.data : undefined,
    tenders: w.tenders ? tenders.data?.rows : undefined,
    reco: w.tenders ? reco.data : undefined,
    lowStock: w.stock ? stock.data?.length : undefined,
    sites: sitesOn ? sites.data?.total : undefined,
    photos: w.photos ? photos.data?.count : undefined,
    activities: w.activities && activities.data ? dueActivities(activities.data) : undefined,
    sheets: w.attendance ? sheets.data?.length : undefined,
    requests: w.requests ? requests.data?.total : undefined,
    papers: w.papers ? papers.data?.total : undefined,
    // PAPERS_INPUT sorts by expires ASC: the first row is 'expired' iff at least one paper is already expired
    papersExpired: w.papers && papers.data ? (papers.data.rows[0]?.expiryState === 'expired' ? 1 : 0) : undefined,
    lotsExpiring: w.expiry ? lotsExpiring.data?.total : undefined,
    lotsExpired: w.expiry ? lotsExpired.data?.total : undefined,
  };
  // G5: in the Mosaid look the red strip says the late invoices; "On vous doit" does not repeat them
  const tiles = homeTiles(s, (id) => targetUrl(apps, granted, TARGETS[id]), { lateInStrip: !showStubs() });
  const urgent = w.dashboard ? urgentStrip(dash.data?.sales) : null;
  // The strip opens collections when available, otherwise just overdue invoices.
  const chase = urgent ? targetUrl(apps, granted, { app: 'comptabilite', action: 'relances' }) : null;
  const urgentTarget = chase ?? (urgent ? targetUrl(apps, granted, { app: 'comptabilite', action: 'factures', query: 'f=overdue' }) : null);
  const today = (
    <>
      <Today tiles={tiles} hasUrgentAction={Boolean(urgentTarget)} receipts={w.dashboard && Boolean(dash.data?.sales) && granted.has('payments.view')} />
      <aside className="design-work-side" aria-label={shellText('profile')}>
        <ProfilePanel canSeeActivities={w.activities} />
        <TalkToSaid card primary={!w.dashboard || !urgentStrip(dash.data?.sales)} />
      </aside>
    </>
  );
  const body = () => {
    const failed = asked.filter((q) => q.isError);
    const headlineTiles = tiles.filter((tile) => tile.big).slice(0, 4);
    const retry = () => failed.forEach((q) => void q.refetch());
    const pending = asked.some((q) => q.isPending) || (w.tenders && reco.isPending);
    if (!tiles.length && pending) return <Loading rows={4} />;
    if (tiles.length === 0 && failed.length > 0) return <ErrorState error={failed[0]!.error} onRetry={retry} />;
    if (tiles.length === 0) return <Empty title={t('empty')} help={t('emptyHelp')} action={{ label: shellText('apps'), onClick: () => void navigate('/apps') }} />;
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
        {showStubs() ? (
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
            {today}
            {granted.has('sales.view') && (
              <Suspense fallback={<Loading rows={3} />}>
                <SalesPanel />
              </Suspense>
            )}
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

  return (
    <div className="o-accueil-view">
      {showStubs() && <ControlPanel start={<Breadcrumbs crumbs={a.crumbs} />} end={<StartToggle />} />}
      <div className="o-content o-accueil">
        {!showStubs() && <h1 className="o-home-title">{t('bureau.overview')}</h1>}
        {showStubs() ? (
          <>
            <TalkToSaid />
            {guide}
            {install}
            <ErrorBoundary fallback={() => null}>
              <FinanceWeekTile />
            </ErrorBoundary>
            <ErrorBoundary fallback={() => null}>
              <CashForecastTile />
            </ErrorBoundary>
            <ErrorBoundary fallback={() => null}>
              <CalcTiles />
            </ErrorBoundary>
            {body()}
          </>
        ) : (
          <div className="design-workspace o-bureau-home">
            <div className="design-work-main">
              {company.data?.isOwner === true && company.data.recoveryNumberingHold && <RecoveryNumberingNotice />}
              <InvoicingAutoNotice show={company.data?.invoicingAutoNotice === true} />
              {guide}
              {install}
              {urgent && (
                <div className="design-strip" data-urgent="">
                  <InvoiceStack />
                  <div className="o-bureau-priority">
                    <span>{t('bureau.priority')}</span>
                    <h2>{t('urgent', { count: urgent.count })}</h2>
                  </div>
                  <strong className="o-bureau-due" style={fitStyle(formatMoney(urgent.centimes))}>
                    <Money centimes={urgent.centimes} />
                  </strong>
                  {urgentTarget && (
                    <Link className="o-btn o-btn--primary" to={urgentTarget}>
                      {chase ? t('chaseOverdue') : t('reviewOverdue')}
                      <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                        <path d="M4 12h16m-7-7 7 7-7 7" />
                      </svg>
                    </Link>
                  )}
                </div>
              )}
              {!tiles.length && today}
              <CostBasisNotice company={company.data} settingsPath={targetUrl(apps, granted, { app: 'comptabilite', action: 'parametres' })} />
              <ErrorBoundary fallback={() => null}>
                <FinanceWeekTile />
              </ErrorBoundary>
              <ErrorBoundary fallback={() => null}>
                <CashForecastTile />
              </ErrorBoundary>
              <ErrorBoundary fallback={() => null}>
                <CalcTiles />
              </ErrorBoundary>
              {body()}
            </div>
          </div>
        )}
        {!showStubs() && <StartToggle />}
      </div>
    </div>
  );
}
