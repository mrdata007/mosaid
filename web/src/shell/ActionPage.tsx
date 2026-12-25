// /a/:app/:action and /a/:app/:action/:recordId — the action container (plan W6): breadcrumbs from the
// navigation, the view state from the query string, the view renderer of the action's current view.
import { createContext, lazy, Suspense, use, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { Link, Navigate, useLocation, useNavigate, useParams, useSearchParams } from 'react-router';
import { useTranslation } from 'react-i18next';
import { ApiFailure } from '../api/errors';
import { ApiProvider, pageClient, useApiClient } from '../api/query';
import { findAction, grantsAction, grantsApp, type ActionDef, type AppDef, type AppScreens, type ViewType } from '../apps/registry';
import { ChevronIcon } from '../views/icons-shell';
import { importTargetOf, loadImportRoute } from '../views/import/route';
import { Empty, ErrorBoundary, ErrorState, Loading } from '../views/states/states';
import { parseViewState, serializeViewState, type ViewState } from '../views/url-state';
import { useCaptureStatus, useLabel, usePermissions, useShellConfig } from './context';
import { usePlan } from '../plan/context';
import { PhoneNote } from '../pwa/PhoneHint';

// Screens made for the shop floor or the road: opened on a computer they offer "Plus pratique sur le téléphone".
const FIELD_SCREENS = new Set(['pointage/appel', 'ventes/mes-clients', 'fabrication/produits', 'fabrication/consommations', 'fabrication/ordres']);
import { loadedScreens, screensOf } from './app-screens';
import { NotFound } from './NotFound';

export interface Crumb {
  label: string;
  to?: string;
}

interface ActionValue {
  app: AppDef;
  actionId: string;
  action: ActionDef;
  view: ViewType | null;
  state: ViewState;
  /** Change the view state; pushes a history entry (back restores the previous one). */
  setState(next: ViewState, opts?: { replace?: boolean }): void;
  openRecord(id: string, ids?: string[]): void;
  /** Record pager: next / previous record of the same list, keeping where the list was. */
  openRecordFrom(id: string, ids: string[]): void;
  recordId: string | undefined;
  /** A page under the record (/apercu: the document preview, J12), else null. */
  sub: 'preview' | null;
  crumbs: Crumb[];
}

const ActionContext = createContext<ActionValue | null>(null);

export function useAction(): ActionValue {
  const v = useContext(ActionContext);
  if (!v) throw new Error('useAction outside an action page');
  return v;
}

/**
 * The trail of a view. Its last crumb is the view's title and is drawn as the page's one H1 (UI audit MOS-UI-016: list
 * and dashboard views had none), looking the same as before. A screen that already draws its own H1 (a sheet with its
 * title, the tender board) passes heading={false} so the page keeps exactly one.
 */
export function Breadcrumbs({ crumbs, heading = true }: { crumbs: Crumb[]; heading?: boolean }) {
  return (
    <ol className="o-breadcrumbs">
      {crumbs.map((c, i) => {
        const last = i === crumbs.length - 1;
        const text = c.to ? <Link to={c.to}>{c.label}</Link> : <span aria-current={last ? 'page' : undefined}>{c.label}</span>;
        return (
          <li key={i} className="o-breadcrumbs__item">
            {i > 0 && <ChevronIcon className="o-breadcrumbs__sep" />}
            {last && heading ? <h1 className="o-breadcrumbs__title">{text}</h1> : text}
          </li>
        );
      })}
    </ol>
  );
}

function ActionProvider({ app, actionId, action, sub, children }: { app: AppDef; actionId: string; action: ActionDef; sub: 'preview' | null; children: ReactNode }) {
  const { recordId } = useParams();
  const [params, setParams] = useSearchParams();
  const location = useLocation();
  const navigate = useNavigate();
  const label = useLabel();
  const ownerFilters = usePlan()?.isOwner ? action.ownerFilters : undefined;
  const state = useMemo(() => {
    const parsed = parseViewState(params);
    return parsed.filters === null && ownerFilters ? { ...parsed, filters: ownerFilters } : parsed;
  }, [params, ownerFilters]);
  const view = state.view && (action.views as string[]).includes(state.view) ? (state.view as ViewType) : (action.views[0] ?? null);
  const base = `/a/${app.id}/${actionId}`;
  // Where the record was opened from (the list with its filters and page); a deep link falls back to the action.
  const from = typeof (location.state as { from?: unknown } | null)?.from === 'string' ? (location.state as { from: string }).from : base;

  const { apps } = useShellConfig();
  const viaCrm = app.id === 'ventes' && (actionId === 'devis' || actionId === 'clients') && location.state?.viaCrm === true;
  const setState = useCallback(
    (next: ViewState, opts: { replace?: boolean } = {}) => {
      // Paging or switching views keeps the implicit default out of the URL. A user selection has its own array.
      const explicit = next.filters === ownerFilters ? { ...next, filters: null } : next;
      const query = new URLSearchParams(serializeViewState(explicit));
      for (const key of action.list?.retainParams ?? []) {
        const value = params.get(key);
        if (value !== null) query.set(key, value);
      }
      return setParams(query, { replace: opts.replace ?? false, ...(viaCrm ? { state: { viaCrm } } : {}) });
    },
    [setParams, ownerFilters, action.list, params, viaCrm],
  );
  const openRecord = useCallback(
    (id: string, ids?: string[]) => navigate(`${base}/${encodeURIComponent(id)}`, { state: { from: `${location.pathname}${location.search}`, ids } }),
    [navigate, base, location.pathname, location.search],
  );
  const openRecordFrom = useCallback(
    (id: string, ids: string[]) => navigate(`${base}/${encodeURIComponent(id)}`, { replace: true, state: { ...(location.state as object | null), ids } }),
    [navigate, base, location.state],
  );
  // the action's opening facets (ActionDef.initialQuery), once, only when the URL brought none
  const opened = useRef(false);
  useEffect(() => {
    if (opened.current) return;
    opened.current = true;
    if (action.initialQuery && !recordId && params.size === 0) setParams(new URLSearchParams(action.initialQuery), { replace: true });
  }, [action.initialQuery, recordId, params, setParams]);
  const source = viaCrm ? findAction(apps, 'crm', 'mes-devis') : null;
  const title = label(source && actionId === 'devis' && state.filters?.includes('mine') ? source.action.titleKey : action.titleKey);
  const crmLabel = source ? label(source.app.nameKey) : '';
  const value = useMemo<ActionValue>(() => {
    const crumbs: Crumb[] = recordId ? [{ label: title, to: from }, { label: recordId }] : crmLabel ? [{ label: crmLabel, to: '/a/crm/pipeline' }, { label: title }] : [{ label: title }];
    return { app, actionId, action, view, state, setState, openRecord, openRecordFrom, recordId, sub, crumbs };
  }, [app, actionId, action, view, state, setState, openRecord, openRecordFrom, recordId, sub, title, from, crmLabel]);
  return <ActionContext.Provider value={value}>{children}</ActionContext.Provider>;
}

// Excel / CSV import screens (?import=..., views/import/route.ts): their own chunk, loaded on first use
const ImportRoute = lazy(loadImportRoute);

function ActionBody() {
  const { t } = useTranslation('shell');
  const a = useAction();
  const { views } = useShellConfig();
  const [params] = useSearchParams();
  const importTarget = importTargetOf(params, a.recordId, a.action.list?.importTarget, `${a.app.id}/${a.actionId}`);
  if (importTarget) {
    return (
      <Suspense fallback={<Loading rows={6} />}>
        <ImportRoute target={importTarget} />
      </Suspense>
    );
  }
  if (a.recordId && a.sub === 'preview') {
    if (views.preview && a.action.form?.preview) return <>{views.preview({ app: a.app, actionId: a.actionId, action: a.action, recordId: a.recordId })}</>;
  } else if (a.recordId) {
    const form = views.form;
    if (form && a.action.form) return <>{form({ app: a.app, actionId: a.actionId, action: a.action, recordId: a.recordId })}</>;
  }
  if (!a.recordId && a.action.page) {
    const Page = a.action.page;
    return <Page />;
  }
  if (!a.recordId && a.action.settings && views.settings) return <>{views.settings({ app: a.app, actionId: a.actionId, action: a.action })}</>;
  const render = a.view ? views[a.view] : undefined;
  if (!render || a.recordId) {
    void import('../views/controlpanel.css'); // the one page title, also on a direct link
    return (
      <>
        <div className="o-cp">
          <div className="o-cp__start">
            <Breadcrumbs crumbs={a.crumbs} />
          </div>
        </div>
        <div className="o-content">
          <Empty help={t('notBuilt')} />
        </div>
      </>
    );
  }
  return <>{render({ app: a.app, actionId: a.actionId, action: a.action })}</>;
}

/** The action with its screens (list / form) from the app's lazy chunk. */
type ScreenProps = { app: AppDef; actionId: string; action: ActionDef; sub: 'preview' | null };

function WithScreens(props: ScreenProps) {
  // The boundary is keyed by app and action. Keep the same reader while its form is mounted.
  const [readyOnEntry] = useState(() => loadedScreens(props.app, props.actionId));
  return readyOnEntry ? <LoadedAction {...props} screens={readyOnEntry} /> : <AwaitScreens {...props} />;
}

function AwaitScreens(props: ScreenProps) {
  const screens = use(screensOf(props.app, props.actionId));
  return <LoadedAction {...props} screens={screens} />;
}

function LoadedAction({ app, actionId, action, sub, screens }: ScreenProps & { screens: AppScreens }) {
  const full = useMemo(() => ({ ...action, ...screens[actionId] }), [action, screens, actionId]);
  const client = useApiClient();
  const page = useMemo(() => pageClient(client), [client]);
  return (
    <ActionProvider app={app} actionId={actionId} action={full} sub={sub}>
      <ApiProvider client={page}>
        <ActionBody />
      </ApiProvider>
    </ActionProvider>
  );
}

export function ActionPage({ sub = null }: { sub?: 'preview' | null }) {
  const params = useParams();
  const { apps } = useShellConfig();
  const granted = usePermissions();
  const captureStatus = useCaptureStatus();
  const found = findAction(apps, params.app ?? '', params.action ?? '');
  if (!found) {
    // A screen kept out of this build on purpose (replicaOnly, e.g. the ledger screens in the pilot) still goes home,
    // as before; any other unknown app or screen says "Page introuvable" (G12).
    const app = apps.find((x) => x.id === params.app);
    if (app && Object.hasOwn(app.actions, params.action ?? '')) return <Navigate to="/" replace />;
    return <NotFound />;
  }
  // S6: when Capture is actually switched off for the company, explain it clearly instead of "no access";
  // if the status read itself failed, report the read failure honestly instead of claiming it is disabled.
  if (found.app.id === 'capture' && (granted.has('inbox.submit') || granted.has('inbox.view'))) {
    if (captureStatus.status === 'off') {
      return <CaptureDisabled canCreateBill={granted.has('purchases.draft')} />;
    }
    if (captureStatus.status === 'error') {
      return (
        <div className="o-content" data-capture-status-error="">
          <ErrorState error={captureStatus.error} onRetry={captureStatus.refetch} />
        </div>
      );
    }
  }
  // B6: an existing screen the person may not open says so (no silent trip home); home stays the way out
  if (!grantsApp(granted, found.app) || !grantsAction(granted, found.action)) return <NoAccess />;
  return (
    <ErrorBoundary key={`${found.app.id}/${params.action}`} fallback={(reset, e) => <ErrorState error={e instanceof ApiFailure ? e : null} onRetry={reset} />}>
      {FIELD_SCREENS.has(`${found.app.id}/${params.action}`) && !params.recordId && <PhoneNote id={found.app.id === 'fabrication' ? 'fabrication' : `${found.app.id}.${params.action}`} className="mo-phone-hint--inline" />}
      <Suspense fallback={<Loading rows={6} />}>
        <WithScreens app={found.app} actionId={params.action ?? ''} action={found.action} sub={sub} />
      </Suspense>
    </ErrorBoundary>
  );
}

function CaptureDisabled({ canCreateBill }: { canCreateBill: boolean }) {
  const { t } = useTranslation('shell');
  return (
    <div className="o-content" data-capture-disabled="">
      <Empty title={t('captureDisabled.title')} help={t('captureDisabled.help')} />
      <div className="o-state__actions">
        {canCreateBill && (
          <Link className="o-btn o-btn--primary" to="/a/comptabilite/factures-fournisseurs/new">
            {t('captureDisabled.manualBill')}
          </Link>
        )}
        <Link className="o-btn o-btn--secondary" to="/">
          {t('backHome')}
        </Link>
      </div>
    </div>
  );
}

/** A screen that needs a right this person does not hold: a plain sentence and the way home. */
function NoAccess() {
  const { t } = useTranslation('shell');
  return (
    <div className="o-content" data-no-access="">
      <Empty title={t('noAccess.title')} help={t('noAccess.help')} />
      <p className="o-state">
        <Link to="/">{t('backHome')}</Link>
      </p>
    </div>
  );
}
