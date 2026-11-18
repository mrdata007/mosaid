// Accueil: the owner's home (Mosaid only, no Odoo reference; plan 4b Block 4 L3, Ali decision 19: same Odoo look,
// big clear tiles, icon + short word, few choices). One page of big figure tiles, each opening the existing list;
// a figure the person may not see (null section, op not granted) has no tile. First tile of the app grid; every
// member may open it (the tiles follow the rights, page.tsx).
import type { AppDef } from '../registry';

export const ACCUEIL: AppDef = {
  id: 'accueil',
  nameKey: 'accueil:app',
  icon: 'documents',
  hue: 'teal',
  needs: [],
  menu: [{ id: 'accueil', labelKey: 'accueil:menu.accueil', action: 'accueil' }],
  loadScreens: () => import('./screens').then((x) => x.SCREENS),
  actions: {
    accueil: { titleKey: 'accueil:title', needs: [], views: [] },
  },
};
