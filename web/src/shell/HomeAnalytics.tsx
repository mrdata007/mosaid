// Home Bento Analytics (Mosaid v1.5 Stripe-Caliber): zero-dependency precision SVG area/curve chart,
// hairline-separated proportional balance rows, ultra-crisp 7.5px donut ring with percentages,
// and daily activities meter. 100% derived from real permission-gated ops, lazy-loaded (~2.3 kB gzip).
import type { accountingDashboard, activitiesMySummary, OpOutput } from '@erp/contract';
import { useTranslation } from 'react-i18next';
import { Link } from 'react-router';
import { useLazyOp } from '../api/query';
import { Money } from '../i18n/Money';

const loadHomeOps = () => import('./home-ops');
const loadDashboard = () => loadHomeOps().then((m) => m.accountingDashboard);
const loadActivities = () => loadHomeOps().then((m) => m.activitiesMySummary);

type Dash = OpOutput<typeof accountingDashboard>;
type Acts = OpOutput<typeof activitiesMySummary>;

interface FlowRow {
  id: string;
  label: string;
  centimes: number;
  tone: 'indigo' | 'ok' | 'violet' | 'warn';
  to: string;
}

/** Builds a smooth cubic-Bezier SVG path through (x, y) points for a Stripe-style area curve. */
function smoothPath(pts: ReadonlyArray<{ x: number; y: number }>): string {
  if (pts.length === 0) return '';
  if (pts.length === 1) return `M ${pts[0]!.x} ${pts[0]!.y}`;
  let d = `M ${pts[0]!.x} ${pts[0]!.y}`;
  for (let i = 0; i < pts.length - 1; i++) {
    const p0 = pts[i]!;
    const p1 = pts[i + 1]!;
    const mx = (p0.x + p1.x) / 2;
    d += ` C ${mx} ${p0.y}, ${mx} ${p1.y}, ${p1.x} ${p1.y}`;
  }
  return d;
}

