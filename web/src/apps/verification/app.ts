// Vérification: the Checker's screen (Mosaid only, no Odoo reference: replica-spec M-CH-00; plan 4b Block 4 L5).
// À vérifier = checks.waiting (filters type / age / requester), one review screen per check (?c=<id>: checks.get,
// plus the subject's own read: workers.identity_check, customers.get, suppliers.get, invoices.get), Approuver /
// Refuser with a reason (checks.decide). Historique = the decisions taken from this tab (no list op of decided
// checks yet). The tile needs text.check; the Checker never reads a bill through purchases.view (verdict A3b).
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
