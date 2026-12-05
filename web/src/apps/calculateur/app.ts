// Calculateur de devis / حاسبة التكلفة التقديرية (architecture 2026-12-05 v2, D1): an app of its own in the launcher,
// every plan (core module, no plan or pack gate). Open with calc.use (the métreur: quantities only, never a cost);
// the money screens need calc.price. One lazy chunk; the screens are never named to Mosaid IA (assistant/page-context.ts).
import type { AppDef } from '../registry';

export const CALCULATEUR: AppDef = {
  id: 'calculateur',
  nameKey: 'calc:app',
  icon: 'documents',
  hue: 'teal',
  needs: ['calc.use'],
  menu: [
    { id: 'calculs', labelKey: 'calc:menu.calculs', action: 'calculs' },
    { id: 'tarifs', labelKey: 'calc:menu.tarifs', action: 'tarifs' },
    { id: 'sans-valeur', labelKey: 'calc:menu.sansValeur', action: 'sans-valeur' },
    { id: 'listes-prix', labelKey: 'calc:menu.listesPrix', action: 'listes-prix' },
    { id: 'reglages', labelKey: 'calc:menu.reglages', action: 'reglages' },
  ],
  loadScreens: () => import('./screens').then((x) => x.SCREENS),
  actions: {
    calculs: { titleKey: 'calc:menu.calculs', needs: ['calc.use'], views: [] },
    tarifs: { titleKey: 'calc:menu.tarifs', needs: ['calc.price'], views: [] },
    'sans-valeur': { titleKey: 'calc:menu.sansValeur', needs: ['calc.price', 'purchase_prices.view'], views: [] },
    'listes-prix': { titleKey: 'calc:menu.listesPrix', needs: ['calc.price'], views: [] },
    reglages: { titleKey: 'calc:menu.reglages', needs: ['calc.price'], views: [] },
  },
};
