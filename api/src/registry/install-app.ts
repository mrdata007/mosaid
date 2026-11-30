// Installable web app / PWA switch (0790): install_app.status (any member, shop device included)
// and company.set_install_app (owner only, no step-up).
import { companySetInstallApp, installAppStatus } from '@erp/contract';
import { ApiError } from '../errors.js';
import { registerOp, type RegistryEntry } from '../op-registry.js';
import { ok } from '../rows.js';

/**
 * install_app.status. `available` says whether this server has PWA_MODE=on; server.ts swaps in the
 * entry bound to its own config via withInstallApp. The plain REGISTRY holds the `false` one.
 */
export function installAppStatusEntry(available: boolean): RegistryEntry {
  return registerOp(installAppStatus, {
    sql: `SELECT s."on", s.is_owner FROM app.install_app_status() s`,
    params: () => [],
    guard: 'member',
    map: (rows) => {
      const r = rows[0];
      if (!r) throw new ApiError(403, 'not_member');
      return { available, on: r.on === true, isOwner: r.is_owner === true };
    },
  });
}

export const INSTALL_APP_ENTRIES = [
  installAppStatusEntry(false),
  registerOp(companySetInstallApp, {
    sql: `SELECT app.set_company_install_app($1::boolean) AS done`,
    params: (i) => [i.on],
    guard: 'owner',
    map: ok,
  }),
];

/** Replaces install_app.status in a registry with one reporting `available` (PWA_MODE === 'on'). */
export function withInstallApp(
  registry: ReadonlyMap<string, RegistryEntry>,
  available: boolean,
): ReadonlyMap<string, RegistryEntry> {
  const current = registry.get('install_app.status');
  if (!current || current.op !== installAppStatus) return registry;
  const copy = new Map(registry);
  copy.set('install_app.status', installAppStatusEntry(available));
  return copy;
}
