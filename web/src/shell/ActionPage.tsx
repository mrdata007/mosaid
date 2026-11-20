// /a/:app/:action and /a/:app/:action/:recordId — the action container (plan W6): breadcrumbs from the
// navigation, the view state from the query string, the view renderer of the action's current view.
import { createContext, lazy, Suspense, use, useCallback, useContext, useEffect, useMemo, useRef, type ReactNode } from 'react';
import { Link, Navigate, useLocation, useNavigate, useParams, useSearchParams } from 'react-router';
import { useTranslation } from 'react-i18next';
import { findAction, grantsAction, grantsApp, type ActionDef, type AppDef, type AppScreens, type ViewType } from '../apps/registry';
import { ChevronIcon } from '../views/icons-shell';
import { importTargetOf, loadImportRoute } from '../views/import/route';
import { Empty, ErrorBoundary, ErrorState, Loading } from '../views/states/states';
import { parseViewState, serializeViewState, type ViewState } from '../views/url-state';
import { useLabel, usePermissions, useShellConfig } from './context';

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

export function Breadcrumbs({ crumbs }: { crumbs: Crumb[] }) {
  return (
    <ol className="o-breadcrumbs">
      {crumbs.map((c, i) => (
        <li key={i} className="o-breadcrumbs__item">
          {i > 0 && <ChevronIcon className="o-breadcrumbs__sep" />}
          {c.to ? (
            <Link to={c.to}>{c.label}</Link>
          ) : (
            <span aria-current={i === crumbs.length - 1 ? 'page' : undefined}>{c.label}</span>
          )}
        </li>
      ))}
    </ol>
  );
}

function ActionProvider({ app, actionId, action, sub, children }: { app: AppDef; actionId: string; action: ActionDef; sub: 'preview' | null; children: ReactNode }) {
  const { recordId } = useParams();
  const [params, setParams] = useSearchParams();
  const location = useLocation();
  const navigate = useNavigate();
  const label = useLabel();
  const state = useMemo(() => parseViewState(params), [params]);
  const view = state.view && (action.views as string[]).includes(state.view) ? (state.view as ViewType) : (action.views[0] ?? null);
  const base = `/a/${app.id}/${actionId}`;
  // Where the record was opened from (the list with its filters and page); a deep link falls back to the action.
  const from = typeof (location.state as { from?: unknown } | null)?.from === 'string' ? (location.state as { from: string }).from : base;

  const setState = useCallback(
    (next: ViewState, opts: { replace?: boolean } = {}) => setParams(serializeViewState(next), { replace: opts.replace ?? false }),
    [setParams],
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
  const title = label(action.titleKey);
  const value = useMemo<ActionValue>(() => {
    const crumbs: Crumb[] = recordId ? [{ label: title, to: from }, { label: recordId }] : [{ label: title }];
    return { app, actionId, action, view, state, setState, openRecord, openRecordFrom, recordId, sub, crumbs };
  }, [app, actionId, action, view, state, setState, openRecord, openRecordFrom, recordId, sub, title, from]);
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

// One load per app for the whole session (the chunk is fetched once; a failed load is retried next time).
const screensCache = new Map<string, Promise<AppScreens>>();
function screensOf(app: AppDef): Promise<AppScreens> {
  let p = screensCache.get(app.id);
  if (!p) {
    p = (app.loadScreens?.() ?? Promise.resolve({})).catch((e: unknown) => {
      screensCache.delete(app.id);
      throw e;
    });
    screensCache.set(app.id, p);
  }
  return p;
}

/** Starts loading an app's screens before it is opened (pointer over / focus on its home tile); errors are left to the real open. */
export function prefetchApp(app: AppDef): void {
  screensOf(app).catch(() => undefined);
}

/** The action with its screens (list / form) from the app's lazy chunk. */
function WithScreens({ app, actionId, action, sub }: { app: AppDef; actionId: string; action: ActionDef; sub: 'preview' | null }) {
  const screens = use(screensOf(app));
  const full = useMemo(() => ({ ...action, ...screens[actionId] }), [action, screens, actionId]);
  return (
    <ActionProvider app={app} actionId={actionId} action={full} sub={sub}>
      <ActionBody />
    </ActionProvider>
  );
}

export function ActionPage({ sub = null }: { sub?: 'preview' | null }) {
  const params = useParams();
  const { apps } = useShellConfig();
  const granted = usePermissions();
  const found = findAction(apps, params.app ?? '', params.action ?? '');
  if (!found) return <Navigate to="/" replace />;
  // B6: an existing screen the person may not open says so (no silent trip home); home stays the way out
  if (!grantsApp(granted, found.app) || !grantsAction(granted, found.action)) return <NoAccess />;
  return (
    <ErrorBoundary key={`${found.app.id}/${params.action}`} fallback={(reset) => <ErrorState error={null} onRetry={reset} />}>
      <Suspense fallback={<Loading rows={6} />}>
        <WithScreens app={found.app} actionId={params.action ?? ''} action={found.action} sub={sub} />
      </Suspense>
    </ErrorBoundary>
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
