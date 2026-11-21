// Home (Mosaid v1.4 Senior Executive SaaS): Company name as bold hero H1 (no "Bonjour, name"),
// live date indicator + quick action shortcuts + Ctrl+K search, Deep Indigo Treasury Spotlight card
// with live Bank/Cash composition bar, semantic metric cards with mini ratio bars, lazy Bento Analytics
// charts, and distinct crafted horizontal app cards.
import type { accountingDashboard, activitiesMySummary, meCompany, OpOutput } from '@erp/contract';
import { lazy, Suspense, useState, type ReactNode } from 'react';
import { Link } from 'react-router';
import { useTranslation } from 'react-i18next';
import { useLazyOp } from '../api/query';
import { CATALOGUE_TILES } from '../apps/catalogue';
import { firstAction, visibleApps, type AppDef } from '../apps/registry';
import { Money } from '../i18n/Money';
import {
  AppGlyph,
  ChevronIcon,
  ClockIcon,
  KpiBillIcon,
  KpiCashIcon,
  KpiInvoiceIcon,
  SearchShellIcon,
  StubAppIcon,
} from '../views/icons-shell';
import { showStubs } from '../views/replica';
import { Empty } from '../views/states/states';
import { prefetchApp } from './ActionPage';
import { appIconUrl } from './app-icons';
import { useLabel, usePermissions, useShellConfig } from './context';

const LazyHomeAnalytics = lazy(() => import('./HomeAnalytics'));

const loadHomeOps = () => import('./home-ops');
const loadCompany = () => loadHomeOps().then((m) => m.meCompany);
const loadDashboard = () => loadHomeOps().then((m) => m.accountingDashboard);
const loadActivities = () => loadHomeOps().then((m) => m.activitiesMySummary);

/** Our drawn icon of the app (W10c-5), else a distinct per-app glyph. Decorative: the caption names the app. */
export function AppIcon({ app, className }: { app: AppDef; className?: string }) {
  const url = appIconUrl(app.id);
  return url ? (
    <img className={className ? `o-app__img ${className}` : 'o-app__img'} src={url} alt={''} draggable={false} />
  ) : (
    <AppGlyph icon={app.icon} appId={app.id} className={className} />
  );
}

function CompanyHeading() {
  const { t } = useTranslation('shell');
  const company = useLazyOp<typeof meCompany>('me.company', loadCompany, {});
  const name = (company.data as OpOutput<typeof meCompany> | undefined)?.name;
  return <h1 className="o-home__greeting">{name ?? t('greetingGeneric')}</h1>;
}

interface MetricCard {
  id: string;
  label: string;
  value: ReactNode;
  pill?: string;
  to: string;
  icon: ReactNode;
  accent: 'indigo' | 'violet' | 'amber';
  pillTone?: 'ok' | 'warn' | 'danger' | 'neutral';
  ratioPct?: number;
  ratioTone?: 'warn' | 'danger' | 'indigo';
}

