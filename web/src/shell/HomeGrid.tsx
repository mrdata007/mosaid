// Home (Mosaid v1.1 Premium): company name + warm greeting + quick-search bar + permission-gated
// key figures (cash today, unpaid invoices, supplier bills, today's tasks) above bordered app tiles.
// Pointer over / focus on a tile starts loading that app's screens chunk (bundle budget: apps load on demand).
import type { accountingDashboard, activitiesMySummary, meCompany, OpOutput } from '@erp/contract';
import type { ReactNode } from 'react';
import { Link } from 'react-router';
import { useTranslation } from 'react-i18next';
import { useLazyOp } from '../api/query';
import { CATALOGUE_TILES } from '../apps/catalogue';
import { firstAction, visibleApps, type AppDef } from '../apps/registry';
import { useSession } from '../auth/session';
import { Money } from '../i18n/Money';
import { AppGlyph, SearchShellIcon, StubAppIcon } from '../views/icons-shell';
import { showStubs } from '../views/replica';
import { Empty } from '../views/states/states';
import { prefetchApp } from './ActionPage';
import { appIconUrl } from './app-icons';
import { useLabel, usePermissions, useShellConfig } from './context';

const loadHomeOps = () => import('./home-ops');
const loadCompany = () => loadHomeOps().then((m) => m.meCompany);
const loadDashboard = () => loadHomeOps().then((m) => m.accountingDashboard);
const loadActivities = () => loadHomeOps().then((m) => m.activitiesMySummary);

/** Our drawn icon of the app (W10c-5), else the generic glyph. Decorative: the caption names the app. */
export function AppIcon({ app, className }: { app: AppDef; className?: string }) {
  const url = appIconUrl(app.id);
  return url ? (
    <img className={className ? `o-app__img ${className}` : 'o-app__img'} src={url} alt={''} draggable={false} />
  ) : (
    <AppGlyph icon={app.icon} className={className} />
  );
}

interface HomeKpiCard {
  id: string;
  label: string;
  value: ReactNode;
  sub?: string;
  to: string;
  tone?: 'danger' | 'warn';
}

function CompanyEyebrow() {
  const company = useLazyOp<typeof meCompany>('me.company', loadCompany, {});
  const name = (company.data as OpOutput<typeof meCompany> | undefined)?.name;
  return name ? <p className="o-home__company">{name}</p> : null;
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

  const cards: HomeKpiCard[] = [];

  if (d?.cash && granted.has('cash.view')) {
    cards.push({
      id: 'cash',
      label: t('homeKpi.cash'),
      value: <Money centimes={d.cash.cashCentimes} />,
      to: '/a/compta/cash',
    });
  }

  if (d?.sales && granted.has('invoice.view')) {
    const lateCount = d.sales.overdue.count;
    cards.push({
      id: 'unpaid',
      label: t('homeKpi.unpaid'),
      value: <Money centimes={d.sales.unpaid.centimes} />,
      sub: lateCount > 0 ? t('homeKpi.tasksOverdue', { count: lateCount }) : t('homeKpi.unpaidCount', { count: d.sales.unpaid.count }),
      to: '/a/compta/invoices',
      tone: lateCount > 0 ? 'warn' : undefined,
    });
  }

  if (d?.bills?.unpaid && granted.has('bill.view')) {
    const lateCount = d.bills.overdue?.count ?? 0;
    cards.push({
      id: 'bills',
      label: t('homeKpi.bills'),
      value: <Money centimes={d.bills.unpaid.centimes} />,
      sub: lateCount > 0 ? t('homeKpi.tasksOverdue', { count: lateCount }) : t('homeKpi.unpaidCount', { count: d.bills.unpaid.count }),
      to: '/a/compta/bills',
      tone: lateCount > 0 ? 'danger' : undefined,
    });
  }

  return (
    <>
      {cards.map((c) => (
        <Link key={c.id} className="o-home__kpi" data-tone={c.tone} to={c.to}>
          <span className="o-home__kpi-label">{c.label}</span>
          <span className="o-home__kpi-value">{c.value}</span>
          {c.sub && <span className="o-home__kpi-sub">{c.sub}</span>}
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
  const totalDue = overdue + today;
  const sub = overdue > 0 ? t('homeKpi.tasksOverdue', { count: overdue }) : undefined;

  return (
    <Link className="o-home__kpi" data-tone={overdue > 0 ? 'danger' : undefined} to="/a/ventes/quotations">
      <span className="o-home__kpi-label">{t('homeKpi.tasks')}</span>
      <span className="o-home__kpi-value">{totalDue > 0 ? String(totalDue) : t('homeKpi.tasksNone')}</span>
      {sub && <span className="o-home__kpi-sub">{sub}</span>}
    </Link>
  );
}

export function HomeGrid() {
  const { t } = useTranslation('shell');
  const { apps } = useShellConfig();
  const granted = usePermissions();
  const label = useLabel();
  const session = useSession();
  const shown = visibleApps(apps, granted);
  if (shown.length === 0) return <Empty />;

  const firstName = session.displayName?.trim().split(/\s+/)[0];
  const wantsDashboard = granted.has('cash.view') || granted.has('invoice.view') || granted.has('bill.view');

  const live = (a: AppDef) => (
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
        <span className="o-app__caption">{label(a.nameKey)}</span>
      </Link>
    </li>
  );

  return (
    <section className="o-home" aria-label={t('apps')}>
      <div className="o-home__hero">
        {granted.size > 0 && <CompanyEyebrow />}
        <h1 className="o-home__greeting">{firstName ? t('greeting', { name: firstName }) : t('greetingGeneric')}</h1>
        <button
          type="button"
          className="o-home__search"
          onClick={() => window.dispatchEvent(new CustomEvent('mosaid:search'))}
        >
          <SearchShellIcon className="o-home__search-icon" />
          <span className="o-home__search-text">{t('search.placeholder')}</span>
          <kbd className="o-home__search-kbd">{t('shortcut')}</kbd>
        </button>
      </div>
      {granted.size > 0 && (
        <div className="o-home__kpis" role="region" aria-label={t('homeKpi.region')}>
          {wantsDashboard && <DashboardKpiCards granted={granted} />}
          <TasksKpiCard />
        </div>
      )}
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
                    <span className="o-app__caption">{label(c.labelKey)}</span>
                  </span>
                </li>
              );
            })
          : shown.map(live)}
      </ul>
    </section>
  );
}
