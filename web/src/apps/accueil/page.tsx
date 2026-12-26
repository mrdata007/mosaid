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
import { UpcomingPanel } from './ProfilePanel';
import { HomeCard } from './HomeCard';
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
import { FinanceName } from '../../shell/FinanceName';
import { firstAction, grantsApp } from '../registry';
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
  type TileId,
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
                        <bdi dir="ltr">{d.reference}</bdi>
                      </Link>
                    </th>
                    <td title={d.buyerName}>{d.buyerName}</td>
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
      <button type="button" className="o-btn o-btn--secondary" disabled={busy} onClick={() => void close()}>{t('invoicingAuto.ok')}</button>
    </div>
  );
}

/** The waiting things of "Aujourd'hui" (number first); the others are the money row or "Autres chiffres". */
const TASK_IDS: readonly TileId[] = ['check', 'activities', 'attendance', 'requests', 'papers', 'purchases', 'stock', 'expiry', 'photos'];
/** A late line short enough for the card ("1 en retard"); the others stay behind the tile's own list. */
/** The state lines a waiting card says under its noun (red only when late or expired); the other lines only repeat the noun. */
const TASK_LINES: readonly TileLine['key'][] = ['orders', 'late', 'activitiesOverdue', 'activitiesToday', 'lotsExpired', 'lotsExpiring'];

const count = (tile: Tile) => (tile.big?.kind === 'count' ? tile.big.n : 0);
const bigCount = (tile: Tile, atLeast: (n: number) => string) =>
  tile.big?.kind === 'count' ? (tile.big.atLeast ? atLeast(tile.big.n) : formatNumber0(tile.big.n)) : '';
const tileIcon = (id: TileId) => {
  const Icon = ICONS[TILE_ICON[id]];
  return <Icon />;
};

function LineList({ lines }: { lines: TileLine[] }) {
  return (
    <ul className="o-accueil__lines">
      {lines.map((l) => (
        <Line key={l.key} line={l} />
      ))}
    </ul>
  );
}

/** Money row: Trésorerie, Créances clients, Dettes fournisseurs (Prochains encaissements is NextReceipts). A figure at 0
 * with no document behind it has no card (a new company does not see a wall of 0,00 DH). */
function MoneyCard({ tile }: { tile: Tile }) {
  const { t } = useTranslation('accueil');
  const centimes = tile.big?.kind === 'money' ? tile.big.centimes : 0;
  const docs = tile.lines.find((l) => l.key === 'invoices' || l.key === 'bills')?.count ?? 0;
  const late = tile.lines.find((l) => l.key === 'late');
  if (tile.id === 'cash') {
    const bank = tile.lines.some((l) => l.key === 'bank');
    if (centimes === 0 && !bank) return null;
    const first = tile.lines[0]!;
    return (
      <HomeCard
        id="cash"
        kind="figure"
        icon={tileIcon('cash')}
        title={t('tile.cash')}
        big={<FitMoney centimes={centimes} />}
        sub={<span data-line={first.key}>{first.key === 'bankAsOf' ? t('line.bankAsOf', { date: first.date ? formatDateValue(first.date) : '' }) : t('figure.bankMissing')}</span>}
        to={tile.to}
        hint={tile.lines.length > 1 ? <LineList lines={tile.lines.filter((l) => l.key !== first.key)} /> : undefined}
      />
    );
  }
  if (centimes === 0 && docs === 0) return null;
  return (
    <HomeCard
      id={tile.id}
      kind="figure"
      icon={tileIcon(tile.id)}
      title={t(`tile.${tile.id}`)}
      big={<FitMoney centimes={centimes} />}
      sub={late ? t('line.late', { count: late.count ?? 0 }) : tile.id === 'owed' ? t('line.invoices', { count: docs }) : t('figure.bills', { count: docs })}
      subDanger={Boolean(late)}
      to={tile.to}
      hint={late || tile.id === 'owe' ? <LineList lines={tile.lines} /> : undefined}
    />
  );
}