function CashflowCard({ d, granted }: { d: Dash; granted: ReadonlySet<string> }) {
  const { t } = useTranslation('shell');
  const rows: FlowRow[] = [];

  if (d.cash && granted.has('cash.view')) {
    if (d.cash.bankCentimes !== null) {
      rows.push({ id: 'bank', label: t('homeCharts.bank'), centimes: Math.max(0, d.cash.bankCentimes), tone: 'indigo', to: '/a/compta/cash' });
    }
    rows.push({ id: 'cash', label: t('homeCharts.cash'), centimes: Math.max(0, d.cash.cashCentimes), tone: 'ok', to: '/a/compta/cash' });
  }
  if (d.sales && granted.has('invoice.view')) {
    rows.push({ id: 'receivables', label: t('homeCharts.receivables'), centimes: Math.max(0, d.sales.unpaid.centimes), tone: 'violet', to: '/a/compta/invoices' });
  }
  if (d.bills?.unpaid && granted.has('bill.view')) {
    rows.push({ id: 'payables', label: t('homeCharts.payables'), centimes: Math.max(0, d.bills.unpaid.centimes), tone: 'warn', to: '/a/compta/bills' });
  }

  if (rows.length === 0) return null;

  const maxVal = Math.max(...rows.map((r) => r.centimes), 1);
  const sumVal = Math.max(rows.reduce((s, r) => s + r.centimes, 0), 1);
  const liquidCentimes = (d.cash?.cashCentimes ?? 0) + (d.cash?.bankCentimes ?? 0);
  const payables = d.bills?.unpaid?.centimes ?? 0;
  const netCentimes = liquidCentimes + (d.sales?.unpaid.centimes ?? 0) - payables;
  const coverage = payables > 0 ? (liquidCentimes / payables).toFixed(1).replace('.', ',') : null;

  // Plot precision area curve across the available financial pillars (viewBox 480x110)
  const W = 480;
  const H = 104;
  const padX = 28;
  const padTop = 14;
  const padBot = 10;
  const spanX = rows.length > 1 ? (W - padX * 2) / (rows.length - 1) : 0;
  const pts = rows.map((r, i) => ({
    x: rows.length > 1 ? Math.round(padX + i * spanX) : W / 2,
    y: Math.round(padTop + (1 - r.centimes / maxVal) * (H - padTop - padBot)),
    row: r,
  }));
  const lineD = smoothPath(pts);
  const areaD =
    pts.length > 1
      ? `${lineD} L ${pts[pts.length - 1]!.x} ${H} L ${pts[0]!.x} ${H} Z`
      : '';

  return (
    <article className="o-bento__card o-bento__card--wide">
      <div className="o-bento__head">
        <div>
          <h3 className="o-bento__title">{t('homeCharts.cashflowTitle')}</h3>
          <p className="o-bento__sub">{t('homeCharts.cashflowSub')}</p>
        </div>
        {d.cash && granted.has('cash.view') && (
          <div className="o-bento__hero-stat">
            <span className="o-bento__hero-label">{t('homeCharts.liquidTotal')}</span>
            <strong className="o-bento__hero-val">
              <Money centimes={liquidCentimes} />
            </strong>
          </div>
        )}
      </div>

      {pts.length > 1 && (
        <div className="o-area-wrap" role="img" aria-label={t('homeCharts.cashflowTitle')}>
          <svg className="o-area-svg" viewBox={`0 0 ${W} ${H}`} preserveAspectRatio="none" aria-hidden="true">
            <defs>
              <linearGradient id="moAreaGrad" x1="0" y1="0" x2="0" y2="1">
                <stop offset="0%" stopColor="var(--mo-indigo)" stopOpacity="0.18" />
                <stop offset="100%" stopColor="var(--mo-indigo)" stopOpacity="0.01" />
              </linearGradient>
            </defs>
            <line x1="0" y1="22" x2={W} y2="22" className="o-chart-gridline" />
            <line x1="0" y1="62" x2={W} y2="62" className="o-chart-gridline" />
            <line x1="0" y1="102" x2={W} y2="102" className="o-chart-gridline" />
            <path d={areaD} fill="url(#moAreaGrad)" />
            <path d={lineD} className="o-area-line" />
            {pts.map((p) => (
              <circle key={p.row.id} cx={p.x} cy={p.y} r="4.2" className="o-area-dot" data-tone={p.row.tone} />
            ))}
          </svg>
        </div>
      )}

      <div className="o-flow-list">
        {rows.map((r) => {
          const pct = Math.max(4, Math.round((r.centimes / maxVal) * 100));
          const share = Math.round((r.centimes / sumVal) * 100);
          return (
            <Link key={r.id} to={r.to} className="o-flow-row">
              <span className="o-donut-dot" data-tone={r.tone} />
              <span className="o-flow-row__label">{r.label}</span>
              <span className="o-flow-row__track" aria-hidden="true">
                <span className="o-flow-row__fill" data-tone={r.tone} style={{ inlineSize: `${pct}%` }} />
              </span>
              <span className="o-flow-row__share">{t('homeCharts.pct', { value: share })}</span>
              <strong className="o-flow-row__val">
                <Money centimes={r.centimes} />
              </strong>
            </Link>
          );
        })}
      </div>

      <div className="o-bento__foot">
        <div className="o-bento__foot-item">
          <span className="o-bento__foot-label">{t('homeCharts.netPosition')}</span>
          <strong className="o-bento__foot-val">
            <Money centimes={netCentimes} />
          </strong>
        </div>
        {coverage && (
          <div className="o-bento__foot-item o-bento__foot-item--end">
            <span className="o-bento__foot-label">{t('homeCharts.coverage')}</span>
            <span className="o-bento__foot-pill">{t('homeCharts.coverageValue', { value: coverage })}</span>
          </div>
        )}
      </div>
    </article>
  );
}