function DashboardKpiCards({ granted }: { granted: ReadonlySet<string> }) {
  const { t } = useTranslation('shell');
  const dash = useLazyOp<typeof accountingDashboard>('accounting.dashboard', loadDashboard, {});
  const d: OpOutput<typeof accountingDashboard> | undefined = dash.data;

  if (dash.isLoading) {
    return (
      <>
        <div className="o-home__kpi o-home__kpi--loading" aria-hidden="true">
          <span className="o-skeleton o-skeleton--kpi-label" />
          <span className="o-skeleton o-skeleton--kpi-val" />
        </div>
        <div className="o-home__kpi o-home__kpi--loading" aria-hidden="true">
          <span className="o-skeleton o-skeleton--kpi-label" />
          <span className="o-skeleton o-skeleton--kpi-val" />
        </div>
      </>
    );
  }

  const cards: MetricCard[] = [];

  if (d?.sales && granted.has('invoice.view')) {
    const lateCount = d.sales.overdue.count;
    const ratioPct =
      d.sales.unpaid.centimes > 0 ? Math.min(100, Math.round((d.sales.overdue.centimes / d.sales.unpaid.centimes) * 100)) : 0;
    cards.push({
      id: 'unpaid',
      label: t('homeKpi.unpaid'),
      value: <Money centimes={d.sales.unpaid.centimes} />,
      pill: lateCount > 0 ? t('homeKpi.tasksOverdue', { count: lateCount }) : t('homeKpi.unpaidCount', { count: d.sales.unpaid.count }),
      pillTone: lateCount > 0 ? 'warn' : 'neutral',
      accent: 'indigo',
      icon: <KpiInvoiceIcon />,
      ratioPct,
      ratioTone: lateCount > 0 ? 'warn' : 'indigo',
      to: '/a/compta/invoices',
    });
  }

  if (d?.bills?.unpaid && granted.has('bill.view')) {
    const lateCount = d.bills.overdue?.count ?? 0;
    const overdueCentimes = d.bills.overdue?.centimes ?? 0;
    const ratioPct =
      d.bills.unpaid.centimes > 0 ? Math.min(100, Math.round((overdueCentimes / d.bills.unpaid.centimes) * 100)) : 0;
    cards.push({
      id: 'bills',
      label: t('homeKpi.bills'),
      value: <Money centimes={d.bills.unpaid.centimes} />,
      pill: lateCount > 0 ? t('homeKpi.tasksOverdue', { count: lateCount }) : t('homeKpi.unpaidCount', { count: d.bills.unpaid.count }),
      pillTone: lateCount > 0 ? 'danger' : 'neutral',
      accent: 'violet',
      icon: <KpiBillIcon />,
      ratioPct,
      ratioTone: lateCount > 0 ? 'danger' : 'indigo',
      to: '/a/compta/bills',
    });
  }

  const showSpotlight = Boolean(d?.cash && granted.has('cash.view'));
  const cashCentimes = d?.cash?.cashCentimes ?? 0;
  const bankCentimes = d?.cash?.bankCentimes ?? 0;
  const totalLiquid = cashCentimes + bankCentimes;
  const bankShare = totalLiquid > 0 ? Math.round((bankCentimes / totalLiquid) * 100) : 0;
  const cashShare = totalLiquid > 0 ? Math.max(0, 100 - bankShare) : 0;

  return (
    <>
      {showSpotlight && (
        <Link className="o-home__spotlight" to="/a/compta/cash">
          <div className="o-home__spotlight-top">
            <span className="o-home__spotlight-badge">
              <KpiCashIcon className="o-home__spotlight-icon" />
              <span>{t('homeCharts.liquidTotal')}</span>
            </span>
            <ChevronIcon className="o-home__spotlight-arrow" />
          </div>
          <div className="o-home__spotlight-val">
            <Money centimes={totalLiquid} />
          </div>
          <div className="o-home__spotlight-bar" aria-hidden="true">
            {bankShare > 0 && <span className="o-home__spotlight-seg" style={{ inlineSize: `${bankShare}%` }} />}
            {cashShare > 0 && <span className="o-home__spotlight-seg o-home__spotlight-seg--cash" style={{ inlineSize: `${cashShare}%` }} />}
          </div>
          <div className="o-home__spotlight-meta">
            <span className="o-home__spotlight-kv">
              <span>{t('homeCharts.bank')}</span>
              <strong>
                <Money centimes={bankCentimes} />
              </strong>
            </span>
            <span className="o-home__spotlight-kv">
              <span>{t('homeCharts.cash')}</span>
              <strong>
                <Money centimes={cashCentimes} />
              </strong>
            </span>
          </div>
        </Link>
      )}
      {cards.map((c) => (
        <Link key={c.id} className="o-home__kpi" data-accent={c.accent} to={c.to}>
          <div className="o-home__kpi-top">
            <span className="o-home__kpi-icon" aria-hidden="true">
              {c.icon}
            </span>
            <ChevronIcon className="o-home__kpi-arrow" />
          </div>
          <span className="o-home__kpi-label">{c.label}</span>
          <span className="o-home__kpi-value">{c.value}</span>
          {typeof c.ratioPct === 'number' && (
            <span className="o-home__kpi-meter" aria-hidden="true">
              <span className="o-home__kpi-meter-fill" data-tone={c.ratioTone} style={{ inlineSize: `${Math.max(c.ratioPct, 6)}%` }} />
            </span>
          )}
          {c.pill && (
            <span className="o-home__kpi-pill" data-tone={c.pillTone}>
              {c.pill}
            </span>
          )}
        </Link>
      ))}
    </>
  );
}

function TasksKpiCard() {
  const { t } = useTranslation('shell');
  const acts = useLazyOp<typeof activitiesMySummary>('activities.my_summary', loadActivities, {});
  const rows: OpOutput<typeof activitiesMySummary> | undefined = acts.data;

  if (acts.isLoading) {
    return (
      <div className="o-home__kpi o-home__kpi--loading" aria-hidden="true">
        <span className="o-skeleton o-skeleton--kpi-label" />
        <span className="o-skeleton o-skeleton--kpi-val" />
      </div>
    );
  }
  if (!rows) return null;

  const overdue = rows.reduce((sum, r) => sum + r.overdue, 0);
  const today = rows.reduce((sum, r) => sum + r.today, 0);
  const planned = rows.reduce((sum, r) => sum + r.planned, 0);
  const totalDue = overdue + today;
  const totalAll = totalDue + planned;
  const duePct = totalAll > 0 ? Math.round((totalDue / totalAll) * 100) : 0;
  const pill = overdue > 0 ? t('homeKpi.tasksOverdue', { count: overdue }) : t('homeKpi.tasksOk');

  return (
    <Link className="o-home__kpi" data-accent="amber" to="/a/ventes/quotations">
      <div className="o-home__kpi-top">
        <span className="o-home__kpi-icon" aria-hidden="true">
          <ClockIcon />
        </span>
        <ChevronIcon className="o-home__kpi-arrow" />
      </div>
      <span className="o-home__kpi-label">{t('homeKpi.tasks')}</span>
      <span className="o-home__kpi-value">{totalDue > 0 ? String(totalDue) : t('homeKpi.tasksNone')}</span>
      {totalAll > 0 && (
        <span className="o-home__kpi-meter" aria-hidden="true">
          <span className="o-home__kpi-meter-fill" data-tone={overdue > 0 ? 'danger' : 'indigo'} style={{ inlineSize: `${Math.max(duePct, 8)}%` }} />
        </span>
      )}
      <span className="o-home__kpi-pill" data-tone={overdue > 0 ? 'danger' : 'ok'}>
        {pill}
      </span>
    </Link>
  );
}