function TaskCard({ tile }: { tile: Tile }) {
  const { t } = useTranslation('accueil');
  // papers: one read says whether at least one paper has already expired (the tile is then red)
  const lines: { key: string; text: string; danger: boolean }[] =
    tile.id === 'papers'
      ? [{ key: 'papers', text: t(tile.danger ? 'line.papersExpired' : 'line.papersSoon'), danger: Boolean(tile.danger) }]
      : tile.lines
          .filter((l) => TASK_LINES.includes(l.key))
          .map((l) => ({ key: l.key, text: t(`line.${l.key}`, { count: l.count ?? 0 }), danger: Boolean(l.danger) }));
  return (
    <HomeCard
      id={tile.id}
      kind="task"
      icon={tileIcon(tile.id)}
      title={t(`tile.${tile.id}`)}
      big={<FitText text={bigCount(tile, (n) => t('atLeast', { count: n }))} />}
      sub={
        lines.length > 0
          ? lines.map((l) => (
              <span key={l.key} className="o-home-card__line" data-line={l.key} data-danger={l.danger || undefined}>
                {l.text}
              </span>
            ))
          : undefined
      }
      danger={tile.danger}
      to={tile.to}
    />
  );
}

/** Marchés : prochaines dates. A list, not a table: on a phone the reference sits over the buyer (never cut mid-word). */
function TendersPanel({ tile }: { tile: Tile }) {
  const { t } = useTranslation('accueil');
  return (
    <section className="o-home-panel o-home-dates" data-tile="tenders" aria-label={t('tile.tenders')}>
      <header>
        <h3>{t('tile.tenders')}</h3>
        {tile.to && (
          <Link className="o-home-link" to={tile.to}>
            {t('seeAll')}
          </Link>
        )}
      </header>
      {tile.deadlines?.length ? (
        <ul>
          {tile.deadlines.map((d) => (
            <li key={d.id}>
              <Link className="o-accueil__ref" to={'/a/marches/appels-offres/' + d.id}>
                <bdi dir="ltr">{d.reference}</bdi>
              </Link>
              <span className="o-accueil__buyer">{d.buyerName}</span>
              <Chip d={d} />
            </li>
          ))}
        </ul>
      ) : (
        <p className="o-accueil__none">{t('line.noDeadline')}</p>
      )}
    </section>
  );
}