function InvoiceHealthCard({ d, acts, granted }: { d?: Dash; acts?: Acts; granted: ReadonlySet<string> }) {
  const { t } = useTranslation('shell');
  const showInvoices = Boolean(d?.sales && granted.has('invoice.view'));

  const unpaidCount = d?.sales?.unpaid.count ?? 0;
  const overdueCount = d?.sales?.overdue.count ?? 0;
  const onTimeCount = Math.max(0, unpaidCount - overdueCount);
  const draftCount = d?.sales?.draft.count ?? 0;
  const totalCount = onTimeCount + overdueCount + draftCount;

  const r = 44;
  const circ = 2 * Math.PI * r;
  const seg = (n: number) => (totalCount > 0 ? (n / totalCount) * circ : 0);
  const pctOf = (n: number) => (totalCount > 0 ? Math.round((n / totalCount) * 100) : 0);
  const onTimeLen = seg(onTimeCount);
  const overdueLen = seg(overdueCount);
  const draftLen = seg(draftCount);

  const actOverdue = acts ? acts.reduce((s, x) => s + x.overdue, 0) : 0;
  const actToday = acts ? acts.reduce((s, x) => s + x.today, 0) : 0;
  const actPlanned = acts ? acts.reduce((s, x) => s + x.planned, 0) : 0;
  const actTotal = actOverdue + actToday + actPlanned;

  if (!showInvoices && actTotal === 0) return null;

  return (
    <article className="o-bento__card">
      {showInvoices && d?.sales && (
        <>
          <div className="o-bento__head">
            <div>
              <h3 className="o-bento__title">{t('homeCharts.healthTitle')}</h3>
              <p className="o-bento__sub">{t('homeCharts.healthSub')}</p>
            </div>
          </div>

          <div className="o-donut-wrap">
            <div className="o-donut">
              <svg viewBox="0 0 108 108" className="o-donut__svg" aria-hidden="true">
                <circle cx="54" cy="54" r={r} className="o-donut__track" />
                {totalCount > 0 && (
                  <>
                    <circle
                      cx="54"
                      cy="54"
                      r={r}
                      className="o-donut__seg"
                      data-tone="indigo"
                      strokeDasharray={`${onTimeLen} ${circ}`}
                      strokeDashoffset={0}
                    />
                    <circle
                      cx="54"
                      cy="54"
                      r={r}
                      className="o-donut__seg"
                      data-tone="danger"
                      strokeDasharray={`${overdueLen} ${circ}`}
                      strokeDashoffset={-onTimeLen}
                    />
                    <circle
                      cx="54"
                      cy="54"
                      r={r}
                      className="o-donut__seg"
                      data-tone="warn"
                      strokeDasharray={`${draftLen} ${circ}`}
                      strokeDashoffset={-(onTimeLen + overdueLen)}
                    />
                  </>
                )}
              </svg>
              <div className="o-donut__center">
                <strong className="o-donut__num">{String(totalCount)}</strong>
                <span className="o-donut__cap">{t('homeCharts.invoicesCenter')}</span>
              </div>
            </div>

            <ul className="o-donut-legend">
              <li className="o-donut-legend__row">
                <span className="o-donut-dot" data-tone="indigo" />
                <span className="o-donut-legend__name">{t('homeCharts.onTime')}</span>
                <span className="o-donut-legend__pct">{t('homeCharts.pct', { value: pctOf(onTimeCount) })}</span>
                <strong className="o-donut-legend__val">{String(onTimeCount)}</strong>
              </li>
              <li className="o-donut-legend__row">
                <span className="o-donut-dot" data-tone="danger" />
                <span className="o-donut-legend__name">{t('homeCharts.overdue')}</span>
                <span className="o-donut-legend__pct">{t('homeCharts.pct', { value: pctOf(overdueCount) })}</span>
                <strong className="o-donut-legend__val">{String(overdueCount)}</strong>
              </li>
              <li className="o-donut-legend__row">
                <span className="o-donut-dot" data-tone="warn" />
                <span className="o-donut-legend__name">{t('homeCharts.drafts')}</span>
                <span className="o-donut-legend__pct">{t('homeCharts.pct', { value: pctOf(draftCount) })}</span>
                <strong className="o-donut-legend__val">{String(draftCount)}</strong>
              </li>
            </ul>
          </div>
        </>
      )}

      {actTotal > 0 && (
        <div className="o-act-meter">
          <div className="o-act-meter__head">
            <span className="o-act-meter__title">{t('homeCharts.activitiesTitle')}</span>
            <span className="o-act-meter__total">{String(actTotal)}</span>
          </div>
          <div className="o-act-meter__bar" aria-hidden="true">
            {actOverdue > 0 && <span className="o-act-meter__seg" data-tone="danger" style={{ flexGrow: actOverdue }} />}
            {actToday > 0 && <span className="o-act-meter__seg" data-tone="indigo" style={{ flexGrow: actToday }} />}
            {actPlanned > 0 && <span className="o-act-meter__seg" data-tone="ok" style={{ flexGrow: actPlanned }} />}
          </div>
          <div className="o-act-meter__legend">
            <span>
              <i className="o-donut-dot" data-tone="danger" />
              {t('homeCharts.actOverdue', { count: actOverdue })}
            </span>
            <span>
              <i className="o-donut-dot" data-tone="indigo" />
              {t('homeCharts.actToday', { count: actToday })}
            </span>
            <span>
              <i className="o-donut-dot" data-tone="ok" />
              {t('homeCharts.actPlanned', { count: actPlanned })}
            </span>
          </div>
        </div>
      )}
    </article>
  );
}

export default function HomeAnalytics({ granted }: { granted: ReadonlySet<string> }) {
  const { t } = useTranslation('shell');
  const wantsDashboard = granted.has('cash.view') || granted.has('invoice.view') || granted.has('bill.view');
  const dash = useLazyOp<typeof accountingDashboard>('accounting.dashboard', loadDashboard, {});
  const acts = useLazyOp<typeof activitiesMySummary>('activities.my_summary', loadActivities, {});

  if (!wantsDashboard) return null;
  if (!dash.data) return null;

  return (
    <div className="o-home__section" role="region" aria-label={t('homeSections.analytics')}>
      <h2 className="o-home__section-title">{t('homeSections.analytics')}</h2>
      <div className="o-bento">
        <CashflowCard d={dash.data} granted={granted} />
        <InvoiceHealthCard d={dash.data} acts={acts.data} granted={granted} />
      </div>
    </div>
  );
}
