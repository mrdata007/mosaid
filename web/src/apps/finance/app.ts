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
    { id: 'marges', labelKey: 'accueil:margins.title', action: 'marges' },
    { id: 'instruments', labelKey: 'accueil:exposure.menu', action: 'instruments' },
    { id: 'tresorerie', labelKey: 'accueil:cashWeeks.title', action: 'tresorerie' },
  ],
  loadScreens: () => import('./screens').then(x => x.financeScreens()),
  actions: {
    resume: { titleKey: 'accueil:finance.weekly', needs: [], capability: 'finance:weekly', views: [] },
    creances: { titleKey: 'accueil:moneyReceivables.title', needs: [], capability: 'finance:receivables', views: [] },
    marges: { titleKey: 'accueil:margins.title', needs: [...marginPermissions], capability: 'finance:exposure', views: [] },
    instruments: { titleKey: 'accueil:exposure.menu', needs: [], capability: 'finance:exposure', views: [] },
    tresorerie: { titleKey: 'accueil:cashWeeks.title', needs: [], capability: 'finance:cash', views: [] },
  },
};
