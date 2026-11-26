// Vérification pages the queue and decision history on the server. Contact cards can be
// decided in a batch; all subject types retain their individual review screen.
import type { AppDef, LabelKey } from '../registry';

const m = (id: string): LabelKey => `verification:menu.${id}` as LabelKey;

export const VERIFICATION: AppDef = {
  id: 'verification',
  nameKey: 'verification:app',
  icon: 'documents',
  hue: 'pink',
  needs: ['text.check'],
  menu: [
    { id: 'attente', labelKey: m('attente'), action: 'attente' },
    { id: 'historique', labelKey: m('historique'), action: 'historique' },
  ],
  loadScreens: () => import('./screens').then((x) => x.SCREENS),
  actions: {
    attente: { titleKey: 'verification:waiting.title', needs: ['text.check'], views: [] },
    historique: { titleKey: 'verification:history.title', needs: ['text.check'], views: [] },
  },
};
