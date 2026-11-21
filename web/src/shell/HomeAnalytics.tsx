// Home Bento Analytics (Mosaid v1.3): zero-dependency crisp SVG charts inspired by modern SaaS
// bento dashboards. 100% derived from real permission-gated accountingDashboard & activitiesMySummary
// figures — never invented, lazy-loaded to protect the 250 kB first-load JS budget.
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

interface BarItem {
  id: string;
  label: string;
  centimes: number;
  tone: 'indigo' | 'ok' | 'violet' | 'warn';
  to: string;
}

function CashflowCard({ d, granted }: { d: Dash; granted: ReadonlySet<string> }) {
  const { t } = useTranslation('shell');
  const bars: BarItem[] = [];

  if (d.cash && granted.has('cash.view')) {
    if (d.cash.bankCentimes !== null) {
      bars.push({ id: 'bank', label: t('homeCharts.bank'), centimes: Math.max(0, d.cash.bankCentimes), tone: 'indigo', to: '/a/compta/cash' });
    }
    bars.push({ id: 'cash', label: t('homeCharts.cash'), centimes: Math.max(0, d.cash.cashCentimes), tone: 'ok', to: '/a/compta/cash' });
  }
  if (d.sales && granted.has('invoice.view')) {
    bars.push({ id: 'receivables', label: t('homeCharts.receivables'), centimes: Math.max(0, d.sales.unpaid.centimes), tone: 'violet', to: '/a/compta/invoices' });
  }
  if (d.bills?.unpaid && granted.has('bill.view')) {
    bars.push({ id: 'payables', label: t('homeCharts.payables'), centimes: Math.max(0, d.bills.unpaid.centimes), tone: 'warn', to: '/a/compta/bills' });
  }

  if (bars.length === 0) return null;

  const maxVal = Math.max(...bars.map((b) => b.centimes), 1);
  const liquidCentimes = (d.cash?.cashCentimes ?? 0) + (d.cash?.bankCentimes ?? 0);
  const netCentimes = liquidCentimes + (d.sales?.unpaid.centimes ?? 0) - (d.bills?.unpaid?.centimes ?? 0);

  const payables = d.bills?.unpaid?.centimes ?? 0;
  const coverage = payables > 0 ? (liquidCentimes / payables).toFixed(1).replace('.', ',') : null;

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

      <div className="o-chart-bars" role="img" aria-label={t('homeCharts.cashflowTitle')}>
        <svg className="o-chart-bars__grid" viewBox="0 0 400 130" preserveAspectRatio="none" aria-hidden="true">
          <line x1="0" y1="20" x2="400" y2="20" className="o-chart-gridline" />
          <line x1="0" y1="56" x2="400" y2="56" className="o-chart-gridline" />
          <line x1="0" y1="92" x2="400" y2="92" className="o-chart-gridline" />
          <line x1="0" y1="128" x2="400" y2="128" className="o-chart-gridline" />
        </svg>
        <div className="o-chart-bars__cols">
          {bars.map((b) => {
            const pct = Math.max(10, Math.round((b.centimes / maxVal) * 100));
            return (
              <Link key={b.id} to={b.to} className="o-chart-bar">
                <span className="o-chart-bar__val">
                  <Money centimes={b.centimes} />
                </span>
                <span className="o-chart-bar__track">
                  <span className="o-chart-bar__fill" data-tone={b.tone} style={{ blockSize: `${pct}%` }} />
                </span>
                <span className="o-chart-bar__label">{b.label}</span>
              </Link>
            );
          })}
        </div>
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

  const r = 42;
  const circ = 2 * Math.PI * r;
  const seg = (n: number) => (totalCount > 0 ? (n / totalCount) * circ : 0);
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
                <strong className="o-donut-legend__val">{String(onTimeCount)}</strong>
              </li>
              <li className="o-donut-legend__row">
                <span className="o-donut-dot" data-tone="danger" />
                <span className="o-donut-legend__name">{t('homeCharts.overdue')}</span>
                <strong className="o-donut-legend__val">{String(overdueCount)}</strong>
              </li>
              <li className="o-donut-legend__row">
                <span className="o-donut-dot" data-tone="warn" />
                <span className="o-donut-legend__name">{t('homeCharts.drafts')}</span>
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