export function HomeGrid() {
  const { t, i18n } = useTranslation('shell');
  const { apps } = useShellConfig();
  const granted = usePermissions();
  const label = useLabel();
  const [today] = useState(() => new Date());
  const shown = visibleApps(apps, granted);
  if (shown.length === 0) return <Empty />;

  const wantsDashboard = granted.has('cash.view') || granted.has('invoice.view') || granted.has('bill.view');
  const todayLabel = new Intl.DateTimeFormat(i18n.language === 'ar' ? 'ar-MA' : 'fr-MA', {
    weekday: 'long',
    day: 'numeric',
    month: 'long',
    timeZone: 'Africa/Casablanca',
  }).format(today);

  const appSubtitle = (id: string): string | null => {
    const key = `appSubs.${id}` as const;
    return i18n.exists(`shell:${key}`) ? t(key as never) : null;
  };

  const live = (a: AppDef) => {
    const sub = appSubtitle(a.id);
    return (
      <li key={a.id}>
        <Link
          className="o-app"
          data-hue={a.hue}
          to={`/a/${a.id}/${firstAction(a, granted) ?? ''}`}
          onPointerEnter={() => prefetchApp(a)}
          onFocus={() => prefetchApp(a)}
        >
          <span className="o-app__icon">
            <AppIcon app={a} />
          </span>
          <span className="o-app__meta">
            <span className="o-app__caption">{label(a.nameKey)}</span>
            {sub && <span className="o-app__sub">{sub}</span>}
          </span>
          <ChevronIcon className="o-app__arrow" />
        </Link>
      </li>
    );
  };

  return (
    <section className="o-home" aria-label={t('apps')}>
      <div className="o-home__inner">
        <header className="o-home__hero">
          <div className="o-home__intro">
            <div className="o-home__eyebrow">
              <span className="o-home__live">
                <span className="o-home__live-dot" aria-hidden="true" />
                <span>{t('homeLive')}</span>
              </span>
              <span className="o-home__date">{todayLabel}</span>
            </div>
            {granted.size > 0 ? <CompanyHeading /> : <h1 className="o-home__greeting">{t('greetingGeneric')}</h1>}
          </div>
          <div className="o-home__toolbar">
            <button
              type="button"
              className="o-home__search"
              onClick={() => window.dispatchEvent(new CustomEvent('mosaid:search'))}
            >
              <SearchShellIcon className="o-home__search-icon" />
              <span className="o-home__search-text">{t('search.placeholder')}</span>
              <kbd className="o-home__search-kbd">{t('shortcut')}</kbd>
            </button>
            {granted.has('invoice.view') && (
              <Link className="o-btn o-btn--primary" to="/a/compta/invoices">
                {t('homeActions.newInvoice')}
              </Link>
            )}
          </div>
        </header>

        {granted.size > 0 && (
          <div className="o-home__section" role="region" aria-label={t('homeKpi.region')}>
            <h2 className="o-home__section-title">{t('homeSections.overview')}</h2>
            <div className="o-home__kpis">
              {wantsDashboard && <DashboardKpiCards granted={granted} />}
              <TasksKpiCard />
            </div>
          </div>
        )}

        {wantsDashboard && (
          <Suspense fallback={null}>
            <LazyHomeAnalytics granted={granted} />
          </Suspense>
        )}

        <div className="o-home__section">
          <h2 className="o-home__section-title">{t('homeSections.apps')}</h2>
          <ul className="o-apps">
            {showStubs()
              ? CATALOGUE_TILES.map((c) => {
                  const built = shown.find((a) => a.id === c.id);
                  return built ? (
                    live(built)
                  ) : (
                    <li key={c.id}>
                      <span className="o-app" data-hue={c.hue} data-stub="" aria-disabled="true">
                        <span className="o-app__icon">
                          <StubAppIcon />
                        </span>
                        <span className="o-app__meta">
                          <span className="o-app__caption">{label(c.labelKey)}</span>
                        </span>
                      </span>
                    </li>
                  );
                })
              : shown.map(live)}
          </ul>
        </div>
      </div>
    </section>
  );
}
