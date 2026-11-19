// Poste de travail (plan 4 Block B, shop floor; Mosaid only, no Odoo reference): the worker's screen on the shared
// shop phone, phone width first. One page: "Qui êtes-vous ?" (faces), "Mon travail" (my steps now, the next job,
// every open run), a run's steps (Commencer / Pause / Terminé / Reprendre) and "Matière utilisée" (a proposed
// material line the office confirms). Only shop-safe ops (a shop phone holds production.draft alone).
import type { AppDef } from '../registry';

export const POSTE: AppDef = {
  id: 'poste',
  nameKey: 'poste:app',
  icon: 'stock',
  hue: 'blue',
  needs: [],
  menu: [{ id: 'travail', labelKey: 'poste:menu.travail', action: 'travail' }],
  loadScreens: () => import('./screens').then((x) => x.SCREENS),
  actions: {
    travail: { titleKey: 'poste:menu.travail', needs: ['production.draft'], views: [] },
  },
};
