// Public surface of the tenants & billing screens (executive overview, directory, renewals, command palette).
// Wiring (AdminApp.tsx / Shell.tsx / i18n.ts) is listed in the PR description.
import './i18n';

export { CommandPalette, PALETTE_EVENT } from './CommandPalette';
export { OverviewPage } from './OverviewPage';
export { RenewalsPage } from './RenewalsPage';
export { TenantsPage } from './TenantsPage';

/** Menu entries to add to ADMIN_MENU (Shell.tsx). The labels are in the admin-tenants catalogue (menu.*). */
export const TENANTS_MENU = [
  { path: '/apercu', key: 'menu.overview' },
  { path: '/abonnements', key: 'menu.tenants' },
  { path: '/renouvellements', key: 'menu.renewals' },
] as const;
