// What the shell needs from outside: the apps (registry), who may see what (me.permissions) and the
// renderers of each view type (list in W7, kanban / calendar / … later). Tests inject their own.
import { mePermissions, moneyDirectorAccess, planLegacy, type OpOutput } from '@erp/contract';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { createContext, useContext, useEffect, useMemo, useState, type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { useLocation } from 'react-router';
import { ApiFailure } from '../api/errors';
import { opKey, useApiClient, useLazyOp, useOp } from '../api/query';
import { APPS, planLockedToken, type ActionDef, type AppDef, type LabelKey, type ViewType } from '../apps/registry';
import { usePlan } from '../plan/context';
import { i18n, withArabic } from '../i18n';
import { canPass } from '../lib/recovery';
import { ErrorState, Loading } from '../views/states/states';
import { showStubs } from '../views/replica';

export interface ViewProps {
  app: AppDef;
  actionId: string;
  action: ActionDef;
  /** Form only: the record ("new" for a new one). */
  recordId?: string;
}

export type ViewRenderers = Partial<Record<ViewType | 'form' | 'settings' | 'preview', (p: ViewProps) => ReactNode>>;

interface ShellConfig {
  apps: readonly AppDef[];
  views: ViewRenderers;
}

const ConfigContext = createContext<ShellConfig>({ apps: APPS, views: {} });
const PermissionsContext = createContext<ReadonlySet<string>>(new Set());

export function ShellConfigProvider({ apps = APPS, views = {}, children }: { apps?: readonly AppDef[]; views?: ViewRenderers; children: ReactNode }) {
  const value = useMemo(() => ({ apps, views }), [apps, views]);
  return <ConfigContext.Provider value={value}>{children}</ConfigContext.Provider>;
}

export function useShellConfig(): ShellConfig {
  return useContext(ConfigContext);
}

export function usePermissions(): ReadonlySet<string> {
  return useContext(PermissionsContext);
}

/** The plan tokens the shell adds to the granted set (registry planLockedToken): none while the tier is unknown. */
function planTokens(tier: string | undefined): string[] {
  if (tier === 'atelier') return [planLockedToken('pro'), planLockedToken('marches')];
  if (tier === 'pro') return [planLockedToken('marches')];
  return [];
}

/** The permission codes of a granted set (without the shell's plan tokens). */
export function codeCount(granted: ReadonlySet<string>): number {
  let n = 0;
  for (const c of granted) if (!c.startsWith('plan-locked:') && !c.startsWith('finance:') && c !== 'capture-enabled') n++;
  return n;
}

/** Loads me.permissions once; the shell renders only when it is known. Adds the plan tokens (plan.status tier). */
export function PermissionsProvider({ children, fallback = <Loading /> }: { children: ReactNode; fallback?: ReactNode }) {
  const client = useApiClient();
  // The shell starts this read beside plan.status (Shell.tsx). A refusal it already got is shown, not asked again.
  const q = useQuery<OpOutput<typeof mePermissions>, ApiFailure>({
    queryKey: opKey(mePermissions, {}),
    queryFn: () => client.callOp(mePermissions, {}),
    retryOnMount: false,
  });
  const plan = usePlan();
  const tier = plan?.tier;
  // 2026-12-18: while plan.status is not known (pending, failed) the cash forecast stays absent (cashForecastSold);
  // the other locked modules keep their rule (shown while the tier is unknown).
  const unknown = plan === null;
  const set = useMemo(() => new Set([...(q.data ?? []), ...planTokens(tier), ...(unknown ? [planLockedToken('unknown')] : [])]), [q.data, tier, unknown]);
  useWarmVerification(set.has('text.check'));
  if (q.isPending) return fallback;
  // rights already known: a later read lost to a dropped connection keeps the screen, and what is being typed in it
  if (q.isError && (q.data === undefined || !canPass(q.error))) return <ErrorState error={q.error} onRetry={() => void q.refetch()} />;
  return (
    <PermissionsContext.Provider value={set}>
      <div id="app-permissions" data-count={codeCount(set)} hidden />
      {children}
    </PermissionsContext.Provider>
  );
}

/** L2: a direct link to Vérification (queue or history) starts its first checks.page read as soon as the plan and
 * text.check are known, in the cache entry the list itself reads (same input from the same URL); the screen's
 * own chunk loads with it. */
function useWarmVerification(allowed: boolean) {
  const client = useApiClient();
  const queries = useQueryClient();
  // Only the address the session opened on (no router needed): later navigations load through the list itself.
  const [first] = useState(() => {
    const { pathname, search } = window.location;
    return { screen: /^\/a\/verification\/(attente|historique)\/?$/.exec(pathname)?.[1], search };
  });
  useEffect(() => {
    const { screen } = first;
    if (!allowed || !screen) return;
    let live = true;
    // The op's definition loads with the screen's module (checks-op.ts): the checks ops stay out of the first load.
    void Promise.all([withArabic(import('../apps/verification/pages')), import('./checks-op')]).then(([{ pageInput }, { checksPage }]) => {
      if (!live) return;
      const input = pageInput(new URLSearchParams(first.search), screen === 'historique');
      void queries.prefetchQuery({ queryKey: opKey(checksPage, input), queryFn: () => client.callOp(checksPage, input) });
    });
    return () => {
      live = false;
    };
  }, [allowed, first, client, queries]);
}

// ---- Données de votre ancienne formule (0424, plan.legacy) ----------------------------------------
// After a downgrade the locked modules' menus stay hidden. Their records stay readable: plan.legacy names
// the modules with records and the person's own codes there. Home lists those apps under one heading;
// inside such an app (its route), the codes are added back so its screens open. Every write there is
// refused by the API (403 plan_module_locked).

export type LegacyModules = OpOutput<typeof planLegacy>;

/** The apps of each locked module (a chantier's people are in Pointage). */
export const LEGACY_MODULE_APPS: Record<LegacyModules[number]['module'], readonly string[]> = {
  marches: ['marches'],
  crm: ['crm'],
  fabrication: ['fabrication'],
  chantiers: ['chantiers', 'pointage'],
  projets: ['projet'],
};

const LegacyContext = createContext<LegacyModules>([]);
const LegacyPendingContext = createContext(false);

export type CaptureStatusState =
  | { status: 'idle' }
  | { status: 'on' }
  | { status: 'off' }
  | { status: 'error'; error: ApiFailure; refetch: () => void };

const IDLE_CAPTURE: CaptureStatusState = { status: 'idle' };
const CaptureStatusContext = createContext<CaptureStatusState>(IDLE_CAPTURE);

/** Whether capture.status actually answered on/off, or failed to load (never treated as off). */
export function useCaptureStatus(): CaptureStatusState {
  return useContext(CaptureStatusContext);
}

/** The locked modules with records (empty on Marchés, while loading, or when the API did not answer). */
export function useLegacyModules(): LegacyModules {
  return useContext(LegacyContext);
}

/** True during the first plan.legacy read: the legacy list is not yet known to be empty. */
export function useLegacyPending(): boolean {
  return useContext(LegacyPendingContext);
}

/** The codes of the legacy modules whose apps include `appId`. */
export function legacyCodesFor(legacy: LegacyModules, appId: string): string[] {
  return legacy.filter((m) => LEGACY_MODULE_APPS[m.module].includes(appId)).flatMap((m) => m.codes);
}

const loadCaptureStatus = () => import('./capture-status').then((m) => m.captureStatus);

/** Inside the frame (router): loads plan.legacy when the plan is below Marchés; adds back the codes on a legacy app's route. */
export function LegacyPermissions({ children }: { children: ReactNode }) {
  const plan = usePlan();
  const tier = plan?.tier;
  const q = useOp(planLegacy, {}, { enabled: tier === 'atelier' || tier === 'pro' });
  const legacy = useMemo(() => (q.data ?? []).filter((m) => m.codes.length > 0), [q.data]);
  const granted = usePermissions();
  const appId = /^\/a\/([^/]+)/.exec(useLocation().pathname)?.[1] ?? null;
  const extra = appId ? legacyCodesFor(legacy, appId) : [];
  // The server grants individual Finance pages, including the company rollout.
  // Only a direct link to Finance waits for this read. Other apps stay usable.
  const eligible = !showStubs() && (plan?.isOwner || (
    granted.has('cash.view') && granted.has('payments.view') && granted.has('supplier_payments.view')
  ));
  const access = useOp(moneyDirectorAccess, { includeTaxSocial: true }, { enabled: eligible, retry: false });
  if (eligible && !access.isPaused && !access.isError && access.data?.enabled) {
    for (const [name, on] of Object.entries(access.data)) if (on) extra.push('finance:' + name);
  }
  // Capture (Slice 1B): nav entry shown only when capture.status().on === true.
  const canSeeCapture = !showStubs() && (granted.has('inbox.submit') || granted.has('inbox.view'));
  const cap = useLazyOp('capture.status', loadCaptureStatus, {}, { enabled: canSeeCapture, retry: false });
  if (canSeeCapture && !cap.isPaused && !cap.isError && cap.data?.on) extra.push('capture-enabled');
  const captureRefetch = cap.refetch;
  const captureState = useMemo<CaptureStatusState>(() => {
    if (!canSeeCapture) return IDLE_CAPTURE;
    if (cap.isError) return { status: 'error', error: cap.error, refetch: () => void captureRefetch() };
    if (cap.isPaused) return { status: 'error', error: new ApiFailure(0, 'network'), refetch: () => void captureRefetch() };
    if (cap.data?.on === true) return { status: 'on' };
    if (cap.data?.on === false) return { status: 'off' };
    return IDLE_CAPTURE;
  }, [canSeeCapture, cap.isError, cap.isPaused, cap.error, cap.data?.on, captureRefetch]);
  const key = extra.join(',');
  const merged = useMemo(() => (key ? new Set([...granted, ...key.split(',')]) : granted), [granted, key]);
  if (appId === 'finance' && eligible && access.isPending && !access.isPaused) return <Loading />;
  if (appId === 'capture' && canSeeCapture && cap.isPending && !cap.isPaused) return <Loading />;
  return (
    <LegacyContext.Provider value={legacy}>
      <LegacyPendingContext.Provider value={q.isLoading}>
        <CaptureStatusContext.Provider value={captureState}>
          <PermissionsContext.Provider value={merged}>{children}</PermissionsContext.Provider>
        </CaptureStatusContext.Provider>
      </LegacyPendingContext.Provider>
    </LegacyContext.Provider>
  );
}

/** Text of a registry label ("ventes:menu.devis"); a test checks every registry key exists. */
export function useLabel(): (key: LabelKey) => string {
  useTranslation(); // re-render on language change
  return (key) => i18n.t(key as unknown as 'app.name');
}
