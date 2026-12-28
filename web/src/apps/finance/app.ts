import { marginPermissions } from '@erp/contract';
import type { AppDef } from '../registry';

export const FINANCE_BETA_KEY = 'accueil:finance.beta' as const;

export const FINANCE: AppDef = {
  id: 'finance',
  nameKey: 'accueil:finance.app',
  icon: 'documents',
  hue: 'teal',
  needs: [],
  capability: 'finance:enabled',
  menu: [
    { id: 'resume', labelKey: 'accueil:finance.weekly', action: 'resume' },
    { id: 'creances', labelKey: 'accueil:moneyReceivables.title', action: 'creances' },
    { id: 'depenses', labelKey: 'accueil:expenses.title', action: 'depenses' },
    { id: 'marges', labelKey: 'accueil:margins.title', action: 'marges' },
    { id: 'instruments', labelKey: 'accueil:exposure.menu', action: 'instruments' },
    { id: 'rapprochement', labelKey: 'accueil:bankGaps.title', action: 'rapprochement' },
    { id: 'tresorerie', labelKey: 'accueil:cashWeeks.title', action: 'tresorerie' },
    { id: 'fiscalite', labelKey: 'accueil:taxSocial.title', action: 'fiscalite' },
  ],
  loadScreens: () => import('./screens').then(x => x.financeScreens()),
  // 1595: its own chunk (it brings the Comptabilité money dialogs' texts, which the other pages do not need)
  screenLoaders: { depenses: () => import('./Expenses').then(x => x.expensesScreens()) },
  actions: {
    resume: { titleKey: 'accueil:finance.weekly', needs: [], capability: 'finance:weekly', views: [] },
    creances: { titleKey: 'accueil:moneyReceivables.title', needs: [], capability: 'finance:receivables', views: [] },
    // 1595: where an approved receipt is confirmed, rejected or cancelled
    depenses: { titleKey: 'accueil:expenses.title', needs: ['expenses.view'], capability: 'finance:enabled', views: [] },
    marges: { titleKey: 'accueil:margins.title', needs: [...marginPermissions], capability: 'finance:exposure', views: [] },
    instruments: { titleKey: 'accueil:exposure.menu', needs: [], capability: 'finance:exposure', views: [] },
    rapprochement: { titleKey: 'accueil:bankGaps.title', needs: ['bank.view', 'ledger.view'], capability: 'finance:cash', notSiteScoped: true, views: [] },
    // 2026-12-18: the 13-week view and its simulation are the cash forecast: Pro and Marchés only (hidden on Atelier)
    tresorerie: { titleKey: 'accueil:cashWeeks.title', needs: [], capability: 'finance:cash', plan: 'pro', forecast: true, views: [] },
    // Company-wide figures: the server says who reads them (finance:taxSocial). Never `sites.view_all` here: it leaves
    // me.permissions with the construction pack, and this page is not a construction page.
    fiscalite: { titleKey: 'accueil:taxSocial.title', needs: ['vat.view'], capability: 'finance:taxSocial', views: [] },
  },
};