/** Marchés recommandés: the number and one line; the picks and the other lines behind the "i". */
function RecoCard({ tile }: { tile: Tile }) {
  const { t } = useTranslation('accueil');
  const [first, ...rest] = tile.lines;
  const firstText = first ? <Line line={first} /> : undefined;
  return (
    <HomeCard
      id="reco"
      kind="stat"
      icon={tileIcon('reco')}
      title={t('tile.reco')}
      big={tile.big ? <FitText text={bigCount(tile, (n) => t('atLeast', { count: n }))} /> : null}
      sub={firstText && <ul className="o-accueil__lines">{firstText}</ul>}
      to={tile.to}
      hint={
        (tile.picks?.length || rest.length) && tile.big ? (
          <>
            {tile.picks && <Picks picks={tile.picks} />}
            {rest.length > 0 && <LineList lines={rest} />}
          </>
        ) : undefined
      }
    />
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
  useEffect(() => {
    markAccueilSeen();
  }, []);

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
  // G5: in the Mosaid look the red strip says the late invoices; "Créances clients" does not repeat them
  const tiles = homeTiles(s, (id) => targetUrl(apps, granted, TARGETS[id]), { lateInStrip: !showStubs() });
  const urgent = w.dashboard ? urgentStrip(dash.data?.sales) : null;
  // The strip opens collections when available, otherwise just overdue invoices.
  const chase = urgent ? targetUrl(apps, granted, { app: 'comptabilite', action: 'relances' }) : null;
  const urgentTarget = chase ?? (urgent ? targetUrl(apps, granted, { app: 'comptabilite', action: 'factures', query: 'f=overdue' }) : null);
  const financeApp = apps.find(app => app.id === 'finance');
  const finance = financeApp && grantsApp(granted, financeApp) ? firstAction(financeApp, granted) : null;
  const receipts = w.dashboard && Boolean(dash.data?.sales) && granted.has('payments.view');
  const path = (app: string, action: string) => targetUrl(apps, granted, { app, action });
  const quotes = granted.has('sales.manage') && path('ventes', 'devis');

  // Stubs (replica gates): the old page, unchanged.
  const stubBody = () => {
    const failed = asked.filter((q) => q.isError);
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
        <ul className="o-accueil__grid" aria-busy={pending} aria-label={t('tiles')}>
          {tiles.map((tile) => (
            <TileView key={tile.id} tile={tile} />
          ))}
        </ul>
      </>
    );
  };

  // 2026-12-17, option A "Aujourd'hui d'abord": money row, Aujourd'hui (late invoices + waiting cards), Raccourcis,
  // Autres chiffres. Every block shows only what this person may see; no figure appears twice on the page.
  const body = () => {
    const failed = asked.filter((q) => q.isError);
    const retry = () => failed.forEach((q) => void q.refetch());
    const pending = asked.some((q) => q.isPending) || (w.tenders && reco.isPending);
    const byId = (id: TileId) => tiles.find((tile) => tile.id === id);
    const money = (['cash', 'owed', 'owe'] as const).map(byId).filter((tile): tile is Tile => Boolean(tile));
    const tasks = TASK_IDS.map(byId).filter((tile): tile is Tile => Boolean(tile) && count(tile!) > 0);
    const tenderTile = byId('tenders');
    const recoTile = byId('reco');
    const sitesTile = byId('sites');
    const stockPath = granted.has('stock.post') && path('inventaire', 'ajustements');
    const inbox = path('inbox', 'boite');
    const attendance = path('pointage', 'appel');
    const calculator = path('calculateur', 'calculs');
    const pills = [
      stockPath && <Link key="stock" className="o-home-pill" to={stockPath + '/new'} state={{ scope: 'area' }}><LayersIcon />{t('today.stock')}</Link>,
      inbox && <Link key="inbox" className="o-home-pill" to={inbox}><PaperclipIcon />{t('today.inbox')}</Link>,
      attendance && <Link key="attendance" className="o-home-pill" to={attendance}><PersonIcon />{t('today.attendance')}</Link>,
      calculator && <Link key="calculate" className="o-home-pill" to={calculator}><InvoiceIcon />{t('today.calculate')}</Link>,
      finance && <Link key="finance" className="o-home-pill" to={`/a/finance/${finance}`}><StackIcon /><FinanceName /></Link>,
    ].filter(Boolean);
    const more = granted.has('sales.view') || tenderTile || recoTile || (sitesTile && count(sitesTile) > 0) || granted.has('calc.use') || w.activities;
    if (!tiles.length && pending) return <Loading rows={4} />;
    if (tiles.length === 0 && failed.length > 0) return <ErrorState error={failed[0]!.error} onRetry={retry} />;
    if (tiles.length === 0 && pills.length === 0 && !more) return <Empty title={t('empty')} help={t('emptyHelp')} action={{ label: shellText('apps'), onClick: () => void navigate('/apps') }} />;
    const waiting = tasks.length + (urgent ? 1 : 0);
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
        {(money.length > 0 || receipts) && (
          <ul className="o-accueil__grid o-home__money" aria-busy={pending} aria-label={t('tiles')}>
            {money.map((tile) => (
              <MoneyCard key={tile.id} tile={tile} />
            ))}
            {receipts && <NextReceipts to={targetUrl(apps, granted, TARGETS.owed)} />}
          </ul>
        )}
        <div className="o-home__money-extra">
          <ErrorBoundary fallback={() => null}>
            <FinanceWeekTile />
          </ErrorBoundary>
          <ErrorBoundary fallback={() => null}>
            <CashForecastTile />
          </ErrorBoundary>
        </div>

        <section className="o-home__today" aria-labelledby="o-home-today">
          <header className="o-home__sechead">
            <h2 id="o-home-today">{t('today.title')}</h2>
            {waiting > 0 && <span className="o-home__count" aria-label={t('home.waiting', { count: waiting })}>{formatNumber0(waiting)}</span>}
          </header>
          {urgent && (
            <div className="design-strip o-home__late" data-urgent="">
              <span className="o-home-card__icon" aria-hidden="true"><InvoiceIcon /></span>
              <div className="o-bureau-priority">
                <span>{t('bureau.priority')}</span>
                <h3>{t('urgent', { count: urgent.count })}</h3>
              </div>
              <strong className="o-bureau-due" style={fitStyle(formatMoney(urgent.centimes))}>
                <Money centimes={urgent.centimes} />
              </strong>
              {urgentTarget && (
                <Link className="o-btn o-btn--secondary" to={urgentTarget}>
                  {chase ? t('chaseOverdue') : t('reviewOverdue')}
                </Link>
              )}
            </div>
          )}
          {tasks.length > 0 ? (
            <ul className="o-accueil__grid o-home__tasks" aria-label={t('today.title')}>
              {tasks.map((tile) => (
                <TaskCard key={tile.id} tile={tile} />
              ))}
            </ul>
          ) : (
            !urgent && !pending && <p className="o-home__none">{t('home.nothing')}</p>
          )}
        </section>

        {/* the voice pill draws nothing when voice is off: an empty row hides the whole block (CSS :empty) */}
        <section className="o-home__shortcuts" aria-labelledby="o-home-shortcuts">
          <h2 id="o-home-shortcuts">{t('today.shortcuts')}</h2>
          <nav className="o-home__pills" aria-label={t('today.shortcuts')}>
            {pills}
            <TalkToSaid primary={false} />
          </nav>
        </section>

        {more && (
          <section className="o-home__more" aria-labelledby="o-home-more">
            <h2 id="o-home-more">{t('moreFigures')}</h2>
            {(granted.has('sales.view') || tenderTile) && (
              <div className="o-home__pair">
                {granted.has('sales.view') && (
                  <Suspense fallback={<Loading rows={3} />}>
                    <SalesPanel />
                  </Suspense>
                )}
                {tenderTile && <TendersPanel tile={tenderTile} />}
              </div>
            )}
            <div className="o-home__trio">
              <ErrorBoundary fallback={() => null}>
                <CalcTiles />
              </ErrorBoundary>
              {(sitesTile && count(sitesTile) > 0) || recoTile ? (
                <ul className="o-accueil__grid o-home__stats" aria-label={t('moreFigures')}>
                  {sitesTile && count(sitesTile) > 0 && (
                    <HomeCard id="sites" kind="stat" icon={tileIcon('sites')} title={t('tile.sites')} big={<FitText text={bigCount(sitesTile, (n) => t('atLeast', { count: n }))} />} to={sitesTile.to} />
                  )}
                  {recoTile && <RecoCard tile={recoTile} />}
                </ul>
              ) : null}
            </div>
            {w.activities && <UpcomingPanel />}
          </section>
        )}
      </>
    );
  };

  return (
    <div className="o-accueil-view">
      {showStubs() && <ControlPanel start={<Breadcrumbs crumbs={a.crumbs} />} end={<StartToggle />} />}
      <div className="o-content o-accueil">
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
            {stubBody()}
          </>
        ) : (
          <div className="o-homepage">
            <header className="o-home__head">
              <h1 className="o-home-title">{t('bureau.overview')}</h1>
              {quotes && (
                <Link className="o-btn o-btn--primary" to={quotes + '/new'}>
                  <PlusIcon />
                  {t('today.quote')}
                </Link>
              )}
            </header>
            {company.data?.isOwner === true && company.data.recoveryNumberingHold && <RecoveryNumberingNotice />}
            <InvoicingAutoNotice show={company.data?.invoicingAutoNotice === true} />
            {guide}
            {install}
            <CostBasisNotice company={company.data} settingsPath={targetUrl(apps, granted, { app: 'comptabilite', action: 'parametres' })} />
            {body()}
            <StartToggle />
          </div>
        )}
      </div>
    </div>
  );
}
