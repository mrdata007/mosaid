// What the shell needs from outside: the apps (registry), who may see what (me.permissions) and the
// renderers of each view type (list in W7, kanban / calendar / … later). Tests inject their own.
import { mePermissions } from '@erp/contract';
import { createContext, useContext, useMemo, type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { useOp } from '../api/query';
import { APPS, type ActionDef, type AppDef, type LabelKey, type ViewType } from '../apps/registry';
import { i18n } from '../i18n';
import { ErrorState, Loading } from '../views/states/states';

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

/** Loads me.permissions once; the shell renders only when it is known. */
export function PermissionsProvider({ children }: { children: ReactNode }) {
  const q = useOp(mePermissions, {});
  const set = useMemo(() => new Set(q.data ?? []), [q.data]);
  if (q.isPending) return <Loading />;
  if (q.isError) return <ErrorState error={q.error} onRetry={() => void q.refetch()} />;
  return (
    <PermissionsContext.Provider value={set}>
      <div id="app-permissions" data-count={set.size} hidden />
      {children}
    </PermissionsContext.Provider>
  );
}

/** Text of a registry label ("ventes:menu.devis"); a test checks every registry key exists. */
export function useLabel(): (key: LabelKey) => string {
  useTranslation(); // re-render on language change
  return (key) => i18n.t(key as unknown as 'app.name');
}
