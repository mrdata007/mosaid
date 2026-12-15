import type { AppDef } from '../registry';

export const FINANCE_BETA_KEY = 'accueil:finance.beta' as const;

export const FINANCE: AppDef = {
  id: 'finance',
  nameKey: 'accueil:finance.app',
  icon: 'documents',
  hue: 'teal',
  needs: [],
  capability: 'finance:weekly',
  menu: [{ id: 'resume', labelKey: 'accueil:finance.weekly', action: 'resume' }],
  loadScreens: () => import('./screens').then(x => x.financeScreens()),
  actions: {
    resume: { titleKey: 'accueil:finance.weekly', needs: [], capability: 'finance:weekly', views: [] },
  },
};
