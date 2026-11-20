// Links between apps (web connection audit L8-L11): a link is drawn only when the person may open its target, so a
// click never lands on the "no right" fallback (B6). The target's rights are the registry's: the app's `needs` and
// the action's `needs` / `anyOf` (/a/<app>/<action>[/<record>]). Never a role name: only permission codes.
import { usePermissions, useShellConfig } from '../shell/context';
import { grants } from './permissions';
import { findAction, grantsAction, type AppDef } from './registry';

/** May this person open this in-app path? (pure). Paths outside /a/<app>/<action> are refused. */
export function canOpenPath(apps: readonly AppDef[], granted: ReadonlySet<string>, path: string | null): boolean {
  if (!path) return false;
  const m = /^\/a\/([^/?#]+)\/([^/?#]+)/.exec(path);
  if (!m) return false;
  const found = findAction(apps, decodeURIComponent(m[1]!), decodeURIComponent(m[2]!));
  return found !== null && grants(granted, found.app.needs) && grantsAction(granted, found.action);
}

/** The path when the person may open it, else null (hook: the registry and me.permissions of the shell). */
export function useOpenable(): (path: string | null) => string | null {
  const { apps } = useShellConfig();
  const granted = usePermissions();
  return (path) => (canOpenPath(apps, granted, path) ? path : null);
}
